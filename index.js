import { InboxBridge } from './lib/bridge.js'
import { normalizeConfig } from './lib/core.js'
import { normalizeControlConfig, SentinelController } from './lib/sentinel-control.js'
import { TargetStore } from './lib/target-store.js'

/** Host services: prompt admission for wake-ups, webServer for the same-origin control endpoint. */
export const inject = ['sessionController', 'webServer']

export const CONTROL_BASE = '/api/qq-sentinel-bridge'

function json(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text === '' ? {} : JSON.parse(text))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

/** Fence the control endpoint to loopback requests from this DSH page. */
function trusted(req) {
  const address = req.socket?.remoteAddress
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false
  const { host, origin, 'sec-fetch-site': secFetchSite } = req.headers
  if (typeof host !== 'string') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  const hostname = hostUrl.hostname
  if (hostname !== '127.0.0.1' && hostname !== '::1' && hostname !== '[::1]' && hostname !== 'localhost') return false
  if (secFetchSite === 'cross-site') return false
  if (origin === undefined) return true
  if (typeof origin !== 'string' || origin === 'null') return false
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

function projectionTitle(item) {
  const raw = item?.projections?.values?.title
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
}

/**
 * List the ordinary DSH conversations that the picker can link to QQ.
 * Uses the Host's read-only Session catalog, so no profile file is edited.
 */
async function listConversations(ctx) {
  const result = await ctx.sessionController.list({}, AbortSignal.timeout(5000))
  const items = Array.isArray(result?.items) ? result.items : []
  return items
    .filter(item => item !== null && typeof item === 'object'
      && typeof item.sessionId === 'string'
      && item.origin !== 'subagent')
    .map(item => ({
      id: item.sessionId,
      title: projectionTitle(item),
      blank: item.blank === true,
      running: item.running === true,
      updatedAt: item.updatedAt,
    }))
    .slice(0, 200)
}

/**
 * Watch the QQ sentinel inbox and inject a prompt into the linked session.
 * Also exposes the page's sentinel start/stop and conversation picker through
 * a same-origin, authenticated WebServer route. It never opens a separate port.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const controlConfig = normalizeControlConfig(rawConfig, config)
  const logger = ctx.logger ?? console
  const target = new TargetStore({
    filePath: controlConfig.targetFile,
    initialSessionId: config.sessionId,
    initialWakeWord: config.wakeWord,
    initialQqConversation: config.conversation,
    logger,
  })
  const targetTitles = new Map()

  const decorateStatus = (status) => {
    const current = target.get()
    return {
      ...status,
      sessionId: current.sessionId,
      sessionTitle: current.title ?? targetTitles.get(current.sessionId) ?? null,
      wakeWord: current.wakeWord,
      qqConversation: current.qqConversation,
      knownChats: current.knownChats,
    }
  }

  const controller = new SentinelController({ config: controlConfig, logger })
  ctx.effect(() => {
    if (controlConfig.autoStart) {
      void controller.start().catch(error => logger.warn?.(`[qq-sentinel-bridge] autostart failed: ${String(error)}`))
    }
    return () => controller.dispose()
  }, 'qq-sentinel-bridge: sentinel process')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: CONTROL_BASE,
    handler: (req, res) => {
      const run = async () => {
        if (!trusted(req)) {
          json(res, 403, { ok: false, error: 'forbidden' })
          return
        }
        let sub = '/'
        try {
          sub = new URL(req.url ?? '/', 'http://x').pathname.slice(CONTROL_BASE.length).replace(/\/+$/u, '') || '/'
        } catch {}

        if (sub === '/status') {
          if (req.method !== 'GET') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          if (!controller.status().running && Date.now() - controller.lastScanAt > 8000) {
            await controller.refresh()
          }
          const current = target.get()
          if (current.title === null && !targetTitles.has(current.sessionId)) {
            try {
              const sessions = await listConversations(ctx)
              for (const item of sessions) targetTitles.set(item.id, item.title)
            } catch {}
          }
          json(res, 200, { ok: true, ...decorateStatus(controller.status()) })
          return
        }

        if (sub === '/sessions') {
          if (req.method !== 'GET') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          const sessions = await listConversations(ctx)
          for (const item of sessions) targetTitles.set(item.id, item.title)
          json(res, 200, { ok: true, sessions, sessionId: target.get().sessionId })
          return
        }

        if (sub === '/session') {
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          let body
          try {
            body = await readJsonBody(req)
          } catch (error) {
            json(res, 400, { ok: false, error: String(error?.message ?? error) })
            return
          }
          const wanted = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
          if (wanted === '') {
            json(res, 400, { ok: false, error: 'sessionId is required' })
            return
          }
          let sessions
          try {
            sessions = await listConversations(ctx)
          } catch (error) {
            json(res, 500, { ok: false, error: `cannot list conversations: ${String(error?.message ?? error)}` })
            return
          }
          for (const item of sessions) targetTitles.set(item.id, item.title)
          const found = sessions.find(item => item.id === wanted)
          if (found === undefined) {
            json(res, 404, { ok: false, error: `conversation not found: ${wanted}` })
            return
          }
          target.set(found.id, found.title)
          logger.info?.(`[qq-sentinel-bridge] linked conversation -> ${found.id}${found.title ? ` (${found.title})` : ''}`)
          json(res, 200, { ok: true, status: decorateStatus(controller.status()) })
          return
        }

        if (sub === '/settings') {
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          let body
          try {
            body = await readJsonBody(req)
          } catch (error) {
            json(res, 400, { ok: false, error: String(error?.message ?? error) })
            return
          }
          const updated = target.update({
            ...(body?.wakeWord === undefined ? {} : { wakeWord: body.wakeWord }),
            ...(body?.qqConversation === undefined ? {} : { qqConversation: body.qqConversation }),
          })
          if (!updated.ok) {
            json(res, 400, { ok: false, error: updated.error })
            return
          }
          json(res, 200, {
            ok: true,
            ...(updated.warning ? { warning: updated.warning } : {}),
            status: decorateStatus(controller.status()),
          })
          return
        }

        if (sub === '/qq-chat/detect') {
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          req.resume()
          try {
            const detected = await controller.detectCurrentChatTitle()
            const updated = target.update({ qqConversation: detected })
            if (!updated.ok) {
              json(res, 400, { ok: false, error: updated.error })
              return
            }
            logger.info?.(`[qq-sentinel-bridge] QQ receive conversation -> ${updated.settings.qqConversation}`)
            json(res, 200, { ok: true, detected, status: decorateStatus(controller.status()) })
          } catch (error) {
            json(res, 422, { ok: false, error: String(error?.message ?? error) })
          }
          return
        }

        if (sub === '/start' || sub === '/stop') {
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          req.resume()
          const result = sub === '/start' ? await controller.start() : await controller.stop()
          const code = result.ok ? 200 : 500
          json(res, code, { ...result, status: decorateStatus(result.status) })
          return
        }
        json(res, 404, { ok: false, error: 'not found' })
      }
      void run().catch(error => {
        logger.error?.(`[qq-sentinel-bridge] control request failed: ${String(error?.message ?? error)}`)
        if (!res.headersSent) json(res, 500, { ok: false, error: String(error?.message ?? error) })
        else { try { res.end() } catch {} }
      })
    },
  }), 'qq-sentinel-bridge: control routes')

  ctx.effect(() => {
    const bridge = new InboxBridge({
      config,
      logger,
      getSessionId: () => target.get().sessionId,
      getConversation: () => target.get().qqConversation,
      getWakeNotice: () => {
        const current = target.get()
        return current.pendingWakeFrom === null || current.pendingWakeFrom === undefined
          ? null
          : { from: current.pendingWakeFrom, to: current.wakeWord }
      },
      consumeWakeNotice: () => target.clearWakeNotice(),
      prompt: async (request) => {
        const abort = new AbortController()
        let timer
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error(`prompt admission timed out after ${config.promptTimeoutMs} ms`)
            abort.abort(error)
            reject(error)
          }, config.promptTimeoutMs)
        })
        try {
          // Race explicitly: the Host prompt method checks its signal up front
          // but may not reject later if an implementation stalls internally.
          const admission = Promise.resolve().then(() => ctx.sessionController.prompt(request, abort.signal))
          const result = await Promise.race([admission, timeout])
          if (result?.accepted !== true) {
            throw new Error('sessionController.prompt did not accept the prompt')
          }
          return result
        } finally {
          clearTimeout(timer)
        }
      },
    })
    bridge.start()
    if (typeof logger.info === 'function') {
      logger.info(`[qq-sentinel-bridge] watching ${config.inboxPath} -> session ${target.get().sessionId}`)
    }
    return () => bridge.dispose()
  }, 'qq-sentinel-bridge: inbox watcher')
}
