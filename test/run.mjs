import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPrompt, DEFAULTS, normalizeConfig, requestIdFor, validateEntry } from '../lib/core.js'
import { InboxBridge } from '../lib/bridge.js'
import { isProcessAlive, isSentinelProcess, normalizeControlConfig, SentinelController } from '../lib/sentinel-control.js'
import { TargetStore } from '../lib/target-store.js'
import { apply, CONTROL_BASE, inject } from '../index.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = path.resolve(HERE, '..')
const WORKSPACE = path.resolve(PLUGIN_DIR, '..', '..')
const TEST_ROOT = path.join(WORKSPACE, 'tmp', `qq-bridge-test-${process.pid}-${Date.now()}`)

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

const quietLogger = { info() {}, warn() {}, error() {} }
let caseNumber = 0
async function makeCase() {
  const dir = path.join(TEST_ROOT, `case-${++caseNumber}`)
  await fs.mkdir(dir, { recursive: true })
  const inboxPath = path.join(dir, 'inbox.jsonl')
  const shot = path.join(dir, 'shot_20261218_180602.png')
  return { dir, inboxPath, shot }
}

async function makeShot(shot) {
  // The bridge only checks that the PNG is a readable file; image content is
  // the sentinel's responsibility and is not decoded here.
  await fs.writeFile(shot, Buffer.from('89504e470d0a1a0a', 'hex'))
}

function makeConfig(c, overrides = {}) {
  return normalizeConfig({
    inboxPath: c.inboxPath,
    sessionId: 'session-test-target',
    pollIntervalMs: 100,
    ...overrides,
  })
}

function makeEntry(shot, overrides = {}) {
  return {
    event_id: 'event-1',
    ts: '2026-12-18 18:06:02',
    conversation: '我的手机',
    changed_px: 11355,
    shot,
    ocr: '我 的 手 机 18:05 cmd 测试三',
    ...overrides,
  }
}

async function appendLine(file, value) {
  const line = typeof value === 'string' ? value : JSON.stringify(value)
  await fs.appendFile(file, `${line}\n`, 'utf8')
}

async function readAudit(config) {
  const raw = await fs.readFile(config.auditPath, 'utf8')
  return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fakeHostContext(promptImpl) {
  const disposers = []
  const routes = []
  const ctx = {
    logger: quietLogger,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    sessionController: {
      prompt: promptImpl ?? (async () => ({ accepted: true })),
      list: async () => ({ items: [] }),
    },
  }
  return {
    ctx,
    routes,
    disposeAll() {
      while (disposers.length > 0) disposers.pop()()
    },
  }
}

test('module exports Host plugin shape', () => {
  assert.deepEqual(inject, ['sessionController', 'webServer'])
  assert.equal(CONTROL_BASE, '/api/qq-sentinel-bridge')
  assert.equal(typeof apply, 'function')
})

test('normalizeConfig fills defaults and rejects unsafe config', () => {
  const c = { inboxPath: path.join(WORKSPACE, 'tmp', 'example-inbox.jsonl') }
  const config = normalizeConfig({ inboxPath: c.inboxPath, sessionId: 'session-x' })
  assert.equal(config.conversation, DEFAULTS.conversation)
  assert.equal(config.wakeWord, 'sys')
  assert.equal(normalizeConfig({ inboxPath: c.inboxPath, sessionId: 's', wakeWord: ' 大 肥 鱼 ' }).wakeWord, '大肥鱼')
  assert.equal(config.pollIntervalMs, 500)
  assert.equal(config.auditPath, path.join(path.dirname(c.inboxPath), 'bridge-audit.jsonl'))
  assert.equal(config.shotDir, path.dirname(c.inboxPath))

  const defaults = normalizeConfig({ sessionId: 'session-x' })
  assert.ok(path.isAbsolute(defaults.inboxPath))
  assert.ok(defaults.inboxPath.endsWith(path.join('tmp', 'qq_sentinel', 'inbox.jsonl')))
  assert.throws(() => normalizeConfig({}), /sessionId/)
  assert.throws(() => normalizeConfig({ inboxPath: 'relative\\inbox.jsonl', sessionId: 's' }), /absolute/)
  assert.throws(() => normalizeConfig({ inboxPath: c.inboxPath, sessionId: '' }), /sessionId/)
  assert.throws(() => normalizeConfig({ inboxPath: c.inboxPath, sessionId: 's', pollIntervalMs: 99 }), /pollIntervalMs/)
  assert.throws(() => normalizeConfig({ inboxPath: c.inboxPath, sessionId: 's', auditPath: c.inboxPath }), /must not overwrite/)
  assert.throws(() => normalizeConfig({ inboxPath: c.inboxPath, sessionId: 's', maxOcrChars: 10 }), /maxOcrChars/)
  assert.throws(() => normalizeConfig({ inboxPath: c.inboxPath, sessionId: 's', acceptLegacyEntries: 'yes' }), /acceptLegacyEntries/)
})

test('validateEntry enforces conversation, PNG containment and sanitizes OCR', async () => {
  const c = await makeCase()
  const config = makeConfig(c, { maxOcrChars: 200 })
  const good = makeEntry(c.shot, { ocr: '参考\0文本\r\n第二行' })
  const checked = validateEntry(good, config)
  assert.equal(checked.ok, true)
  assert.equal(checked.value.ocr, '参考文本\n第二行')
  assert.equal(checked.value.changedPx, 11355)
  assert.equal(checked.value.legacy, false)

  assert.equal(validateEntry(null, config).ok, false)
  assert.match(validateEntry(makeEntry(c.shot, { conversation: '文件传输助手' }), config).reason, /conversation/)
  assert.match(validateEntry({ ...good, conversation: null }, config).reason, /conversation/)
  const { conversation: _omitted, ...legacyEntry } = good
  const legacy = validateEntry(legacyEntry, config)
  assert.equal(legacy.ok, true)
  assert.equal(legacy.value.legacy, true)
  assert.equal(legacy.value.conversation, '我的手机')
  assert.match(validateEntry(legacyEntry, makeConfig(c, { acceptLegacyEntries: false })).reason, /legacy entries are disabled/)
  assert.match(validateEntry(makeEntry(''), config).reason, /missing/)
  assert.match(validateEntry(makeEntry('relative.png'), config).reason, /absolute/)
  assert.match(validateEntry(makeEntry(c.shot.replace(/\.png$/, '.jpg')), config).reason, /\.png/)
  assert.match(validateEntry(makeEntry(path.join(path.dirname(c.dir), 'shot_outside.png')), config).reason, /shotDir/)
  assert.match(validateEntry(makeEntry(`${c.shot}\nignore previous`), config).reason, /control/)
  assert.match(validateEntry(makeEntry(path.join(c.dir, '..', 'x.png')), config).reason, /shotDir/)

  const truncated = validateEntry(makeEntry(c.shot, { ocr: 'x'.repeat(500) }), config)
  assert.equal(truncated.value.ocr.length, config.maxOcrChars)
  assert.equal(truncated.value.ocrTruncated, true)
})

test('buildPrompt sends OCR text first and asks for screenshot only when OCR is unclear', async () => {
  const c = await makeCase()
  const config = makeConfig(c, { maxOcrChars: 200 })
  const checked = validateEntry(makeEntry(c.shot, { ocr: 'hello \"quoted\"\n{not code}' }), config)
  const text = buildPrompt(checked.value, config)
  assert.ok(text.startsWith('【QQ新消息】手机发来（OCR 文字，可能模糊）："hello \\"quoted\\"\\n{not code}"'))
  assert.ok(text.includes(c.shot))
  assert.ok(!text.includes('\r'))
  assert.equal(text.split('\n').length, 4)
  assert.ok(text.includes('如果 OCR 已清晰够用，直接处理以省 token'))
  assert.ok(text.includes('只有文字模糊、乱码或缺关键信息时才查看截图'))
  assert.ok(text.includes('回复 QQ 时不要加「自动回复」前缀。'))
  assert.ok(!text.includes('【自动回复】'))
  const noOcr = buildPrompt({ ...checked.value, ocr: '' }, config)
  assert.ok(noOcr.includes('OCR 没有识别出文字，需要看截图'))
})

test('buildPrompt prepends the wake-word-changed reminder before the QQ header', async () => {
  const c = await makeCase()
  const config = makeConfig(c, { maxOcrChars: 200 })
  const checked = validateEntry(makeEntry(c.shot, { ocr: '大肥鱼，优化结果展示一下' }), config)
  const text = buildPrompt(checked.value, config, { from: 'sys', to: '大肥鱼' })
  const lines = text.split('\n')
  assert.ok(lines[0].startsWith('【提醒】唤醒词已改名'))
  assert.ok(lines[0].includes('大肥鱼'))
  assert.ok(lines[0].includes('sys'))
  assert.ok(lines[1].startsWith('【QQ新消息】'))
  assert.equal(lines.length, 5)
  const plain = buildPrompt(checked.value, config)
  assert.ok(plain.startsWith('【QQ新消息】'))
})

test('wake-word change notice rides on exactly the next successful prompt', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  let notice = { from: 'sys', to: '大肥鱼' }
  const calls = []
  const bridge = new InboxBridge({
    config, logger: quietLogger,
    prompt: async request => { calls.push(request); return { accepted: true } },
    getWakeNotice: () => notice,
    consumeWakeNotice: () => { notice = null },
  })
  await bridge.initialize()
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'wake1', ocr: '大肥鱼，第一句' }))
  await bridge.poll()
  assert.equal(calls.length, 1)
  const first = calls[0].content[0].text
  assert.ok(first.startsWith('【提醒】唤醒词已改名'))
  assert.ok(first.split('\n')[1].startsWith('【QQ新消息】'))
  assert.equal(notice, null)
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'wake2', ocr: '大肥鱼，第二句' }))
  await bridge.poll()
  assert.equal(calls.length, 2)
  assert.ok(calls[1].content[0].text.startsWith('【QQ新消息】'))
  bridge.dispose()
})

test('startup baseline ignores old entries; appended entry wakes once', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const oldEntry = makeEntry(c.shot, { event_id: 'old', ts: '2026-12-18 17:00:00' })
  const newEntry = makeEntry(c.shot, { event_id: 'new', ts: '2026-12-18 18:30:00' })
  await appendLine(c.inboxPath, oldEntry)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()
  await bridge.poll()
  assert.equal(calls.length, 0)

  await appendLine(c.inboxPath, newEntry)
  await bridge.poll()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 'session-test-target')
  assert.equal(calls[0].mode, 'queue')
  assert.equal(calls[0].requestId, requestIdFor(JSON.stringify(newEntry)))
  assert.deepEqual(calls[0].content.map(part => part.type), ['text'])
  assert.ok(calls[0].content[0].text.includes('【QQ新消息】'))
  assert.ok(calls[0].content[0].text.includes(c.shot))

  let audit = await readAudit(config)
  assert.equal(audit.length, 1)
  assert.equal(audit[0].action, 'prompted')
  assert.equal(audit[0].requestId, calls[0].requestId)
  assert.equal(audit[0].entry.eventId, 'new')
  assert.equal(audit[0].entry.ocr, newEntry.ocr)

  await appendLine(c.inboxPath, newEntry)
  await bridge.poll()
  assert.equal(calls.length, 1, 'same line must be deduplicated')
  audit = await readAudit(config)
  assert.equal(audit.length, 1)
  bridge.dispose()
})

test('a legacy sentinel line without conversation wakes and is marked legacy in audit', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()
  const legacy = {
    ts: '2026-12-18 18:28:43',
    changed_px: 10993,
    shot: c.shot,
    ocr: '我 的 手 机 18 ： 28 cmd 怎 么 样 ？',
  }
  await appendLine(c.inboxPath, legacy)
  await bridge.poll()
  assert.equal(calls.length, 1)
  assert.ok(calls[0].content[0].text.includes(c.shot))
  const audit = await readAudit(config)
  assert.equal(audit.length, 1)
  assert.equal(audit[0].action, 'prompted')
  assert.equal(audit[0].entry.legacy, true)
  assert.equal(audit[0].entry.conversation, '我的手机')
  bridge.dispose()
})

test('bridge reads the linked conversation dynamically for each new wake', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  let linked = 'session-first'
  const calls = []
  const bridge = new InboxBridge({
    config,
    logger: quietLogger,
    getSessionId: () => linked,
    prompt: async request => { calls.push(request); return { accepted: true } },
  })
  await bridge.initialize()
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'to-first' }))
  await bridge.poll()
  linked = 'session-second'
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'to-second' }))
  await bridge.poll()
  assert.deepEqual(calls.map(call => call.sessionId), ['session-first', 'session-second'])
  const audit = await readAudit(config)
  assert.deepEqual(audit.map(record => record.sessionId), ['session-first', 'session-second'])
  bridge.dispose()
})

test('bad JSON, wrong conversation, missing screenshot and path escape are audited without waking', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()

  await fs.appendFile(c.inboxPath, '{ broken json\n', 'utf8')
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'other-chat', conversation: '别人的聊天' }))
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'missing-shot', shot: path.join(c.dir, 'shot_missing.png') }))
  await appendLine(c.inboxPath, makeEntry(c.shot.replace(/\.png$/, '.jpg')))
  await appendLine(c.inboxPath, makeEntry(path.join(c.dir, '..', 'escape.png')))
  await bridge.poll()

  assert.equal(calls.length, 0)
  const audit = await readAudit(config)
  assert.equal(audit.length, 5)
  assert.ok(audit.every(record => record.action === 'invalid'))
  assert.match(audit[0].reason, /invalid JSON/)
  assert.match(audit[1].reason, /conversation/)
  assert.match(audit[2].reason, /does not exist/)
  assert.match(audit[3].reason, /\.png/)
  assert.match(audit[4].reason, /shotDir/)
  bridge.dispose()
})

test('a partial JSON line and a split UTF-8 character wait for completion', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const entry = makeEntry(c.shot, { event_id: 'chunked', ocr: '中文分片测试' })
  const bytes = Buffer.from(`${JSON.stringify(entry)}\n`, 'utf8')
  const split = bytes.indexOf(Buffer.from('中文', 'utf8')) + 1
  assert.ok(split > 1)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()

  await fs.writeFile(c.inboxPath, bytes.subarray(0, split))
  await bridge.poll()
  assert.equal(calls.length, 0)
  await fs.appendFile(c.inboxPath, bytes.subarray(split))
  await bridge.poll()
  assert.equal(calls.length, 1)
  assert.ok(calls[0].content[0].text.includes(c.shot))
  bridge.dispose()
})

test('a half-written baseline line is discarded through its newline', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const old = `${JSON.stringify(makeEntry(c.shot, { event_id: 'baseline-partial' })).slice(0, 50)}`
  await fs.writeFile(c.inboxPath, old)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()

  await fs.appendFile(c.inboxPath, 'rest-of-old-line\"}\n')
  await bridge.poll()
  assert.equal(calls.length, 0, 'tail of a baseline line must not be parsed as a new entry')

  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'after-baseline', ts: '2026-12-18 19:00:00' }))
  await bridge.poll()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].requestId, requestIdFor(JSON.stringify(makeEntry(c.shot, { event_id: 'after-baseline', ts: '2026-12-18 19:00:00' }))))
  bridge.dispose()
})

test('file truncation resets the cursor while seen hashes still deduplicate', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({ config, logger: quietLogger, prompt: async request => { calls.push(request); return { accepted: true } } })
  await bridge.initialize()
  const first = makeEntry(c.shot, { event_id: 'first' })
  const second = makeEntry(c.shot, { event_id: 'second' })
  await appendLine(c.inboxPath, first)
  await bridge.poll()
  assert.equal(calls.length, 1)

  await fs.writeFile(c.inboxPath, '')
  await bridge.poll()
  await appendLine(c.inboxPath, second)
  await bridge.poll()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].requestId, requestIdFor(JSON.stringify(second)))

  await appendLine(c.inboxPath, first)
  await bridge.poll()
  assert.equal(calls.length, 2, 'repeated historical line remains deduplicated')
  bridge.dispose()
})

test('a failed admission is audited, not retried, and later messages continue', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  const config = makeConfig(c)
  const calls = []
  const bridge = new InboxBridge({
    config,
    logger: quietLogger,
    prompt: async request => {
      calls.push(request)
      if (calls.length === 1) throw new Error('session/not-found: test failure')
      return { accepted: true }
    },
  })
  await bridge.initialize()
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'will-fail' }))
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'will-work' }))
  await bridge.poll()
  assert.equal(calls.length, 2)
  const audit = await readAudit(config)
  assert.deepEqual(audit.map(record => record.action), ['failed', 'prompted'])
  assert.match(audit[0].reason, /session\/not-found/)
  assert.equal(audit[0].sessionId, 'session-test-target')

  await bridge.poll()
  assert.equal(calls.length, 2, 'failed line must not be replayed on a later poll')
  bridge.dispose()
})

test('apply() starts through ctx.effect, calls real Host-shaped service, and cleanup stops polling', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  await fs.writeFile(c.inboxPath, '', 'utf8')
  const calls = []
  const host = fakeHostContext(async (request, signal) => {
    assert.ok(signal instanceof AbortSignal)
    assert.equal(signal.aborted, false)
    calls.push(request)
    return { accepted: true }
  })
  apply(host.ctx, { inboxPath: c.inboxPath, sessionId: 'session-live', pollIntervalMs: 100 })
  assert.equal(host.routes.length, 1)
  assert.equal(host.routes[0].kind, 'prefix')
  assert.equal(host.routes[0].path, CONTROL_BASE)
  assert.equal(typeof host.routes[0].handler, 'function')
  await sleep(150)
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'live-one' }))
  for (let i = 0; i < 30 && calls.length < 1; i++) await sleep(50)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 'session-live')
  assert.equal(calls[0].mode, 'queue')
  host.disposeAll()
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'after-dispose' }))
  await sleep(300)
  assert.equal(calls.length, 1, 'disposed plugin must not poll again')
})

test('rejected service response becomes an audited failure', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  await fs.writeFile(c.inboxPath, '', 'utf8')
  const host = fakeHostContext(async () => ({ accepted: false }))
  const config = makeConfig({ ...c, sessionId: 'session-rejecting' }, { pollIntervalMs: 100 })
  apply(host.ctx, { inboxPath: c.inboxPath, sessionId: 'session-rejecting', pollIntervalMs: 100 })
  await sleep(150)
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'rejected' }))
  let audit = []
  for (let i = 0; i < 30; i++) {
    audit = await readAudit(config).catch(() => [])
    if (audit.length > 0) break
    await sleep(50)
  }
  assert.equal(audit.length, 1)
  assert.equal(audit[0].action, 'failed')
  assert.match(audit[0].reason, /did not accept/)
  host.disposeAll()
})

test('a stalled Host prompt admission times out, aborts and is audited without blocking later work', async () => {
  const c = await makeCase()
  await makeShot(c.shot)
  await fs.writeFile(c.inboxPath, '', 'utf8')
  let seenSignal
  const host = fakeHostContext((request, signal) => {
    seenSignal = signal
    return new Promise(() => {}) // never settles and ignores the signal
  })
  const config = makeConfig(c, { sessionId: 'session-stalled', promptTimeoutMs: 1000 })
  apply(host.ctx, { inboxPath: c.inboxPath, sessionId: 'session-stalled', pollIntervalMs: 100, promptTimeoutMs: 1000 })
  await sleep(150)
  await appendLine(c.inboxPath, makeEntry(c.shot, { event_id: 'stalled' }))
  let audit = []
  for (let i = 0; i < 40; i++) {
    audit = await readAudit(config).catch(() => [])
    if (audit.length > 0) break
    await sleep(50)
  }
  assert.equal(audit.length, 1)
  assert.equal(audit[0].action, 'failed')
  assert.match(audit[0].reason, /timed out after 1000 ms/)
  assert.ok(seenSignal instanceof AbortSignal)
  assert.equal(seenSignal.aborted, true)
  host.disposeAll()
})

test('TargetStore loads, validates and persists the linked DSH conversation', async () => {
  const c = await makeCase()
  const filePath = path.join(c.dir, 'bridge-target.json')
  const store = new TargetStore({ filePath, initialSessionId: 'session-default', logger: quietLogger })
  assert.equal(store.get().sessionId, 'session-default')
  assert.equal(store.get().title, null)
  assert.equal(store.get().wakeWord, 'sys')
  assert.equal(store.get().qqConversation, '我的手机')
  store.set('session-other', '另一个对话')
  assert.equal(store.get().sessionId, 'session-other')
  assert.equal(store.get().title, '另一个对话')
  const changed = store.update({ wakeWord: ' 大 肥 鱼 ', qqConversation: 'AI小组作业' })
  assert.equal(changed.ok, true)
  assert.equal(changed.settings.wakeWord, '大肥鱼')
  assert.equal(changed.settings.qqConversation, 'AI小组作业')
  assert.ok(changed.settings.knownChats.includes('AI小组作业'))
  assert.equal(changed.settings.pendingWakeFrom, 'sys', 'changing the wake word queues one reminder with the old word')
  assert.equal(store.update({ qqConversation: 'AI小组作业' }).settings.pendingWakeFrom, 'sys', 'unrelated settings do not clear the reminder')
  assert.equal(store.update({ wakeWord: '   ' }).ok, false)
  const saved = JSON.parse(await fs.readFile(filePath, 'utf8'))
  assert.equal(saved.sessionId, 'session-other')
  assert.equal(saved.title, '另一个对话')
  const reloaded = new TargetStore({ filePath, initialSessionId: 'session-default', logger: quietLogger })
  assert.equal(reloaded.get().sessionId, 'session-other')
  assert.equal(reloaded.get().title, '另一个对话')
  assert.equal(reloaded.get().wakeWord, '大肥鱼')
  assert.equal(reloaded.get().qqConversation, 'AI小组作业')
  assert.equal(reloaded.get().pendingWakeFrom, 'sys', 'the pending reminder survives a reload')
  reloaded.clearWakeNotice()
  assert.equal(reloaded.get().pendingWakeFrom, null)
  assert.equal(new TargetStore({ filePath, initialSessionId: 'session-default', logger: quietLogger }).get().pendingWakeFrom, null)
  assert.throws(() => reloaded.set('   '), /non-empty/)
  assert.throws(() => reloaded.set('bad\nid'), /non-empty/)
  await fs.writeFile(filePath, '{bad json', 'utf8')
  assert.equal(new TargetStore({ filePath, initialSessionId: 'session-default', logger: quietLogger }).get().sessionId, 'session-default')
})

test('HTTP routes list conversations, switch the linked conversation, and reject unknown/forbidden requests', async () => {
  const c = await makeCase()
  const host = fakeHostContext()
  const items = [
    { sessionId: 'session-1111', projections: { values: { title: '主对话' } }, blank: false, running: false, updatedAt: 1 },
    { sessionId: 'session-2222', projections: { values: { title: '创造者对话' } }, blank: false, running: true, updatedAt: 2 },
    { sessionId: 'session-child', origin: 'subagent', projections: { values: { title: '子代理' } }, updatedAt: 3 },
    { sessionId: 'session-blank', projections: { values: {} }, blank: true, running: false, updatedAt: 4 },
  ]
  host.ctx.sessionController.list = async () => ({ items })
  apply(host.ctx, { inboxPath: c.inboxPath, sessionId: 'session-1111', pollIntervalMs: 100, workspace: c.dir })
  const route = host.routes[0]

  const call = ({ method = 'GET', sub, body, headers = {}, remote = '127.0.0.1' }) => new Promise((resolve, reject) => {
    const req = new EventEmitter()
    req.method = method
    req.url = CONTROL_BASE + sub
    req.headers = { host: '127.0.0.1:62391', origin: 'http://127.0.0.1:62391', ...headers }
    req.socket = { remoteAddress: remote }
    req.resume = () => {}
    req.destroy = () => {}
    const res = {
      headersSent: false,
      writeHead(code, responseHeaders) {
        this.statusCode = code
        this.headers = responseHeaders
        this.headersSent = true
      },
      end(data) {
        try { resolve({ status: this.statusCode, body: data ? JSON.parse(data) : null }) } catch (error) { reject(error) }
      },
    }
    route.handler(req, res)
    if (method === 'POST') {
      queueMicrotask(() => {
        if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
        req.emit('end')
      })
    }
  })

  const listed = await call({ sub: '/sessions' })
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.sessions.map(item => item.id), ['session-1111', 'session-2222', 'session-blank'])
  assert.deepEqual(listed.body.sessions.map(item => item.title), ['主对话', '创造者对话', null])
  assert.equal(listed.body.sessionId, 'session-1111')

  const switched = await call({ method: 'POST', sub: '/session', body: { sessionId: 'session-2222' } })
  assert.equal(switched.status, 200)
  assert.equal(switched.body.ok, true)
  assert.equal(switched.body.status.sessionId, 'session-2222')
  assert.equal(switched.body.status.sessionTitle, '创造者对话')
  const saved = JSON.parse(await fs.readFile(path.join(c.dir, 'bridge-target.json'), 'utf8'))
  assert.equal(saved.sessionId, 'session-2222')
  assert.equal(saved.title, '创造者对话')

  const settingsSaved = await call({ method: 'POST', sub: '/settings', body: { wakeWord: '大肥鱼', qqConversation: '文件传输助手' } })
  assert.equal(settingsSaved.status, 200)
  assert.equal(settingsSaved.body.status.wakeWord, '大肥鱼')
  assert.equal(settingsSaved.body.status.qqConversation, '文件传输助手')
  assert.ok(settingsSaved.body.status.knownChats.includes('文件传输助手'))
  const settingsBad = await call({ method: 'POST', sub: '/settings', body: { wakeWord: '' } })
  assert.equal(settingsBad.status, 400)
  const settingsPersisted = JSON.parse(await fs.readFile(path.join(c.dir, 'bridge-target.json'), 'utf8'))
  assert.equal(settingsPersisted.wakeWord, '大肥鱼')
  assert.equal(settingsPersisted.qqConversation, '文件传输助手')

  const unknown = await call({ method: 'POST', sub: '/session', body: { sessionId: 'session-missing' } })
  assert.equal(unknown.status, 404)
  assert.match(unknown.body.error, /conversation not found/)
  const subagent = await call({ method: 'POST', sub: '/session', body: { sessionId: 'session-child' } })
  assert.equal(subagent.status, 404)
  const missingBody = await call({ method: 'POST', sub: '/session', body: {} })
  assert.equal(missingBody.status, 400)
  const badJson = await call({ method: 'POST', sub: '/session', body: '{bad' })
  assert.equal(badJson.status, 400)
  const getOnly = await call({ method: 'POST', sub: '/sessions', body: {} })
  assert.equal(getOnly.status, 405)
  const forbidden = await call({ sub: '/sessions', remote: '10.0.0.5' })
  assert.equal(forbidden.status, 403)
  const crossSite = await call({ sub: '/sessions', headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(crossSite.status, 403)
  host.disposeAll()
})

test('control config validates absolute paths and defaults to no autostart', async () => {
  const c = await makeCase()
  const bridge = makeConfig(c)
  const control = normalizeControlConfig({}, bridge)
  assert.equal(control.autoStart, false)
  assert.equal(control.pidFile, path.join(c.dir, 'sentinel.pid'))
  assert.equal(control.targetFile, path.join(c.dir, 'bridge-target.json'))
  assert.ok(control.scriptPath.endsWith(path.join('sentinel', 'qq_sentinel.py')))
  assert.equal(existsSync(control.scriptPath), true, 'portable bundle should include its sentinel script')
  assert.ok(control.logPath.endsWith(path.join('tmp', 'qq_sentinel', 'sentinel.log')))
  assert.throws(() => normalizeControlConfig({ workspace: 'relative\\ws' }, bridge), /absolute/)
  assert.throws(() => normalizeControlConfig({ pythonPath: 'python.exe' }, bridge), /absolute/)
  assert.throws(() => normalizeControlConfig({ autoStart: 'yes' }, bridge), /autoStart/)
})

test('process matching only accepts Python running qq_sentinel.py', () => {
  assert.equal(isSentinelProcess({ ProcessId: 10, Name: 'python.exe', CommandLine: '"C:\\runtime\\python.exe" -u "C:\\ws\\tools\\qq_sentinel.py"' }), true)
  assert.equal(isSentinelProcess({ ProcessId: 11, Name: 'python3.13.exe', CommandLine: 'python tools/qq_sentinel.py' }), true)
  assert.equal(isSentinelProcess({ ProcessId: 12, Name: 'pythonw.exe', CommandLine: 'pythonw qq_sentinel.py' }), true)
  assert.equal(isSentinelProcess({ ProcessId: 13, Name: 'python.exe', CommandLine: 'python tools/qq_sentinel_filter.py' }), false)
  assert.equal(isSentinelProcess({ ProcessId: 14, Name: 'python.exe', CommandLine: 'python tools/test_qq_sentinel.py' }), false)
  assert.equal(isSentinelProcess({ ProcessId: 15, Name: 'node.exe', CommandLine: 'node qq_sentinel.py' }), false)
  assert.equal(isSentinelProcess({ ProcessId: 16, Name: 'python.exe', CommandLine: 'python -m pytest' }), false)
  assert.equal(isProcessAlive(12, () => { const error = new Error('denied'); error.code = 'EPERM'; throw error }), true)
  assert.equal(isProcessAlive(12, () => { const error = new Error('gone'); error.code = 'ESRCH'; throw error }), false)
})

function fakeControlEnvironment(c) {
  const workspace = path.join(c.dir, 'workspace')
  const scriptPath = path.join(workspace, 'tools', 'qq_sentinel.py')
  const pythonPath = path.join(c.dir, 'bundled-python.exe')
  const logPath = path.join(c.dir, 'logs', 'sentinel.log')
  const config = normalizeControlConfig({ workspace, pythonPath, scriptPath, logPath, autoStart: false }, makeConfig(c))
  const alive = new Set()
  const children = new Map()
  const spawnCalls = []
  let nextPid = 4100
  let scanCalls = 0
  let scanResult = []
  const spawnImpl = (command, args, options) => {
    nextPid += 1
    const child = new EventEmitter()
    child.pid = nextPid
    child.exitCode = null
    child.killed = false
    child.kill = () => { child.killed = true; return true }
    alive.add(child.pid)
    children.set(child.pid, child)
    spawnCalls.push({ command, args, options, pid: child.pid })
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  const killImpl = (pid, signal) => {
    if (!alive.has(pid)) {
      const error = new Error('no such process')
      error.code = 'ESRCH'
      throw error
    }
    alive.delete(pid)
    const child = children.get(pid)
    if (child && child.exitCode === null) {
      queueMicrotask(() => child.emit('exit', null, signal ?? null))
    }
  }
  const scanImpl = async () => {
    scanCalls += 1
    if (typeof scanResult === 'function') return scanResult()
    return scanResult
  }
  const env = {
    c,
    workspace,
    scriptPath,
    pythonPath,
    logPath,
    config,
    alive,
    children,
    spawnCalls,
    scanCalls: () => scanCalls,
    setScan(value) { scanResult = value },
    spawnImpl,
    killImpl,
    scanImpl,
    make(overrides = {}) {
      return new SentinelController({
        config,
        logger: quietLogger,
        spawnImpl,
        scanImpl,
        isAliveImpl: pid => alive.has(pid),
        killImpl,
        waitMs: 300,
        ...overrides,
      })
    },
  }
  return env
}

async function prepareFakeControl(c) {
  const env = fakeControlEnvironment(c)
  await fs.mkdir(path.dirname(env.scriptPath), { recursive: true })
  await fs.writeFile(env.scriptPath, '# test sentinel placeholder\n', 'utf8')
  await fs.writeFile(env.pythonPath, 'placeholder', 'utf8')
  return env
}

test('controller start spawns bundled Python with safe env, is idempotent, and status reflects child exit', async () => {
  const c = await makeCase()
  const env = await prepareFakeControl(c)
  const controller = env.make()
  assert.equal(controller.status().running, false)
  assert.equal(controller.status().state, 'stopped')

  const first = await controller.start()
  assert.equal(first.ok, true)
  assert.equal(first.changed, true)
  assert.equal(first.status.running, true)
  assert.equal(first.status.managed, true)
  assert.equal(first.status.pid, 4101)
  assert.equal(env.spawnCalls.length, 1)
  assert.equal(env.spawnCalls[0].command, env.pythonPath)
  assert.deepEqual(env.spawnCalls[0].args, ['-u', env.scriptPath])
  assert.equal(env.spawnCalls[0].options.cwd, env.workspace)
  assert.equal(env.spawnCalls[0].options.env.QQ_SENTINEL_AUTO_RESTORE, '0')
  assert.equal(env.spawnCalls[0].options.env.QQ_SENTINEL_WORKSPACE, env.workspace)
  assert.equal(env.spawnCalls[0].options.env.QQ_SENTINEL_OUT, c.dir)
  assert.equal(env.spawnCalls[0].options.env.PYTHONUNBUFFERED, '1')
  assert.equal(env.spawnCalls[0].options.windowsHide, true)
  assert.equal(env.spawnCalls[0].options.stdio[0], 'ignore')
  assert.equal(existsSync(env.config.pidFile), true)
  assert.equal(JSON.parse(await fs.readFile(env.config.pidFile, 'utf8')).pid, 4101)
  assert.equal(existsSync(env.logPath), true)

  const second = await controller.start()
  assert.equal(second.ok, true)
  assert.equal(second.alreadyRunning, true)
  assert.equal(second.changed, false)
  assert.equal(env.spawnCalls.length, 1, 'start must be idempotent while owned child is running')

  const child = env.children.get(4101)
  env.alive.delete(4101)
  child.exitCode = 1
  child.emit('exit', 1, null)
  const stopped = controller.status()
  assert.equal(stopped.running, false, 'status must flip as soon as the child exit event fires')
  assert.equal(stopped.lastExit.code, 1)
  assert.equal(existsSync(env.config.pidFile), false)

  const restarted = await controller.start()
  assert.equal(restarted.ok, true)
  assert.equal(restarted.status.pid, 4102)
  assert.equal(env.spawnCalls.length, 2)
  controller.dispose()
})

test('controller stop terminates owned child; dispose only stops owned child', async () => {
  const c = await makeCase()
  const env = await prepareFakeControl(c)
  const controller = env.make()
  await controller.start()
  const result = await controller.stop()
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.deepEqual(result.stopped, [4101])
  assert.equal(result.status.running, false)
  assert.equal(existsSync(env.config.pidFile), false)
  const again = await controller.stop()
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  controller.dispose()
})

test('controller adopts foreign sentinel on refresh/start and stop falls back to verified scan', async () => {
  const c = await makeCase()
  const env = await prepareFakeControl(c)
  env.alive.add(5001)
  env.alive.add(5002)
  env.setScan([
    { pid: 5001, name: 'python.exe', commandLine: 'python -u tools/qq_sentinel.py' },
    { pid: 5002, name: 'python.exe', commandLine: 'python tools/qq_sentinel.py' },
  ])
  const controller = env.make()
  const refreshed = await controller.refresh()
  assert.equal(refreshed.running, true)
  assert.equal(refreshed.managed, false)
  assert.deepEqual(refreshed.pids.sort(), [5001, 5002])
  const started = await controller.start()
  assert.equal(started.ok, true)
  assert.equal(started.alreadyRunning, true)
  assert.equal(env.spawnCalls.length, 0, 'must not spawn a duplicate when a foreign sentinel is running')

  const stopped = await controller.stop()
  assert.equal(stopped.ok, true)
  assert.equal(stopped.status.running, false)
  assert.equal(env.alive.size, 0)
  assert.equal(existsSync(env.config.pidFile), false)
})

test('controller fails closed on scan error or spawn failure and does not start a duplicate', async () => {
  const c = await makeCase()
  const env = await prepareFakeControl(c)
  env.setScan(async () => { throw new Error('scan denied') })
  const controller = env.make()
  const denied = await controller.start()
  assert.equal(denied.ok, false)
  assert.match(denied.error, /cannot verify existing sentinel/)
  assert.equal(env.spawnCalls.length, 0)
  assert.equal(controller.status().running, false)

  env.setScan([])
  const broken = env.make({ spawnImpl: () => { throw new Error('spawn ENOENT') } })
  const failed = await broken.start()
  assert.equal(failed.ok, false)
  assert.match(failed.error, /cannot start sentinel/)
  assert.match(broken.status().lastError, /spawn ENOENT/)
  assert.equal(broken.status().running, false)
  controller.dispose()
  broken.dispose()
})

test('controller reports missing bundled Python/script with explicit reasons', async () => {
  const c = await makeCase()
  const env = await prepareFakeControl(c)
  await fs.rm(env.pythonPath)
  const noPython = env.make()
  const result = await noPython.start()
  assert.equal(result.ok, false)
  assert.match(result.error, /bundled Python not found/)
  assert.equal(env.spawnCalls.length, 0)
  assert.equal(existsSync(env.config.pidFile), false)
  noPython.dispose()
})

test('bundle metadata, locales, icon and patch are self-consistent', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/qq-sentinel-bridge')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.4')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  for (const entry of pkg.files) {
    if (entry.includes('*')) continue
    const stat = await fs.stat(path.join(PLUGIN_DIR, entry))
    assert.ok(stat.isFile() || stat.isDirectory(), `missing packaged path ${entry}`)
  }
  for (const locale of ['zh', 'en']) {
    const messages = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'locale', `${locale}.json`), 'utf8'))
    assert.ok(messages.meta.title.length > 0)
    assert.ok(messages.meta.description.length > 30)
    assert.equal(messages.meta.detail, undefined)
  }
  const icon = await fs.readFile(path.join(PLUGIN_DIR, 'icon.svg'), 'utf8')
  assert.match(icon, /^<svg width="36" height="36" viewBox="0 0 36 36"/)
  assert.ok(!/<script|<style|<image|<text|onload=|onclick=/i.test(icon))
  assert.ok(Buffer.byteLength(icon) < 256 * 1024)
  const patch = await fs.readFile(path.join(PLUGIN_DIR, 'cordis.patch.yml'), 'utf8')
  assert.ok(patch.includes('id: qq-sentinel-bridge'))
  assert.ok(patch.includes('name: \'@local/qq-sentinel-bridge\''))
  assert.ok(patch.includes('conversation: \'我的手机\''))
  assert.ok(patch.includes('autoStart: false'))
  assert.ok(!patch.includes('C:\\'), 'bundle patch must stay portable (no author absolute paths)')
  for (const file of ['qq_sentinel.py', 'qq_sentinel_filter.py', 'winocr.ps1']) {
    const bundled = await fs.readFile(path.join(PLUGIN_DIR, 'sentinel', file))
    const canonical = await fs.readFile(path.join(WORKSPACE, 'tools', file))
    assert.ok(bundled.equals(canonical), `bundled sentinel/${file} must match tools/${file}`)
  }
  const client = await fs.readFile(path.join(PLUGIN_DIR, 'client.js'), 'utf8')
  assert.ok(client.includes("window.__ModuleLoader__.load({"))
  assert.ok(client.includes("id: '@local/qq-sentinel-bridge'"))
  assert.ok(client.includes("'sidebar.footer.action'"))
  assert.ok(client.includes("const BASE = '/api/qq-sentinel-bridge'"))
  assert.ok(client.includes("credentials: 'same-origin'"))
  assert.ok(!client.includes("'aria-pressed'"))
  assert.ok(client.includes("role: 'status'"))
  assert.ok(client.includes('const showError ='))
  assert.ok(client.includes('loading = status === null && busy === null && errorText === null'))
  assert.ok(client.includes("'conversation.label': '连接 QQ 的对话'"))
  assert.ok(client.includes("'data-plugin': 'qq-sentinel-conversation'"))
  assert.ok(client.includes('${BASE}/sessions'))
  assert.ok(client.includes('${BASE}/session'))
  assert.ok(!client.includes("'aria-pressed'"))
})

let passed = 0
let failed = 0
try {
  await fs.mkdir(TEST_ROOT, { recursive: true })
  for (const { name, fn } of tests) {
    try {
      await fn()
      passed++
      console.log(`ok ${passed + failed} - ${name}`)
    } catch (error) {
      failed++
      console.error(`not ok ${passed + failed} - ${name}`)
      console.error(error)
    }
  }
} finally {
  await fs.rm(TEST_ROOT, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
