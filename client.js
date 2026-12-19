// Browser half of @local/qq-sentinel-bridge.
// A compact always-visible sidebar-footer control shows real sentinel status,
// starts/stops tools/qq_sentinel.py, and selects which DSH conversation is
// linked to QQ. All operations use the Host's same-origin authenticated route.
window.__ModuleLoader__.load({
  id: '@local/qq-sentinel-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    let createPortal = null
    try { createPortal = require('react-dom').createPortal } catch {}
    const BASE = '/api/qq-sentinel-bridge'
    const NS = 'qqSentinelBridge'

    const zh = {
      title: 'QQ 哨兵',
      'status.running': '运行中',
      'status.stopped': '已停止',
      'status.loading': '读取中…',
      'status.starting': '启动中…',
      'status.stopping': '停止中…',
      'status.error': '操作失败',
      'action.stop': '点击停止 QQ 哨兵',
      'action.start': '点击启动 QQ 哨兵',
      'conversation.label': '连接 QQ 的对话',
      'conversation.untitled': '未命名对话',
      'conversation.choose': '请选择要连接的对话…',
      'conversation.switching': '正在切换…',
      'settings.wakeLabel': '唤醒词',
      'settings.wakePlaceholder': '如 sys 或 大肥鱼',
      'settings.qqLabel': 'QQ 接收对话',
      'settings.refresh': '读取当前打开的 QQ 对话并绑定',
      'settings.refreshShort': '读取当前',
      'settings.saving': '保存中…',
      'settings.detecting': '读取中…',
      'settings.title': 'QQ 哨兵设置',
      'settings.open': '打开 QQ 哨兵设置',
      'settings.close': '关闭设置',
      'action.startShort': '启动哨兵',
      'action.stopShort': '停止哨兵',
    }
    const en = {
      title: 'QQ sentinel',
      'status.running': 'Running',
      'status.stopped': 'Stopped',
      'status.loading': 'Checking…',
      'status.starting': 'Starting…',
      'status.stopping': 'Stopping…',
      'status.error': 'Action failed',
      'action.stop': 'Stop QQ sentinel',
      'action.start': 'Start QQ sentinel',
      'conversation.label': 'Conversation linked to QQ',
      'conversation.untitled': 'Untitled conversation',
      'conversation.choose': 'Choose a conversation…',
      'conversation.switching': 'Switching…',
      'settings.wakeLabel': 'Wake word',
      'settings.wakePlaceholder': 'e.g. sys or 大肥鱼',
      'settings.qqLabel': 'QQ receive chat',
      'settings.refresh': 'Read and bind the currently open QQ chat',
      'settings.refreshShort': 'Read current',
      'settings.saving': 'Saving…',
      'settings.detecting': 'Reading…',
      'settings.title': 'QQ sentinel settings',
      'settings.open': 'Open QQ sentinel settings',
      'settings.close': 'Close settings',
      'action.startShort': 'Start sentinel',
      'action.stopShort': 'Stop sentinel',
    }

    const CSS = [
      '.qqsb-wrap{display:inline-flex;align-items:center;position:relative;max-width:100%;-webkit-app-region:no-drag}',
      '.qqsb-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:7px;height:32px;padding:0 10px;border:none;border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary,#1b1b20);font:inherit;font-size:13px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;-webkit-app-region:no-drag;transition:background .14s ease}',
      '.qqsb-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06))}',
      '.qqsb-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}',
      '.qqsb-btn:disabled{cursor:default;opacity:.72}',
      '.qqsb-rail{width:32px;padding:0}',
      '.qqsb-rail .qqsb-dot{position:absolute;right:4px;bottom:5px;box-sizing:content-box;border:1.5px solid var(--dsw-specific-sidebar-fill,#f7f7f8)}',
      '.qqsb-icon{display:block;flex:none}',
      '.qqsb-name{color:var(--dsw-alias-label-primary,#1b1b20)}',
      '.qqsb-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none;background:var(--dsw-alias-state-idle-primary,#9ca3af)}',
      '.qqsb-dot[data-state="running"]{background:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.qqsb-dot[data-state="error"]{background:var(--dsw-alias-state-error-primary,#c62828)}',
      '.qqsb-status{color:var(--dsw-alias-label-secondary,#5f5f66);font-size:12px}',
      '.qqsb-status[data-state="running"]{color:var(--dsw-alias-state-success-primary,#15803d)}',
      '.qqsb-status[data-state="error"]{color:var(--dsw-alias-state-error-primary,#c62828)}',
      '.qqsb-pick{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;max-width:260px;padding:0 4px 2px;color:var(--dsw-alias-label-secondary,#5f5f66);font-size:11px;line-height:1.4}',
      '.qqsb-pick-label{flex:none;white-space:nowrap}',
      '.qqsb-select{flex:1;min-width:0;height:24px;padding:0 4px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1b1b20);font:inherit;font-size:11px;line-height:1.2;cursor:pointer}',
      '.qqsb-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}',
      '.qqsb-select:disabled{cursor:default;opacity:.65}',
      '.qqsb-field{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;max-width:260px;padding:0 4px 2px;color:var(--dsw-alias-label-secondary,#5f5f66);font-size:11px;line-height:1.4}',
      '.qqsb-field-label{flex:none;white-space:nowrap}',
      '.qqsb-input{flex:1;min-width:0;box-sizing:border-box;height:24px;padding:0 6px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1b1b20);font:inherit;font-size:11px;line-height:1.2}',
      '.qqsb-input:focus-visible,.qqsb-mini:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}',
      '.qqsb-input:disabled,.qqsb-mini:disabled{cursor:default;opacity:.65}',
      '.qqsb-mini{flex:none;height:24px;padding:0 6px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5f5f66);font:inherit;font-size:10px;line-height:1;white-space:nowrap;cursor:pointer}',
      '.qqsb-mini:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1b1b20)}',
      '.qqsb-chat-row{max-width:260px}',
      '.qqsb-chat-row .qqsb-select{max-width:118px}',
      '.qqsb-gear{margin-left:-4px;opacity:.72;color:var(--dsw-alias-label-secondary,#5f5f66)}',
      '.qqsb-panel{box-sizing:border-box;width:292px;max-width:calc(100vw - 16px);padding:12px;border-radius:13px;background:var(--dsw-alias-bg-overlay,#fff);color:var(--dsw-alias-label-primary,#1b1b20);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));box-shadow:0 14px 36px rgba(0,0,0,.2),0 3px 10px rgba(0,0,0,.08);font:inherit;font-size:12px;line-height:1.4;-webkit-app-region:no-drag}',
      '.qqsb-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
      '.qqsb-panel-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1b1b20)}',
      '.qqsb-close{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5f5f66);cursor:pointer;font:inherit;font-size:16px;line-height:1}',
      '.qqsb-close:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1b1b20)}',
      '.qqsb-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}',
      '.qqsb-panel-status{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 4px 10px;margin-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}',
      '.qqsb-panel-status-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#5f5f66)}',
      '.qqsb-action{flex:none;height:28px;padding:0 11px;border:none;border-radius:8px;background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff;font:inherit;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer}',
      '.qqsb-action:hover:not(:disabled){opacity:.9}',
      '.qqsb-action:disabled{cursor:default;opacity:.55}',
      '.qqsb-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}',
      '.qqsb-panel .qqsb-pick,.qqsb-panel .qqsb-field{max-width:100%;padding:4px 0}',
      '.qqsb-panel .qqsb-pick-label,.qqsb-panel .qqsb-field-label{width:92px;overflow:hidden;text-overflow:ellipsis}',
      '.qqsb-panel .qqsb-select{max-width:none;height:26px;font-size:11px}',
      '.qqsb-panel .qqsb-chat-row .qqsb-select{max-width:none}',
      '.qqsb-panel .qqsb-input{height:26px}',
      '.qqsb-panel-error{margin:8px 0 0;padding:6px 8px;border-radius:7px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c62828) 12%,transparent);color:var(--dsw-alias-state-error-primary,#c62828);font-size:11px;word-break:break-word}',
      '.qqsb-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
    ].join('')

    function SentinelIcon() {
      return h('svg', { className: 'qqsb-icon', width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M6 5.5h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-5.2L8 21v-2.5H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Z', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' }),
        h('path', { d: 'M7 12h2.6l1.4-2.8 2 5.4 1.4-2.6H17', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function GearIcon() {
      return h('svg', { className: 'qqsb-icon qqsb-gear', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M4 7h8M16 7h4M4 12h3M11 12h9M4 17h10M18 17h2', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('circle', { cx: 14, cy: 7, r: 2, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('circle', { cx: 9, cy: 12, r: 2, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('circle', { cx: 16, cy: 17, r: 2, stroke: 'currentColor', strokeWidth: 1.7 }))
    }

    function createToggle(t) {
      return function SentinelToggle(props) {
        const wide = props.wide === true
        const [status, setStatus] = React.useState(null)
        const [sessions, setSessions] = React.useState([])
        const [busy, setBusy] = React.useState(null)
        const [switching, setSwitching] = React.useState(false)
        const [saving, setSaving] = React.useState(null)
        const [wakeDraft, setWakeDraft] = React.useState('')
        const [open, setOpen] = React.useState(false)
        const [anchor, setAnchor] = React.useState(null)
        const [actionError, setActionError] = React.useState(null)
        const [pollError, setPollError] = React.useState(null)
        const busyRef = React.useRef(null)
        const switchingRef = React.useRef(false)
        const savingRef = React.useRef(null)
        const aliveRef = React.useRef(true)
        const triggerRef = React.useRef(null)
        const panelRef = React.useRef(null)

        const fetchStatus = React.useCallback(async () => {
          if (typeof fetch !== 'function') return
          try {
            const response = await fetch(`${BASE}/status`, {
              method: 'GET',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
            })
            const payload = await response.json().catch(() => ({}))
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
            if (!aliveRef.current) return
            setStatus(payload)
            setPollError(null)
          } catch (error) {
            if (!aliveRef.current) return
            const message = error instanceof Error ? error.message : String(error)
            setPollError(message)
          }
        }, [])

        const fetchSessions = React.useCallback(async () => {
          if (typeof fetch !== 'function') return
          try {
            const response = await fetch(`${BASE}/sessions`, {
              method: 'GET',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
            })
            const payload = await response.json().catch(() => ({}))
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
            if (!aliveRef.current) return
            setSessions(Array.isArray(payload.sessions) ? payload.sessions : [])
          } catch {
            // Keep the current conversation as the fallback option. Status and
            // start/stop remain usable even if the catalog read is unavailable.
          }
        }, [])

        React.useEffect(() => {
          aliveRef.current = true
          let timer = null
          const tick = async () => {
            if (!aliveRef.current) return
            if (busyRef.current === null) await fetchStatus()
            if (!aliveRef.current) return
            timer = window.setTimeout(tick, busyRef.current === null ? 2000 : 500)
          }
          void tick()
          void fetchSessions()
          return () => {
            aliveRef.current = false
            if (timer !== null) window.clearTimeout(timer)
          }
        }, [fetchStatus, fetchSessions])

        const statusWakeWord = status !== null && typeof status.wakeWord === 'string' ? status.wakeWord : null
        React.useEffect(() => {
          if (savingRef.current === null && statusWakeWord !== null) setWakeDraft(statusWakeWord)
        }, [statusWakeWord])

        const placePanel = React.useCallback(() => {
          const el = triggerRef.current
          if (el === null || typeof window === 'undefined') return
          const rect = el.getBoundingClientRect()
          const panelWidth = 292
          const left = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - panelWidth - 8))
          setAnchor({ position: 'fixed', left, bottom: Math.max(8, Math.round(window.innerHeight - rect.top + 8)), zIndex: 2147482000 })
        }, [])

        React.useEffect(() => {
          if (!open) return undefined
          placePanel()
          const onPointerDown = event => {
            if (panelRef.current?.contains(event.target)) return
            if (triggerRef.current?.contains(event.target)) return
            setOpen(false)
          }
          const onKeyDown = event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setOpen(false)
              triggerRef.current?.focus?.()
            }
          }
          const onResize = () => placePanel()
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('resize', onResize)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('resize', onResize)
          }
        }, [open, placePanel])

        const running = status !== null && status.running === true
        const errorText = actionError || pollError
        const showError = busy === null && switching === false && saving === null && errorText !== null
        const loading = status === null && busy === null && errorText === null
        let state = running ? 'running' : 'stopped'
        if (loading) state = 'loading'
        if (busy !== null) state = busy === 'start' ? 'starting' : 'stopping'
        if (showError) state = 'error'

        const errorSummary = errorText === null ? '' : errorText.replace(/\s+/g, ' ').slice(0, 48)
        const statusText = loading
          ? t('status.loading')
          : busy === 'start'
            ? t('status.starting')
            : busy === 'stop'
              ? t('status.stopping')
              : switching
                ? t('conversation.switching')
                : saving !== null
                  ? t(saving === 'detect' ? 'settings.detecting' : 'settings.saving')
                  : showError
                  ? `${t('status.error')}：${errorSummary}`
                    : running ? t('status.running') : t('status.stopped')
        const actionText = running ? t('action.stop') : t('action.start')
        const pidText = running && status && status.pid ? ` · PID ${status.pid}` : ''
        const title = showError ? errorText : `${actionText}${pidText}`
        const accessibleStatus = `${t('title')}：${statusText}`
        const ariaLabel = `${accessibleStatus}，${actionText}`

        const onToggle = async () => {
          if (busyRef.current !== null || loading || switching || savingRef.current !== null) return
          const action = running ? 'stop' : 'start'
          busyRef.current = action
          setBusy(action)
          setActionError(null)
          try {
            const response = await fetch(`${BASE}/${action}`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: '{}',
            })
            const payload = await response.json().catch(() => ({}))
            if (payload.status && aliveRef.current) setStatus(payload.status)
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
          } catch (error) {
            if (aliveRef.current) setActionError(error instanceof Error ? error.message : String(error))
          } finally {
            busyRef.current = null
            if (aliveRef.current) {
              setBusy(null)
              await fetchStatus()
            }
          }
        }

        const connectedId = status && typeof status.sessionId === 'string' ? status.sessionId : ''
        const optionSessions = sessions.slice()
        if (connectedId !== '' && !optionSessions.some(item => item.id === connectedId)) {
          optionSessions.unshift({ id: connectedId, title: status.sessionTitle || null, running: running, placeholder: true })
        }
        const sessionLabel = (item) => {
          if (item.placeholder === true) return t('conversation.choose')
          const titleText = typeof item.title === 'string' && item.title.trim() !== ''
            ? item.title.trim()
            : t('conversation.untitled')
          return `${titleText} · ${item.id.slice(-4)}`
        }
        const connectedItem = optionSessions.find(item => item.id === connectedId)
        const conversationTitle = switching
          ? t('conversation.switching')
          : connectedItem ? sessionLabel(connectedItem) : t('conversation.label')

        const onChangeSession = async (event) => {
          const wanted = event.target.value
          if (wanted === '' || wanted === connectedId || switchingRef.current || busyRef.current !== null) return
          switchingRef.current = true
          setSwitching(true)
          setActionError(null)
          try {
            const response = await fetch(`${BASE}/session`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ sessionId: wanted }),
            })
            const payload = await response.json().catch(() => ({}))
            if (payload.status && aliveRef.current) setStatus(payload.status)
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
            if (aliveRef.current) await fetchSessions()
          } catch (error) {
            if (aliveRef.current) setActionError(error instanceof Error ? error.message : String(error))
          } finally {
            switchingRef.current = false
            if (aliveRef.current) {
              setSwitching(false)
              await fetchStatus()
            }
          }
        }

        const saveSettings = async (patch, kind) => {
          if (savingRef.current !== null || switchingRef.current || busyRef.current !== null) return
          savingRef.current = kind
          setSaving(kind)
          setActionError(null)
          try {
            const response = await fetch(`${BASE}/settings`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify(patch),
            })
            const payload = await response.json().catch(() => ({}))
            if (payload.status && aliveRef.current) setStatus(payload.status)
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
            if (payload.warning) throw new Error(payload.warning)
            if (aliveRef.current) await fetchStatus()
          } catch (error) {
            if (aliveRef.current) setActionError(error instanceof Error ? error.message : String(error))
            if (aliveRef.current) await fetchStatus()
          } finally {
            savingRef.current = null
            if (aliveRef.current) setSaving(null)
          }
        }

        const onSaveWake = () => {
          const wanted = wakeDraft.normalize('NFKC').replace(/\s+/g, '').trim()
          if (wanted === statusWakeWord) return
          void saveSettings({ wakeWord: wakeDraft }, 'wake')
        }

        const onDetectQqChat = async () => {
          if (savingRef.current !== null || switchingRef.current || busyRef.current !== null) return
          savingRef.current = 'detect'
          setSaving('detect')
          setActionError(null)
          try {
            const response = await fetch(`${BASE}/qq-chat/detect`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: '{}',
            })
            const payload = await response.json().catch(() => ({}))
            if (payload.status && aliveRef.current) setStatus(payload.status)
            if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
            if (aliveRef.current) await fetchStatus()
          } catch (error) {
            if (aliveRef.current) setActionError(error instanceof Error ? error.message : String(error))
            if (aliveRef.current) await fetchStatus()
          } finally {
            savingRef.current = null
            if (aliveRef.current) setSaving(null)
          }
        }

        const qqConversation = status && typeof status.qqConversation === 'string' ? status.qqConversation : ''
        const knownChats = status && Array.isArray(status.knownChats) ? status.knownChats.slice() : []
        if (qqConversation !== '' && !knownChats.includes(qqConversation)) knownChats.unshift(qqConversation)
        const settingsBusy = saving !== null || switching || busy !== null || loading
        const dotState = showError ? 'error' : running ? 'running' : 'idle'
        const panelNode = open && anchor !== null ? h('div', {
          ref: panelRef,
          className: 'qqsb-panel',
          role: 'dialog',
          'aria-label': t('settings.title'),
          'data-plugin': 'qq-sentinel-settings',
          style: anchor,
        },
        h('div', { className: 'qqsb-panel-head' },
          h('span', { className: 'qqsb-panel-title' }, t('settings.title')),
          h('button', {
            type: 'button',
            className: 'qqsb-close',
            'aria-label': t('settings.close'),
            title: t('settings.close'),
            onClick: () => setOpen(false),
          }, '\u00d7')),
        h('div', { className: 'qqsb-panel-status' },
          h('span', {
            className: 'qqsb-panel-status-text',
            title: showError ? errorText : `${statusText}${pidText}`,
          }, showError ? `${t('status.error')}：${errorSummary}` : `${statusText}${pidText}`),
          h('button', {
            type: 'button',
            className: 'qqsb-action',
            'data-plugin': 'qq-sentinel-toggle',
            disabled: busy !== null || loading || switching || saving !== null,
            onClick: onToggle,
          }, busy === 'start' ? t('status.starting') : busy === 'stop' ? t('status.stopping') : running ? t('action.stopShort') : t('action.startShort'))),
        h('label', { className: 'qqsb-pick' },
          h('span', { className: 'qqsb-pick-label' }, t('conversation.label')),
          h('select', {
            className: 'qqsb-select',
            'data-plugin': 'qq-sentinel-conversation',
            'aria-label': t('conversation.label'),
            'aria-busy': switching,
            title: conversationTitle,
            value: connectedId,
            disabled: settingsBusy || connectedId === '',
            onFocus: () => { void fetchSessions() },
            onChange: (event) => { void onChangeSession(event) },
          },
          connectedId === ''
            ? h('option', { value: '' }, t('status.loading'))
            : optionSessions.map(item => h('option', { key: item.id, value: item.id }, sessionLabel(item))))),
        h('label', { className: 'qqsb-field qqsb-chat-row' },
          h('span', { className: 'qqsb-field-label' }, t('settings.qqLabel')),
          h('select', {
            className: 'qqsb-select',
            'data-plugin': 'qq-sentinel-qq-chat',
            'aria-label': t('settings.qqLabel'),
            title: qqConversation,
            value: qqConversation,
            disabled: settingsBusy || qqConversation === '',
            onChange: (event) => {
              const wanted = event.target.value
              if (wanted !== '' && wanted !== qqConversation) void saveSettings({ qqConversation: wanted }, 'chat')
            },
          }, (qqConversation === '' ? [''] : knownChats).map(name => h('option', { key: name, value: name }, name === '' ? t('status.loading') : name))),
          h('button', {
            type: 'button',
            className: 'qqsb-mini',
            'data-plugin': 'qq-sentinel-detect-chat',
            title: t('settings.refresh'),
            'aria-label': t('settings.refresh'),
            disabled: settingsBusy,
            onClick: () => { void onDetectQqChat() },
          }, saving === 'detect' ? t('settings.detecting') : t('settings.refreshShort'))),
        h('label', { className: 'qqsb-field' },
          h('span', { className: 'qqsb-field-label' }, t('settings.wakeLabel')),
          h('input', {
            className: 'qqsb-input',
            'data-plugin': 'qq-sentinel-wake-word',
            type: 'text',
            value: wakeDraft,
            placeholder: t('settings.wakePlaceholder'),
            maxLength: 32,
            disabled: settingsBusy,
            'aria-label': t('settings.wakeLabel'),
            onChange: (event) => setWakeDraft(event.target.value),
            onBlur: onSaveWake,
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              }
            },
          })),
        showError ? h('p', { className: 'qqsb-panel-error', role: 'alert' }, errorText) : null) : null
        const panel = panelNode !== null && createPortal !== null && typeof document !== 'undefined'
          ? createPortal(panelNode, document.body)
          : panelNode
        return h(React.Fragment, null,
          h('style', { 'data-plugin-style': 'qq-sentinel-bridge' }, CSS),
          h('span', { className: 'qqsb-sr', role: 'status', 'aria-live': 'polite' }, accessibleStatus),
          h('div', { className: 'qqsb-wrap' },
            h('button', {
              ref: triggerRef,
              type: 'button',
              className: wide ? 'qqsb-btn' : 'qqsb-btn qqsb-rail',
              'data-plugin': 'qq-sentinel-bridge',
              'data-state': state,
              'data-running': running ? 'true' : 'false',
              'data-error': errorText ?? '',
              'aria-label': `${accessibleStatus}，${t('settings.open')}`,
              'aria-haspopup': 'dialog',
              'aria-expanded': open ? 'true' : 'false',
              'aria-busy': busy !== null || loading,
              title: showError ? errorText : `${t('settings.open')} · ${statusText}`,
              onClick: () => setOpen(value => !value),
            },
            h(SentinelIcon),
            wide ? h('span', { className: 'qqsb-name' }, t('title')) : null,
            wide ? h('span', { className: 'qqsb-dot', 'data-state': dotState, 'aria-hidden': 'true' }) : null,
            wide ? h('span', { className: 'qqsb-status', 'data-state': dotState }, statusText) : null,
            wide ? h(GearIcon) : null,
            !wide ? h('span', { className: 'qqsb-dot', 'data-state': dotState, 'aria-hidden': 'true' }) : null),
            panel))
      }
    }

    function apply(ctx) {
      const locale = ctx.get ? ctx.get('locale') : ctx.locale
      if (locale && typeof locale.register === 'function') {
        ctx.effect(() => locale.register(NS, { zh, en }), 'qq-sentinel-bridge: locale')
      }
      const translate = locale && typeof locale.bind === 'function'
        ? locale.bind(NS)
        : (key) => zh[key] ?? key
      const Toggle = createToggle(translate)
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'qq-sentinel-bridge',
        order: 20,
        label: () => translate('title'),
      }, Toggle))
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
