import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

export const DEFAULTS = Object.freeze({
  conversation: '我的手机',
  wakeWord: 'sys',
  acceptLegacyEntries: true,
  pollIntervalMs: 500,
  maxOcrChars: 4000,
  promptTimeoutMs: 30000,
  maxSeen: 512,
})

/** Portable default workspace (also equals this developer's workspace). */
export function defaultWorkspacePath() {
  const fromEnv = process.env.DSH_DEFAULT_WORKSPACE
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return path.resolve(fromEnv.trim())
  return path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace')
}

function requireNonEmpty(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`config.${field} must be a non-empty string`)
  }
  return value.trim()
}

function boundedInteger(value, field, fallback, min, max) {
  const candidate = value === undefined ? fallback : value
  if (!Number.isInteger(candidate) || candidate < min || candidate > max) {
    throw new RangeError(`config.${field} must be an integer from ${min} to ${max}`)
  }
  return candidate
}

/**
 * Validate and normalize the row config. Keeping this dependency-free lets the
 * bundle load even when the profile has no installed dependencies.
 */
export function normalizeConfig(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('config must be an object')
  }

  let inboxInput = input.inboxPath
  if (inboxInput === undefined) {
    const workspaceInput = input.workspace ?? defaultWorkspacePath()
    inboxInput = path.join(requireNonEmpty(workspaceInput, 'workspace'), 'tmp', 'qq_sentinel', 'inbox.jsonl')
  }
  inboxInput = requireNonEmpty(inboxInput, 'inboxPath')
  if (!path.isAbsolute(inboxInput)) throw new TypeError('config.inboxPath must be an absolute path')
  const inboxPath = path.resolve(inboxInput)
  const sessionId = requireNonEmpty(input.sessionId, 'sessionId')
  const conversation = requireNonEmpty(input.conversation ?? DEFAULTS.conversation, 'conversation')
  const wakeWord = input.wakeWord === undefined
    ? DEFAULTS.wakeWord
    : String(input.wakeWord).normalize('NFKC').replace(/\s+/g, '').trim()
  if (wakeWord === '' || wakeWord.length > 32 || /[\r\n\0]/.test(wakeWord)) {
    throw new TypeError('config.wakeWord must be 1-32 non-whitespace characters without line breaks')
  }
  const shotDir = path.resolve(requireNonEmpty(input.shotDir ?? path.dirname(inboxPath), 'shotDir'))
  const auditPath = path.resolve(requireNonEmpty(
    input.auditPath ?? path.join(path.dirname(inboxPath), 'bridge-audit.jsonl'),
    'auditPath',
  ))

  if (process.platform === 'win32' && auditPath.toLowerCase() === inboxPath.toLowerCase()) {
    throw new Error('config.auditPath must not overwrite config.inboxPath')
  }
  if (auditPath === inboxPath) {
    throw new Error('config.auditPath must not overwrite config.inboxPath')
  }
  const acceptLegacyEntries = input.acceptLegacyEntries ?? DEFAULTS.acceptLegacyEntries
  if (typeof acceptLegacyEntries !== 'boolean') {
    throw new TypeError('config.acceptLegacyEntries must be a boolean')
  }

  return Object.freeze({
    inboxPath,
    sessionId,
    conversation,
    wakeWord,
    acceptLegacyEntries,
    shotDir,
    auditPath,
    pollIntervalMs: boundedInteger(input.pollIntervalMs, 'pollIntervalMs', DEFAULTS.pollIntervalMs, 100, 60000),
    maxOcrChars: boundedInteger(input.maxOcrChars, 'maxOcrChars', DEFAULTS.maxOcrChars, 200, 50000),
    promptTimeoutMs: boundedInteger(input.promptTimeoutMs, 'promptTimeoutMs', DEFAULTS.promptTimeoutMs, 1000, 300000),
    maxSeen: boundedInteger(input.maxSeen, 'maxSeen', DEFAULTS.maxSeen, 8, 100000),
  })
}

export function hashLine(rawLine) {
  return createHash('sha256').update(rawLine).digest('hex')
}

export function requestIdFor(rawLine) {
  return `qq-sentinel-${hashLine(rawLine).slice(0, 32)}`
}

function cleanOneLine(value, maxLength = 200) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\0/g, '').trim().slice(0, maxLength)
}

function isInside(directory, candidate) {
  const relative = path.relative(directory, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * Validate one inbox entry. Screenshot existence is checked asynchronously by
 * the bridge; this function owns the pure shape and path-boundary checks.
 */
export function validateEntry(entry, config) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, reason: 'entry is not a JSON object' }
  }
  const hasConversation = Object.prototype.hasOwnProperty.call(entry, 'conversation')
  let legacy = false
  if (hasConversation) {
    if (entry.conversation !== config.conversation) {
      return {
        ok: false,
        reason: `conversation ${JSON.stringify(entry.conversation ?? null)} is not ${JSON.stringify(config.conversation)}`,
      }
    }
  } else {
    // Inbox lines written before the 2026-12-18 bridge update have no
    // conversation field. The original sentinel still monitored exactly one
    // fixed QQ window, so accept those lines only when explicitly enabled.
    if (!config.acceptLegacyEntries) {
      return { ok: false, reason: 'conversation is missing and legacy entries are disabled' }
    }
    legacy = true
  }

  if (typeof entry.shot !== 'string' || entry.shot.trim() === '') {
    return { ok: false, reason: 'shot is missing' }
  }
  if (/[\r\n\0]/.test(entry.shot)) {
    return { ok: false, reason: 'shot contains control characters' }
  }
  if (!path.isAbsolute(entry.shot)) {
    return { ok: false, reason: 'shot must be an absolute path' }
  }
  const shot = path.resolve(entry.shot)
  if (path.extname(shot).toLowerCase() !== '.png') {
    return { ok: false, reason: 'shot must be a .png file' }
  }
  if (!isInside(config.shotDir, shot)) {
    return { ok: false, reason: 'shot must stay inside the configured shotDir' }
  }

  const ocr = typeof entry.ocr === 'string'
    ? entry.ocr.replace(/\0/g, '').replace(/\r\n?/g, '\n').trim().slice(0, config.maxOcrChars)
    : ''
  const changedPx = Number.isSafeInteger(entry.changed_px) ? entry.changed_px : null

  return {
    ok: true,
    value: {
      eventId: cleanOneLine(entry.event_id, 128),
      ts: cleanOneLine(entry.ts, 80),
      conversation: config.conversation,
      legacy,
      shot,
      changedPx,
      ocr,
      ocrTruncated: typeof entry.ocr === 'string' && entry.ocr.trim().length > config.maxOcrChars,
    },
  }
}

/**
 * Build the OCR-first wake prompt: view the screenshot only when OCR is unclear.
 * `wakeNotice` ({from,to}) is set right after the wake word was changed, so the
 * next wake can open with a one-line reminder before the 【QQ新消息】 header.
 */
export function buildPrompt(entry, config, wakeNotice = null) {
  const when = entry.ts || '未知'
  const conversation = entry.conversation || config.conversation
  const ocr = typeof entry.ocr === 'string' ? entry.ocr.trim() : ''
  const to = wakeNotice && typeof wakeNotice.to === 'string' ? wakeNotice.to.trim() : ''
  const from = wakeNotice && typeof wakeNotice.from === 'string' ? wakeNotice.from.trim() : ''
  const reminder = to === ''
    ? null
    : `【提醒】唤醒词已改名：现在的唤醒词是「${to}」${from !== '' && from !== to ? `（旧词「${from}」已停用）` : ''}。只有以「${to}」开头的手机消息才当作指令。`

  return [
    ...(reminder === null ? [] : [reminder]),
    ocr
      ? `【QQ新消息】手机发来（OCR 文字，可能模糊）：${JSON.stringify(ocr)}`
      : '【QQ新消息】手机发来新消息（OCR 没有识别出文字，需要看截图）。',
    `时间 ${when}`,
    `如果 OCR 已清晰够用，直接处理以省 token；只有文字模糊、乱码或缺关键信息时才查看截图：${entry.shot}（看完按需回复 QQ「${conversation}」）`,
    '回复 QQ 时不要加「自动回复」前缀。',
  ].join('\n')
}

export function errorText(error) {
  if (error instanceof Error) return cleanOneLine(error.message || error.name, 500)
  return cleanOneLine(String(error), 500)
}
