import { spawn as nodeSpawn } from 'node:child_process'
import { promises as fs, closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BUNDLED_SENTINEL = path.resolve(HERE, '..', 'sentinel', 'qq_sentinel.py')

export const DEFAULT_WORKSPACE = path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace')
export const DEFAULT_PYTHON = path.join(
  os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe',
)

function absolute(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${field} must be a non-empty string`)
  if (!path.isAbsolute(value.trim())) throw new TypeError(`${field} must be an absolute path`)
  return path.resolve(value.trim())
}

/** Validate paths for the Host-side sentinel process controller. */
export function normalizeControlConfig(raw = {}, bridgeConfig) {
  const workspace = absolute(raw.workspace ?? process.env.DSH_DEFAULT_WORKSPACE ?? DEFAULT_WORKSPACE, 'config.workspace')
  const pythonPath = absolute(raw.pythonPath ?? process.env.QQ_SENTINEL_PYTHON ?? DEFAULT_PYTHON, 'config.pythonPath')
  const defaultScript = existsSync(BUNDLED_SENTINEL) ? BUNDLED_SENTINEL : path.join(workspace, 'tools', 'qq_sentinel.py')
  const scriptPath = absolute(raw.scriptPath ?? defaultScript, 'config.scriptPath')
  const defaultLog = path.join(workspace, 'tmp', 'qq_sentinel', 'sentinel.log')
  const logPath = absolute(raw.logPath ?? defaultLog, 'config.logPath')
  const autoStart = raw.autoStart ?? false
  if (typeof autoStart !== 'boolean') throw new TypeError('config.autoStart must be a boolean')
  const dataDir = path.dirname(bridgeConfig.inboxPath)
  return Object.freeze({
    workspace,
    pythonPath,
    scriptPath,
    logPath,
    autoStart,
    pidFile: path.join(dataDir, 'sentinel.pid'),
    targetFile: path.join(dataDir, 'bridge-target.json'),
    dataDir,
  })
}

export function isProcessAlive(pid, killImpl = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    killImpl(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Match only python processes actually running tools/qq_sentinel.py. */
export function isSentinelProcess(item) {
  if (!item || !Number.isInteger(item.ProcessId)) return false
  const name = String(item.Name ?? item.name ?? '').toLowerCase()
  if (!/^(?:pythonw?|py)(?:\d+(?:\.\d+)*)?\.exe$/.test(name)) return false
  const commandLine = String(item.CommandLine ?? item.commandLine ?? '')
  return /(?:^|[\s"'\\/])qq_sentinel\.py(?=$|[\s"'])/i.test(commandLine)
}

const PS_SCAN = [
  "$ErrorActionPreference='Stop'",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'python*' -or $_.Name -eq 'py.exe' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
].join('\n')

/**
 * Run the read-only process scan. Injectable for tests.
 */
export async function scanSentinelProcesses({
  spawnImpl = nodeSpawn,
  powershell = 'powershell.exe',
} = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCAN], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(error)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill?.() } catch {}
      reject(new Error('sentinel process scan timed out'))
    }, 10000)
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', chunk => { stdout += chunk })
    child.stderr?.on('data', chunk => { stderr += chunk })
    child.once('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error(`process scan failed (${code}): ${stderr.trim().slice(0, 300)}`))
        return
      }
      try {
        const text = stdout.trim()
        if (!text) {
          resolve([])
          return
        }
        const parsed = JSON.parse(text)
        const rows = Array.isArray(parsed) ? parsed : [parsed]
        resolve(rows.filter(isSentinelProcess).map(row => ({
          pid: row.ProcessId,
          name: row.Name,
          commandLine: row.CommandLine,
        })))
      } catch (error) {
        reject(new Error(`cannot parse process scan: ${String(error)}`))
      }
    })
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Owns the sentinel child process and falls back to a narrow process scan so a
 * previously running sentinel (for example one started by an agent job) is
 * still visible and stoppable from the page button.
 */
export class SentinelController {
  constructor({
    config,
    logger = console,
    spawnImpl = nodeSpawn,
    scanImpl = scanSentinelProcesses,
    isAliveImpl = isProcessAlive,
    killImpl = (pid, signal) => process.kill(pid, signal),
    fsImpl = fs,
    waitMs = 4000,
    now = () => Date.now(),
  }) {
    this.config = config
    this.logger = logger
    this.spawnImpl = spawnImpl
    this.scanImpl = scanImpl
    this.isAliveImpl = isAliveImpl
    this.killImpl = killImpl
    this.fsImpl = fsImpl
    this.waitMs = waitMs
    this.now = now
    this.owned = null
    this.startedAt = null
    this.foreignPids = new Set()
    this.lastExit = null
    this.lastError = null
    this.lock = Promise.resolve()
    this.disposed = false
    this.lastScanAt = 0
  }

  #log(level, message) {
    const fn = this.logger && typeof this.logger[level] === 'function'
      ? this.logger[level].bind(this.logger)
      : null
    if (fn) fn(`[qq-sentinel-bridge] ${message}`)
  }

  async #withLock(fn) {
    const previous = this.lock
    let release
    this.lock = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }

  #ownedAlive() {
    return this.owned !== null && this.owned.exitCode === null && this.isAliveImpl(this.owned.pid)
  }

  #readPidFile() {
    try {
      const parsed = JSON.parse(readFileSync(this.config.pidFile, 'utf8'))
      return Number.isInteger(parsed?.pid) && parsed.pid > 0 ? parsed : null
    } catch {
      return null
    }
  }

  #writePidFile(pid) {
    try {
      writeFileSync(this.config.pidFile, `${JSON.stringify({ pid, startedAt: new Date(this.now()).toISOString(), scriptPath: this.config.scriptPath })}\n`, 'utf8')
    } catch (error) {
      this.#log('warn', `cannot write pid file: ${String(error)}`)
    }
  }

  #removePidFile(pid = null) {
    try {
      const info = this.#readPidFile()
      if (pid === null || info === null || info.pid === pid) rmSync(this.config.pidFile, { force: true })
    } catch {}
  }

  #pruneForeign() {
    for (const pid of [...this.foreignPids]) {
      if (!this.isAliveImpl(pid)) this.foreignPids.delete(pid)
    }
  }

  /** Synchronous status for the HTTP endpoint and Client polling. */
  status() {
    if (this.#ownedAlive()) {
      return {
        running: true,
        state: 'running',
        pid: this.owned.pid,
        managed: true,
        pids: [this.owned.pid],
        startedAt: this.startedAt,
        lastExit: this.lastExit,
        lastError: this.lastError,
        logPath: this.config.logPath,
      }
    }
    this.#pruneForeign()
    const fromFile = this.#readPidFile()
    if (fromFile !== null && this.isAliveImpl(fromFile.pid) && !this.foreignPids.has(fromFile.pid)) {
      this.foreignPids.add(fromFile.pid)
    }
    if (this.foreignPids.size > 0) {
      const pids = [...this.foreignPids]
      return {
        running: true,
        state: 'running',
        pid: pids[0],
        managed: false,
        pids,
        startedAt: fromFile?.pid === pids[0] ? fromFile.startedAt ?? null : null,
        lastExit: this.lastExit,
        lastError: this.lastError,
        logPath: this.config.logPath,
      }
    }
    return {
      running: false,
      state: 'stopped',
      pid: null,
      managed: false,
      pids: [],
      startedAt: null,
      lastExit: this.lastExit,
      lastError: this.lastError,
      logPath: this.config.logPath,
    }
  }

  /** Scan process table for sentinels not owned by this controller. */
  async refresh() {
    if (this.#ownedAlive()) return this.status()
    try {
      const found = await this.scanImpl()
      const current = this.#ownedAlive() ? this.owned.pid : -1
      this.foreignPids = new Set(found.map(item => item.pid).filter(pid => pid !== current && this.isAliveImpl(pid)))
      this.lastScanAt = this.now()
      if (this.foreignPids.size > 0 && !existsSync(this.config.pidFile)) {
        const first = this.foreignPids.values().next().value
        this.#writePidFile(first)
      }
    } catch (error) {
      this.#log('warn', `cannot scan sentinel processes: ${String(error?.message ?? error)}`)
    }
    return this.status()
  }

  /** Start the bundled Python sentinel; idempotent when one is already running. */
  async start() {
    return this.#withLock(async () => {
      if (this.disposed) return { ok: false, error: 'plugin is disposed', changed: false, status: this.status() }
      if (this.#ownedAlive()) return { ok: true, alreadyRunning: true, changed: false, status: this.status() }
      try {
        const found = await this.scanImpl()
        if (found.length > 0) {
          this.foreignPids = new Set(found.map(item => item.pid))
          const first = found[0]
          if (!existsSync(this.config.pidFile)) this.#writePidFile(first.pid)
          return { ok: true, alreadyRunning: true, changed: false, status: this.status() }
        }
      } catch (error) {
        // If we cannot prove nobody is running, do not risk spawning a duplicate.
        this.lastError = `cannot verify existing sentinel processes: ${String(error?.message ?? error)}`
        return { ok: false, error: this.lastError, changed: false, status: this.status() }
      }
      if (!existsSync(this.config.pythonPath)) {
        this.lastError = `bundled Python not found: ${this.config.pythonPath}`
        return { ok: false, error: this.lastError, changed: false, status: this.status() }
      }
      if (!existsSync(this.config.scriptPath)) {
        this.lastError = `sentinel script not found: ${this.config.scriptPath}`
        return { ok: false, error: this.lastError, changed: false, status: this.status() }
      }
      let logFd = null
      try {
        await this.fsImpl.mkdir(path.dirname(this.config.logPath), { recursive: true })
        logFd = openSync(this.config.logPath, 'a')
        const child = this.spawnImpl(this.config.pythonPath, ['-u', this.config.scriptPath], {
          cwd: this.config.workspace,
          env: {
            ...process.env,
            QQ_SENTINEL_AUTO_RESTORE: '0',
            QQ_SENTINEL_WORKSPACE: this.config.workspace,
            QQ_SENTINEL_OUT: this.config.dataDir,
            PYTHONUNBUFFERED: '1',
            PYTHONIOENCODING: 'utf-8',
          },
          stdio: ['ignore', logFd, logFd],
          windowsHide: true,
        })
        if (logFd !== null) {
          try { closeSync(logFd) } catch {}
          logFd = null
        }
        this.lastError = null
        this.startedAt = new Date(this.now()).toISOString()
        this.owned = child
        this.#writePidFile(child.pid)
        this.#log('info', `spawning sentinel pid=${child.pid} python=${this.config.pythonPath}`)
        const spawned = await new Promise((resolve, reject) => {
          let done = false
          child.once?.('spawn', () => {
            if (done) return
            done = true
            resolve()
          })
          child.once?.('error', error => {
            if (done) return
            done = true
            reject(error)
          })
        })
        void spawned
        child.on?.('exit', (code, signal) => {
          if (this.owned === child) {
            this.owned = null
            this.startedAt = null
          }
          this.lastExit = { at: new Date(this.now()).toISOString(), code, signal, pid: child.pid }
          this.#removePidFile(child.pid)
          this.#log(code === 0 ? 'info' : 'warn', `sentinel pid=${child.pid} exited code=${code} signal=${signal}`)
        })
        child.on?.('error', error => {
          this.lastError = String(error?.message ?? error)
          this.#log('error', `sentinel process error: ${this.lastError}`)
        })
        return { ok: true, changed: true, status: this.status() }
      } catch (error) {
        if (logFd !== null) {
          try { closeSync(logFd) } catch {}
        }
        this.owned = null
        this.startedAt = null
        this.#removePidFile()
        this.lastError = `cannot start sentinel: ${String(error?.message ?? error)}`
        this.#log('error', this.lastError)
        return { ok: false, error: this.lastError, changed: false, status: this.status() }
      }
    })
  }

  /** Capture the currently open QQ chat header via bundled Python `--title` mode. */
  async detectCurrentChatTitle() {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = this.spawnImpl(this.config.pythonPath, ['-u', this.config.scriptPath, '--title'], {
          cwd: this.config.workspace,
          env: {
            ...process.env,
            QQ_SENTINEL_AUTO_RESTORE: '0',
            QQ_SENTINEL_WORKSPACE: this.config.workspace,
            QQ_SENTINEL_OUT: this.config.dataDir,
            PYTHONUNBUFFERED: '1',
            PYTHONIOENCODING: 'utf-8',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      } catch (error) {
        reject(error)
        return
      }
      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill?.() } catch {}
        reject(new Error('QQ chat title detection timed out'))
      }, 20000)
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', chunk => { stdout += chunk })
      child.stderr?.on('data', chunk => { stderr += chunk })
      child.once('error', error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', code => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
          const parsed = JSON.parse(line)
          if (code === 0 && parsed?.ok === true && typeof parsed.title === 'string' && parsed.title !== '') resolve(parsed.title)
          else reject(new Error(`cannot read current QQ chat title${stderr.trim() ? `: ${stderr.trim().slice(0, 200)}` : ''}`))
        } catch (error) {
          reject(new Error(`cannot parse QQ chat title result: ${String(error?.message ?? error)}`))
        }
      })
    })
  }

  async #terminate(pid) {
    if (!Number.isInteger(pid) || pid <= 0 || !this.isAliveImpl(pid)) return { pid, ok: true, alreadyStopped: true }
    const deadline = this.now() + this.waitMs
    try {
      this.killImpl(pid, 'SIGTERM')
    } catch (error) {
      if (error?.code === 'ESRCH') return { pid, ok: true, alreadyStopped: true }
    }
    while (this.now() < deadline) {
      if (!this.isAliveImpl(pid)) return { pid, ok: true }
      await sleep(50)
    }
    // Escalate only for a process that we verified as a qq_sentinel.py runner.
    try {
      this.killImpl(pid, 'SIGKILL')
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        return { pid, ok: false, error: String(error?.message ?? error) }
      }
    }
    for (let i = 0; i < 10; i++) {
      if (!this.isAliveImpl(pid)) return { pid, ok: true, forced: true }
      await sleep(50)
    }
    return { pid, ok: false, error: 'process did not exit after kill' }
  }

  /** Stop the owned child and any other verified qq_sentinel.py Python process. */
  async stop() {
    return this.#withLock(async () => {
      const targets = new Set()
      if (this.#ownedAlive()) targets.add(this.owned.pid)
      this.#pruneForeign()
      for (const pid of this.foreignPids) targets.add(pid)
      const fromFile = this.#readPidFile()
      if (fromFile !== null && this.isAliveImpl(fromFile.pid)) targets.add(fromFile.pid)
      try {
        // Fresh scan catches a sentinel started outside the plugin after load.
        // An owned child is always safe to include; foreign PIDs come only
        // from isSentinelProcess (python + exact qq_sentinel.py argument).
        const found = await this.scanImpl()
        for (const item of found) targets.add(item.pid)
      } catch (error) {
        this.#log('warn', `stop scan failed: ${String(error?.message ?? error)}`)
      }
      const results = []
      for (const pid of targets) {
        if (pid === process.pid) continue
        const result = await this.#terminate(pid)
        results.push(result)
        if (result.ok) {
          this.foreignPids.delete(pid)
          if (this.owned?.pid === pid) {
            try { this.owned.kill?.('SIGKILL') } catch {}
            this.owned = null
            this.startedAt = null
          }
        }
      }
      // Owned child may have observed exit slightly later; make status truthful.
      await sleep(60)
      this.#pruneForeign()
      if (!this.#ownedAlive() && !existsSync(this.config.pidFile)) {
        // nothing
      }
      if (this.foreignPids.size === 0) this.#removePidFile()
      const failed = results.filter(item => !item.ok)
      const ok = failed.length === 0
      if (!ok) this.lastError = `failed to stop sentinel pid(s): ${failed.map(item => `${item.pid} (${item.error})`).join(', ')}`
      else this.lastError = null
      const status = this.status()
      if (!status.running) this.#removePidFile()
      return {
        ok,
        changed: results.some(item => item.ok && !item.alreadyStopped),
        stopped: results.filter(item => item.ok).map(item => item.pid),
        ...(ok ? {} : { error: this.lastError }),
        status: this.status(),
      }
    })
  }

  dispose() {
    this.disposed = true
    const child = this.owned
    if (child !== null && this.#ownedAlive()) {
      try { this.killImpl(child.pid, 'SIGTERM') } catch {}
      try { child.kill?.('SIGTERM') } catch {}
      this.#log('info', `plugin disposed; stopped owned sentinel pid=${child.pid}`)
    }
    this.owned = null
    this.startedAt = null
    if (child !== null) this.#removePidFile(child.pid)
  }
}
