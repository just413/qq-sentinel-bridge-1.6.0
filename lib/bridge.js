import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  buildPrompt,
  errorText,
  hashLine,
  requestIdFor,
  validateEntry,
} from './core.js'

const MAX_PARTIAL_BYTES = 1024 * 1024

function isMissing(error) {
  return error !== null && typeof error === 'object' && error.code === 'ENOENT'
}

/**
 * Incrementally tails the JSONL inbox. Existing content at startup is a
 * baseline and is never replayed; only entries appended afterwards can wake a
 * session. All I/O stays local to the configured inbox and audit paths.
 */
export class InboxBridge {
  constructor({ config, prompt, logger = null, now = () => Date.now(), getSessionId = null, getConversation = null, getWakeNotice = null, consumeWakeNotice = null }) {
    if (typeof prompt !== 'function') throw new TypeError('prompt must be a function')
    this.config = config
    this.prompt = prompt
    this.logger = logger
    this.now = now
    this.getSessionId = typeof getSessionId === 'function' ? getSessionId : null
    this.getConversation = typeof getConversation === 'function' ? getConversation : null
    this.getWakeNotice = typeof getWakeNotice === 'function' ? getWakeNotice : null
    this.consumeWakeNotice = typeof consumeWakeNotice === 'function' ? consumeWakeNotice : null
    this.offset = null
    this.partial = Buffer.alloc(0)
    this.skipPartial = false
    this.polling = false
    this.disposed = false
    this.timer = null
    this.seen = new Set()
  }

  #log(level, message) {
    const fn = this.logger && typeof this.logger[level] === 'function'
      ? this.logger[level].bind(this.logger)
      : null
    if (fn) fn(`[qq-sentinel-bridge] ${message}`)
  }

  /**
   * Baseline the current inbox size and start the non-overlapping poll loop.
   */
  start() {
    if (this.disposed) return
    void this.initialize().then(() => {
      if (!this.disposed) this.#schedule(0)
    })
  }

  /**
   * Record the current end of the inbox without dispatching any existing line.
   */
  async initialize() {
    this.offset = 0
    this.partial = Buffer.alloc(0)
    this.skipPartial = false
    try {
      const buffer = await fs.readFile(this.config.inboxPath)
      this.offset = buffer.length
      // A line already half-written at startup belongs to the baseline. Discard
      // it through its terminating newline rather than dispatching its tail.
      this.skipPartial = buffer.length > 0 && buffer[buffer.length - 1] !== 0x0a
    } catch (error) {
      if (!isMissing(error)) {
        this.#log('warn', `cannot read inbox baseline: ${errorText(error)}`)
      }
      this.offset = 0
    }
  }

  #schedule(delay) {
    if (this.disposed) return
    this.timer = setTimeout(() => {
      void this.#tick()
    }, delay)
  }

  async #tick() {
    if (this.disposed) return
    try {
      await this.poll()
    } catch (error) {
      this.#log('warn', `poll failed: ${errorText(error)}`)
    }
    if (!this.disposed) this.#schedule(this.config.pollIntervalMs)
  }

  dispose() {
    this.disposed = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /**
   * Read bytes appended since the previous poll and dispatch complete lines.
   * Safe to call directly in tests; overlapping calls are ignored.
   */
  async poll() {
    if (this.disposed || this.polling || this.offset === null) return
    this.polling = true
    try {
      let stat
      try {
        stat = await fs.stat(this.config.inboxPath)
      } catch (error) {
        if (isMissing(error)) return
        throw error
      }
      if (!stat.isFile()) return
      if (stat.size < this.offset) {
        // Truncated or replaced: start over at the new beginning.
        this.offset = 0
        this.partial = Buffer.alloc(0)
        this.skipPartial = false
      }
      if (stat.size === this.offset) return

      const length = stat.size - this.offset
      const buffer = Buffer.alloc(length)
      const handle = await fs.open(this.config.inboxPath, 'r')
      let bytesRead = 0
      try {
        const result = await handle.read(buffer, 0, length, this.offset)
        bytesRead = result.bytesRead
      } finally {
        await handle.close()
      }
      this.offset += bytesRead
      let chunk = buffer.subarray(0, bytesRead)

      if (this.skipPartial) {
        const firstNewline = chunk.indexOf(0x0a)
        if (firstNewline === -1) return
        chunk = chunk.subarray(firstNewline + 1)
        this.skipPartial = false
      }

      this.partial = this.partial.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.partial, chunk])

      let newline
      while ((newline = this.partial.indexOf(0x0a)) !== -1) {
        const line = this.partial.subarray(0, newline).toString('utf8').replace(/\r$/, '')
        this.partial = this.partial.subarray(newline + 1)
        if (line.trim() !== '') await this.#handleLine(line)
        if (this.disposed) break
      }

      // A corrupt or oversized trailing line must not pin memory forever.
      if (this.partial.length > MAX_PARTIAL_BYTES) {
        this.partial = Buffer.alloc(0)
        this.skipPartial = true
        await this.#audit({ action: 'invalid', reason: 'partial line exceeded 1 MiB; skipped', requestId: null })
      }
    } finally {
      this.polling = false
    }
  }

  async #handleLine(rawLine) {
    const hash = hashLine(rawLine)
    if (this.seen.has(hash)) return
    this.seen.add(hash)
    if (this.seen.size > this.config.maxSeen) {
      const oldest = this.seen.values().next().value
      this.seen.delete(oldest)
    }
    const requestId = requestIdFor(rawLine)

    let parsed
    try {
      parsed = JSON.parse(rawLine)
    } catch (error) {
      await this.#audit({
        action: 'invalid',
        reason: `invalid JSON: ${errorText(error)}`,
        requestId: null,
        raw: rawLine.slice(0, 2000),
      })
      this.#log('warn', 'ignored an invalid inbox line')
      return
    }

    const allowedConversation = this.getConversation === null ? this.config.conversation : this.getConversation()
    const checked = validateEntry(parsed, { ...this.config, conversation: allowedConversation })
    if (!checked.ok) {
      await this.#audit({ action: 'invalid', reason: checked.reason, requestId: null, entry: parsed })
      this.#log('warn', `ignored inbox entry: ${checked.reason}`)
      return
    }

    const entry = checked.value
    if (entry.legacy) {
      this.#log('warn', 'accepted a legacy inbox line without a conversation field as 「我的手机」')
    }
    let shotStat
    try {
      shotStat = await fs.stat(entry.shot)
    } catch (error) {
      const reason = isMissing(error) ? 'screenshot file does not exist' : `cannot stat screenshot: ${errorText(error)}`
      await this.#audit({ action: 'invalid', reason, requestId, entry })
      this.#log('warn', `ignored inbox entry: ${reason}`)
      return
    }
    if (!shotStat.isFile()) {
      await this.#audit({ action: 'invalid', reason: 'screenshot path is not a file', requestId, entry })
      this.#log('warn', 'ignored inbox entry: screenshot path is not a file')
      return
    }

    const wakeNotice = this.getWakeNotice === null ? null : this.getWakeNotice()
    const text = buildPrompt(entry, this.config, wakeNotice)
    const sessionId = this.getSessionId === null ? this.config.sessionId : this.getSessionId()
    try {
      await this.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      })
    } catch (error) {
      // No automatic replay: an ambiguous timeout may already have admitted the
      // prompt. The failed attempt stays in the audit log for manual recovery.
      const reason = errorText(error)
      await this.#audit({ action: 'failed', reason, requestId, sessionId, entry })
      this.#log('error', `failed to wake session ${sessionId}: ${reason}`)
      return
    }

    await this.#audit({ action: 'prompted', requestId, sessionId, entry })
    // 唤醒词改名提醒只送一次：送达成功才清标记，失败则留给下一条消息。
    if (wakeNotice !== null && this.consumeWakeNotice !== null) {
      try { this.consumeWakeNotice() } catch (error) { this.#log('warn', `cannot clear wake notice: ${errorText(error)}`) }
    }
    this.#log('info', `woke session ${sessionId} for ${entry.ts || 'a new QQ message'}`)
  }

  async #audit(record) {
    const line = `${JSON.stringify({ at: new Date(this.now()).toISOString(), ...record })}\n`
    try {
      await fs.mkdir(path.dirname(this.config.auditPath), { recursive: true })
      await fs.appendFile(this.config.auditPath, line, 'utf8')
    } catch (error) {
      this.#log('error', `cannot write audit log ${this.config.auditPath}: ${errorText(error)}`)
    }
  }
}
