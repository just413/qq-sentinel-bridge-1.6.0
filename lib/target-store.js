import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function validSessionId(value) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 256 && !/[\r\n\0]/.test(value)
}

export function normalizeWakeWord(value) {
  if (typeof value !== 'string') return null
  const normalized = value.normalize('NFKC').replace(/\s+/g, '').trim()
  if (normalized === '' || normalized.length > 32 || /[\r\n\0]/.test(normalized)) return null
  return normalized
}

export function normalizeConversationName(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  if (normalized === '' || normalized.length > 120 || /[\r\n\0]/.test(normalized)) return null
  return normalized
}

/**
 * Durable page settings: linked DSH conversation, wake word, selected QQ chat
 * and the list of QQ chats discovered through "read current QQ chat".
 * A change takes effect on the next sentinel tick without restarting either process.
 */
export class TargetStore {
  constructor({
    filePath,
    initialSessionId,
    logger = console,
    initialWakeWord = 'sys',
    initialQqConversation = '我的手机',
  }) {
    if (!validSessionId(initialSessionId)) throw new TypeError('initialSessionId must be a non-empty session id')
    this.filePath = filePath
    this.logger = logger
    this.sessionId = initialSessionId
    this.title = null
    this.wakeWord = normalizeWakeWord(initialWakeWord) ?? 'sys'
    this.qqConversation = normalizeConversationName(initialQqConversation) ?? '我的手机'
    this.knownChats = [this.qqConversation]
    // 唤醒词刚被改过、还没在新一轮提示里提醒过 Agent 时，这里存旧唤醒词。
    this.pendingWakeFrom = null
    this.#load()
  }

  #load() {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (validSessionId(parsed?.sessionId)) {
        this.sessionId = parsed.sessionId
        this.title = typeof parsed?.title === 'string' && parsed.title.trim() !== '' ? parsed.title : null
      }
      const wake = normalizeWakeWord(parsed?.wakeWord)
      if (wake !== null) this.wakeWord = wake
      this.pendingWakeFrom = normalizeWakeWord(parsed?.pendingWakeFrom)
      const qq = normalizeConversationName(parsed?.qqConversation)
      if (qq !== null) this.qqConversation = qq
      if (Array.isArray(parsed?.knownChats)) {
        for (const name of parsed.knownChats) {
          const clean = normalizeConversationName(name)
          if (clean !== null && !this.knownChats.includes(clean)) this.knownChats.push(clean)
        }
      }
      if (!this.knownChats.includes(this.qqConversation)) this.knownChats.unshift(this.qqConversation)
    } catch {
      // First run (or an unreadable settings file) keeps bundle defaults.
    }
  }

  #persist() {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true })
      const temp = `${this.filePath}.${process.pid}.tmp`
      writeFileSync(temp, `${JSON.stringify({
        sessionId: this.sessionId,
        title: this.title,
        wakeWord: this.wakeWord,
        pendingWakeFrom: this.pendingWakeFrom,
        qqConversation: this.qqConversation,
        knownChats: this.knownChats,
        updatedAt: new Date().toISOString(),
      })}\n`, 'utf8')
      renameSync(temp, this.filePath)
    } catch (error) {
      this.logger?.warn?.(`[qq-sentinel-bridge] cannot persist bridge settings: ${String(error?.message ?? error)}`)
      return false
    }
    return true
  }

  get() {
    return {
      sessionId: this.sessionId,
      title: this.title,
      wakeWord: this.wakeWord,
      pendingWakeFrom: this.pendingWakeFrom,
      qqConversation: this.qqConversation,
      knownChats: [...this.knownChats],
    }
  }

  set(sessionId, title = null) {
    if (!validSessionId(sessionId)) throw new TypeError('sessionId must be a non-empty session id')
    this.sessionId = sessionId
    this.title = typeof title === 'string' && title.trim() !== '' ? title.trim() : null
    this.#persist()
    return this.get()
  }

  /** Update wake word and/or QQ chat selection. Returns {ok,error?,settings}. */
  update(patch = {}) {
    let nextWake = this.wakeWord
    let nextChat = this.qqConversation
    if (patch.wakeWord !== undefined) {
      const wake = normalizeWakeWord(patch.wakeWord)
      if (wake === null) return { ok: false, error: 'wakeWord must be 1-32 visible characters without line breaks' }
      nextWake = wake
    }
    const wakeChanged = nextWake !== this.wakeWord
    if (patch.qqConversation !== undefined) {
      const chat = normalizeConversationName(patch.qqConversation)
      if (chat === null) return { ok: false, error: 'qqConversation must be 1-120 characters without line breaks' }
      nextChat = chat
    }
    const previousWake = this.wakeWord
    this.wakeWord = nextWake
    this.qqConversation = nextChat
    // 唤醒词真的变了：记下旧词，等下一轮唤醒提示里提醒一次 Agent 后清除。
    if (wakeChanged) this.pendingWakeFrom = previousWake
    if (!this.knownChats.includes(nextChat)) this.knownChats.unshift(nextChat)
    if (this.knownChats.length > 20) this.knownChats.length = 20
    const persisted = this.#persist()
    return { ok: true, ...(persisted ? {} : { warning: 'settings applied in memory but could not be saved to disk' }), settings: this.get() }
  }

  /** 唤醒提示已成功送达 Agent 后清掉待提醒标记（并落盘）。 */
  clearWakeNotice() {
    if (this.pendingWakeFrom === null) return
    this.pendingWakeFrom = null
    this.#persist()
  }
}
