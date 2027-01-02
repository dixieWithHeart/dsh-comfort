/* global fetch, AbortController, setTimeout, clearTimeout, ResizeObserver */
// dsh-comfort 的 LLM 提示词助手 chunk（原 dsh-comfort-by-llm 的 client.assist.js）。
//
// 由 LLM 面板 chunk `require.async('./client.llm-assist.js')` 加载（宿主 CLIENT_CHUNK 校验
// `client.<name>.js`）。约定：
//   · 注册形式 `{ id, chunk, factory }`，id 与包名一致；
//   · 导出 `mount(ctx, deps)`，所有注册在 mount 内完成并返回 disposer；
//   · 不 require 任何相对路径或 Harness 客户端包，只用主模块传进来的 h / 文案。
//
// 两个入口：
//   · conversation.input.dock（输入框上方）：回合结束后推荐继续提示词（设置里可切“仅手动”）。
//     suggestMode=inline（默认）：不渲染建议卡片，把一条预测注册到 conversation.input.placeholder
//     链式槽位，在空输入框里以占位文字显示，按 Tab 或 → 用 inputActions.setDraft 填入；
//     suggestMode=cards：在输入框上方列出 3 条卡片，点一条填入。输入框非空 / 回合运行中 /
//     处理中时建议区只在视觉上隐藏并保留占位（避免布局塌陷跳动）；对话区离开底部时淡出、
//     回到底部淡入。
//   · conversation.input.right（发送按钮前）：“优化”按钮把草稿发给 Host 的 LLM 路由，
//     返回后替换草稿并保留原文供“撤销优化”（30 秒或下次编辑前）。
// 优化期间草稿被改动或会话切换时丢弃结果，不覆盖用户的新输入；含 @引用 chip 的草稿禁用优化
// （setDraft 会清掉行内引用）。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.llm-assist.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const API = '/api/dsh-comfort/llm'
    const LOG = '[dsh-comfort:llm-assist]'
    const NS = 'comfortLlm'
    const SUGGEST_LIMIT = 3
    const REQUEST_TIMEOUT_MS = 90000
    const UNDO_TTL_MS = 30000
    const MESSAGE_TTL_MS = 10000
    // 滚动淡出：隐藏只改不透明度 / 可见性，保留布局占位，避免滚动或输入时内容跳动。
    const SCROLL_FADE_MS = 160
    // 与宿主 ChatView 的 FOLLOW_THRESHOLD（24px，ui-chat use-chat-reading.ts）同口径：距底部不超过它算“在底部”。
    const SCROLL_FADE_THRESHOLD_PX = 24
    const REDUCED_MOTION = typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const motion = (value) => (REDUCED_MOTION ? 'none' : value)
    const EMPTY_INPUT = { draft: '', phase: 'plain', occurrences: [] }

    const C = {
      border: 'var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      text: 'var(--dsw-alias-text-primary, inherit)',
      dim: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
      accent: 'var(--dsw-alias-accent, #4f7cff)',
      surface: 'var(--dsw-alias-surface-raised, rgba(130,130,140,0.06))',
      danger: 'var(--dsw-alias-danger, #e5534b)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
    }

    const STYLES = {
      // 输入框上方槽位条目是整行宽的，需要自己与输入框卡片对齐：
      // 宽度取宿主输入框卡片同款（窗格宽减两侧 clearance，再受卡片最大宽约束），水平居中。
      dock: {
        boxSizing: 'border-box',
        display: 'grid',
        gap: '6px',
        width: 'min(calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px)), var(--dsh-composer-card-max-width, 912px))',
        margin: '0 auto',
      },
      root: { display: 'grid', gap: '6px', width: '100%' },
      row: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      label: { fontSize: '12px', color: C.dim, lineHeight: 1.5 },
      chips: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
      chip: {
        maxWidth: 'min(100%, 320px)', padding: '5px 12px', fontSize: '12px', lineHeight: 1.5, borderRadius: '999px',
        border: '1px solid ' + C.border, background: C.surface, color: C.text, cursor: 'pointer',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left', flex: '0 1 auto',
        transition: motion('border-color 120ms ease, background 120ms ease'),
      },
      chipDisabled: {
        maxWidth: 'min(100%, 320px)', padding: '5px 12px', fontSize: '12px', lineHeight: 1.5, borderRadius: '999px',
        border: '1px solid ' + C.border, background: 'transparent', color: C.dim, cursor: 'default',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left', flex: '0 1 auto', opacity: 0.6,
      },
      linkBtn: {
        padding: '2px 8px', fontSize: '12px', lineHeight: 1.5, borderRadius: '6px', border: '1px solid transparent',
        background: 'transparent', color: C.dim, cursor: 'pointer', flex: 'none', textDecoration: 'underline',
        textUnderlineOffset: '2px',
      },
      status: (bad) => ({
        fontSize: '12px', lineHeight: 1.55, color: bad ? C.danger : C.dim,
        borderLeft: '2px solid ' + (bad ? C.danger : C.border), paddingLeft: '8px',
      }),
      suggestSurface: (shown) => ({
        opacity: shown ? 1 : 0,
        visibility: shown ? 'visible' : 'hidden',
        pointerEvents: shown ? 'auto' : 'none',
        transition: REDUCED_MOTION
          ? 'none'
          : shown
            ? `opacity ${SCROLL_FADE_MS}ms ease, visibility 0s linear 0s`
            : `opacity ${SCROLL_FADE_MS}ms ease, visibility 0s linear ${SCROLL_FADE_MS}ms`,
      }),
      optimize: (disabled, busy) => ({
        height: '30px', padding: '0 11px', fontSize: '12px', lineHeight: 1, borderRadius: C.radiusSm,
        border: '1px solid ' + C.border, background: 'transparent',
        color: disabled ? C.dim : C.text, opacity: busy ? 0.7 : 1,
        cursor: disabled ? 'default' : 'pointer', flex: 'none', display: 'inline-flex', alignItems: 'center',
        transition: motion('border-color 120ms ease, color 120ms ease'),
      }),
    }

    // ── 每会话的优化状态 / 撤销（跨 dock 与右边按钮两个槽位共享）──────────────
    const assistBySession = new Map()
    const assistListeners = new Set()
    const assistTimers = new Map()
    const EMPTY_ASSIST = { text: null, bad: false, undo: null }

    function assistSnapshot (sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return EMPTY_ASSIST
      return assistBySession.get(sessionId) || EMPTY_ASSIST
    }

    function notifyAssist () {
      for (const listener of [...assistListeners]) {
        try { listener() } catch { /* 单个监听失败不影响其他 */ }
      }
    }

    function clearAssistTimer (key) {
      const timer = assistTimers.get(key)
      if (timer !== undefined) {
        clearTimeout(timer)
        assistTimers.delete(key)
      }
    }

    function scheduleAssistClear (key, ms, fn) {
      clearAssistTimer(key)
      const timer = setTimeout(() => {
        assistTimers.delete(key)
        try { fn() } catch { /* 忽略 */ }
      }, ms)
      assistTimers.set(key, timer)
    }

    function setAssist (sessionId, patch) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      const current = assistSnapshot(sessionId)
      const merged = {
        text: patch.text !== undefined ? patch.text : current.text,
        bad: patch.bad !== undefined ? patch.bad : current.bad,
        undo: patch.undo !== undefined ? patch.undo : current.undo,
      }
      if (merged.text === null && merged.undo === null) assistBySession.delete(sessionId)
      else assistBySession.set(sessionId, merged)
      notifyAssist()
    }

    function clearAssistUndo (sessionId) {
      clearAssistTimer(`${sessionId}:undo`)
      setAssist(sessionId, { undo: null })
    }

    /** 一次性提示（成功 / 失败），保留 10 秒；同时清掉旧撤销。 */
    function setAssistMessage (sessionId, text, bad) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      clearAssistTimer(`${sessionId}:msg`)
      clearAssistTimer(`${sessionId}:undo`)
      setAssist(sessionId, { text, bad: Boolean(bad), undo: null })
      scheduleAssistClear(`${sessionId}:msg`, MESSAGE_TTL_MS, () => {
        setAssist(sessionId, { text: null, bad: false })
      })
    }

    /** 保留原稿供撤销，30 秒后自动失效（或下一次编辑/发送前）。 */
    function setAssistUndo (sessionId, original, optimized) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      clearAssistTimer(`${sessionId}:msg`)
      clearAssistTimer(`${sessionId}:undo`)
      setAssist(sessionId, { text: null, bad: false, undo: { original, optimized, at: Date.now() } })
      scheduleAssistClear(`${sessionId}:undo`, UNDO_TTL_MS, () => {
        const current = assistSnapshot(sessionId)
        if (current.undo && current.undo.optimized === optimized) clearAssistUndo(sessionId)
      })
    }

    function resetAssistStore () {
      for (const timer of assistTimers.values()) clearTimeout(timer)
      assistTimers.clear()
      assistBySession.clear()
      assistListeners.clear()
    }

    function useAssistSnapshot (sessionId) {
      const [, bump] = useState(0)
      useEffect(() => {
        const listener = () => bump((value) => value + 1)
        assistListeners.add(listener)
        return () => { assistListeners.delete(listener) }
      }, [])
      return assistSnapshot(sessionId)
    }

    // ── 小型纯工具 ──────────────────────────────────────────────────────────
    function newAbort () {
      try {
        return typeof AbortController === 'function' ? new AbortController() : null
      } catch {
        return null
      }
    }

    async function postJson (path, body, signal) {
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }
      if (signal) init.signal = signal
      const response = await fetch(API + path, init)
      let payload = null
      try { payload = await response.json() } catch { /* 非 JSON 响应按失败处理 */ }
      return { ok: response.ok, status: response.status, payload }
    }

    function apiError (payload, status) {
      const reason = payload && typeof payload.reason === 'string' && payload.reason !== ''
        ? payload.reason
        : `http-${status}`
      const text = payload && typeof payload.error === 'string' && payload.error !== '' ? payload.error : reason
      const error = new Error(text)
      error.reason = reason
      return error
    }

    /**
     * 把服务端原始错误详情带进失败提示。仅针对 llm-failed：此前界面只显示
     * “llm-failed”，提供方返回的 503 / 超时 / 配额原因全被吞掉，无法排查。
     */
    function failureReason (err, fallback) {
      const reason = err && typeof err.reason === 'string' && err.reason !== '' ? err.reason : fallback
      if (reason !== 'llm-failed') return reason
      const detail = err && typeof err.message === 'string' ? err.message.replace(/\s+/g, ' ').trim() : ''
      if (detail === '' || detail === reason) return reason
      return detail.length > 240 ? detail.slice(0, 240) + '…' : detail
    }

    function lastClosedTurnOf (chat) {
      const timeline = chat && chat.timeline
      const order = timeline && timeline.turnOrder
      if (!Array.isArray(order) || order.length === 0) return 0
      for (let index = order.length - 1; index >= 0; index -= 1) {
        const location = timeline.turns && typeof timeline.turns.get === 'function'
          ? timeline.turns.get(order[index])
          : null
        if (location && location.status === 'closed') return order[index]
      }
      return 0
    }

    function suggestionErrorText (t, reason) {
      if (reason === 'configured-model-unavailable') return t('assist.modelUnavailable')
      if (reason === 'disabled') return t('assist.suggest.disabled')
      if (reason === 'session-not-live') return t('assist.suggest.notLive')
      if (reason === 'llm-unavailable' || reason === 'model-unavailable') return t('assist.optimize.unavailable')
      if (reason === 'timeout') return t('assist.optimize.timeout')
      if (reason === 'empty-output') return t('assist.suggest.empty')
      if (reason === 'fill-failed') return t('assist.suggest.fillFailed')
      return t('assist.suggest.failed', { reason: reason || t('assist.optimize.unknown') })
    }

    function optimizeErrorText (t, reason) {
      switch (reason) {
        case 'configured-model-unavailable': return t('assist.modelUnavailable')
        case 'disabled': return t('assist.optimize.disabled')
        case 'empty-text': return t('assist.optimize.empty')
        case 'text-too-long': return t('assist.optimize.tooLong')
        case 'llm-unavailable':
        case 'model-unavailable': return t('assist.optimize.unavailable')
        case 'timeout': return t('assist.optimize.timeout')
        case 'empty-output': return t('assist.suggest.empty')
        default: return t('assist.optimize.failed', { reason: reason || t('assist.optimize.unknown') })
      }
    }

    /**
     * @param {object} ctx - 宿主客户端上下文
     * @param {{ t: Function, featureOn: Function, setting: Function }} deps - 主模块传入的读取器
     * @returns {() => void} disposer
     */
    function mount (ctx, deps) {
      const t = deps && typeof deps.t === 'function' ? deps.t : (key) => key
      const featureOn = deps && typeof deps.featureOn === 'function' ? deps.featureOn : () => true
      const setting = deps && typeof deps.setting === 'function' ? deps.setting : (key, fallback) => fallback

      if (!ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
        return () => {}
      }

      // ── 输入框内预测（inline 模式）：链式占位槽位动态注册 + Tab / → 填入 ────
      // 宿主只在输入框为空时渲染占位（conversation.input.placeholder 链式槽位）。有预测时
      // 注册一条 selector 只命中当前会话的链式条目；预测变化 / 离开空输入态就注销，宿主
      // 自动回退默认占位文案。链式 selector 必须是 owner props 的纯函数，所以把预测文本
      // 收进注册闭包，不读模块状态；动态注册 / 注销会让槽位版本变化并触发重新渲染。
      let inlineRegistration = null
      let inlineRegisteredKey = ''

      function clearInlineGhost () {
        const dispose = inlineRegistration
        inlineRegistration = null
        inlineRegisteredKey = ''
        if (typeof dispose === 'function') {
          try { dispose() } catch { /* 槽位已释放 */ }
        }
      }

      function showInlineGhost (sessionId, text) {
        const key = `${sessionId}\u0000${text}`
        if (inlineRegistration && inlineRegisteredKey === key) return
        clearInlineGhost()
        try {
          inlineRegistration = ctx.slots.inject('conversation.input.placeholder', () => ctx.slots.register({
            name: 'conversation.input.placeholder',
            select: (owner) => (owner && owner.sessionId === sessionId ? { text } : null),
          }, InlineGhost))
          inlineRegisteredKey = key
        } catch (err) {
          console.warn(LOG, '注册输入框内预测失败：', err)
        }
      }

      function InlineGhost (props) {
        const matched = props && props.matched
        const text = matched && typeof matched.text === 'string' ? matched.text : ''
        const actions = props && props.inputActions
        const canFill = Boolean(actions && typeof actions.setDraft === 'function')
        useEffect(() => {
          if (text === '' || !canFill) return undefined
          if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
          const onKeyDown = (event) => {
            if (!event || event.defaultPrevented) return
            if (event.isComposing || event.keyCode === 229) return
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
            if (event.key !== 'Tab' && event.key !== 'ArrowRight') return
            const target = event.target
            if (!target || typeof target.closest !== 'function' || !target.closest('[data-composer-input]')) return
            event.preventDefault()
            if (typeof event.stopPropagation === 'function') event.stopPropagation()
            try {
              actions.setDraft(text)
            } catch (err) {
              console.warn(LOG, '填入输入框内预测失败：', err)
            }
          }
          document.addEventListener('keydown', onKeyDown, true)
          return () => { document.removeEventListener('keydown', onKeyDown, true) }
        }, [text, canFill, actions])
        if (text === '') return null
        return h('span', { 'data-comfort-inline-ghost': '' },
          h('span', { 'data-comfort-inline-ghost-text': '' }, text),
          h('span', {
            'data-comfort-inline-ghost-hint': '',
            style: { marginLeft: '10px', fontSize: '12px', opacity: 0.65 },
          }, t('assist.suggest.inlineHint')),
        )
      }

      // ── 输入框上方：推荐继续提示词 + 优化状态 / 撤销 ───────────────────────
      function SuggestCore (props) {
        const session = props.session || null
        const input = props.input || EMPTY_INPUT
        const sessionId = session && typeof session.sessionId === 'string' && session.sessionId !== ''
          ? session.sessionId
          : (typeof props.sessionId === 'string' ? props.sessionId : '')
        const closedTurn = Number.isInteger(props.closedTurn) && props.closedTurn > 0 ? props.closedTurn : 0
        const actions = props.inputActions
        const canFill = Boolean(actions && typeof actions.setDraft === 'function')
        const [suggestions, setSuggestions] = useState([])
        const [loading, setLoading] = useState(false)
        const [error, setError] = useState(null)
        const aliveRef = useRef(true)
        const sessionRef = useRef(sessionId)
        const requestSeq = useRef(0)
        const controllerRef = useRef(null)
        const fetchedRef = useRef('')
        const [dockEl, setDockEl] = useState(null)
        const [nearBottom, setNearBottom] = useState(true)
        sessionRef.current = sessionId

        useEffect(() => {
          aliveRef.current = true
          return () => {
            aliveRef.current = false
            const controller = controllerRef.current
            controllerRef.current = null
            if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          }
        }, [])

        useEffect(() => {
          // 会话切换：清掉上一条对话的建议与在途请求
          fetchedRef.current = ''
          requestSeq.current += 1
          const controller = controllerRef.current
          controllerRef.current = null
          if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          setSuggestions([])
          setError(null)
          setLoading(false)
        }, [sessionId])

        // 对话区滚动淡出：向上滚离底部时隐藏建议区（保留占位），滚回底部再淡入。
        // 宿主滚动容器：@deepseek-ai/dsh-client-ui-conversation 的 ConversationContent 在
        // scrollBody 上标 data-conversation-scroll（0.3.0-rc.4 核对）。拿不到容器时保持可见。
        useEffect(() => {
          if (!dockEl || typeof dockEl.closest !== 'function') return
          const scroller = dockEl.closest('[data-conversation-scroll]')
          if (!scroller || typeof scroller.addEventListener !== 'function') {
            setNearBottom(true)
            return
          }
          const measure = () => {
            const floor = Math.max(0, (Number(scroller.scrollHeight) || 0) - (Number(scroller.clientHeight) || 0))
            const top = Number(scroller.scrollTop) || 0
            setNearBottom(Math.abs(floor - top) <= SCROLL_FADE_THRESHOLD_PX)
          }
          measure()
          scroller.addEventListener('scroll', measure, { passive: true })
          let observer = null
          if (typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(measure)
            observer.observe(scroller)
          }
          return () => {
            scroller.removeEventListener('scroll', measure)
            if (observer) observer.disconnect()
          }
        }, [dockEl, sessionId])

        function runSuggest (force) {
          if (sessionId === '' || !featureOn('suggest')) return
          const id = sessionId
          if (controllerRef.current) {
            try { controllerRef.current.abort() } catch { /* 已中止 */ }
          }
          const controller = newAbort()
          controllerRef.current = controller
          const seq = requestSeq.current + 1
          requestSeq.current = seq
          setLoading(true)
          setError(null)
          let timedOut = false
          const timer = setTimeout(() => {
            timedOut = true
            if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          }, REQUEST_TIMEOUT_MS)
          postJson('/suggest', { sessionId: id, force: Boolean(force) }, controller ? controller.signal : null)
            .then(({ ok, status, payload }) => {
              if (!ok || !payload || payload.ok === false) throw apiError(payload, status)
              return payload
            })
            .then((payload) => {
              if (!aliveRef.current || seq !== requestSeq.current || sessionRef.current !== id) return
              const limit = setting('suggestMode', 'inline') === 'cards' ? SUGGEST_LIMIT : 1
              const list = Array.isArray(payload.suggestions)
                ? payload.suggestions
                  .filter((item) => typeof item === 'string' && item.trim() !== '')
                  .map((item) => item.trim())
                  .slice(0, limit)
                : []
              setSuggestions(list)
              setLoading(false)
            })
            .catch((err) => {
              if (!aliveRef.current || seq !== requestSeq.current || sessionRef.current !== id) return
              if (err && err.name === 'AbortError' && !timedOut) { setLoading(false); return }
              setLoading(false)
              setError(timedOut ? 'timeout' : failureReason(err, 'unknown'))
            })
            .finally(() => {
              clearTimeout(timer)
              if (controllerRef.current === controller) controllerRef.current = null
            })
        }

        function choose (text) {
          if (!canFill) return
          try {
            actions.setDraft(text)
          } catch (err) {
            console.warn(LOG, '填入建议失败：', err)
            setError('fill-failed')
          }
        }

        function handleUndo (undo) {
          if (!undo || typeof undo.original !== 'string') return
          const currentDraft = typeof input.draft === 'string' ? input.draft : ''
          if (!canFill) {
            setAssistMessage(sessionId, t('assist.optimize.fillFailed'), true)
            return
          }
          if (currentDraft !== undo.optimized) {
            clearAssistUndo(sessionId)
            setAssistMessage(sessionId, t('assist.optimize.undoChanged'), true)
            return
          }
          try {
            actions.setDraft(undo.original)
            clearAssistUndo(sessionId)
            setAssistMessage(sessionId, t('assist.optimize.undoDone'), false)
          } catch (err) {
            console.warn(LOG, '撤销优化失败：', err)
            setAssistMessage(sessionId, t('assist.optimize.fillFailed'), true)
          }
        }

        const enabled = featureOn('suggest')
        const canDock = enabled && sessionId !== ''
        const draftEmpty = typeof input.draft === 'string' ? input.draft === '' : true
        const running = Boolean(session && session.running)
        const phase = typeof input.phase === 'string' ? input.phase : 'plain'
        const auto = setting('suggestAuto', true) !== false
        const suggestInline = setting('suggestMode', 'inline') !== 'cards'
        const maxCharsRaw = Number(setting('suggestMaxChars', 32))
        const suggestMaxChars = Number.isInteger(maxCharsRaw) ? Math.min(64, Math.max(8, maxCharsRaw)) : 32
        const chipMaxWidth = `min(100%, ${Math.max(220, suggestMaxChars * 13 + 28)}px)`
        const baseVisible = canDock && draftEmpty && !running && phase === 'plain'
        const autoKey = `${sessionId}:${closedTurn}`
        // 渲染用（与 baseVisible 解耦）：隐藏期间也保持同一份建议区内容，避免输入 / 运行时高度变化。
        const autoPending = auto && closedTurn > 0 && fetchedRef.current !== autoKey

        useEffect(() => {
          if (!baseVisible || !auto || closedTurn <= 0) return
          const key = `${sessionId}:${closedTurn}`
          if (fetchedRef.current === key) return
          fetchedRef.current = key
          setSuggestions([])
          setError(null)
          runSuggest(false)
        }, [baseVisible, auto, closedTurn, sessionId])

        // inline 模式：把第一条预测发布给输入框占位槽位（仅输入框为空、非运行、非处理中时）。
        // 其余情况注销注册，宿主占位回退默认文案。
        useEffect(() => {
          if (!suggestInline) {
            clearInlineGhost()
            return
          }
          if (canDock && baseVisible && !loading && suggestions.length > 0) {
            showInlineGhost(sessionId, suggestions[0])
          } else {
            clearInlineGhost()
          }
        }, [suggestInline, canDock, baseVisible, loading, suggestions, sessionId])

        // 卸载时注销（宿主占位回退默认文案）
        useEffect(() => () => { clearInlineGhost() }, [])

        const assist = useAssistSnapshot(sessionId)
        let statusNode = null
        if (assist.undo) {
          const undo = assist.undo
          statusNode = h('div', { style: STYLES.row, 'data-comfort-undo': '' },
            h('span', { style: STYLES.label }, t('assist.optimize.done')),
            h('button', {
              type: 'button',
              style: STYLES.linkBtn,
              'data-comfort-undo-button': '',
              onClick: () => handleUndo(undo),
            }, t('assist.optimize.undo')),
          )
        } else if (assist.text) {
          statusNode = h('div', { style: STYLES.row, 'data-comfort-assist-status': '' },
            h('span', { style: STYLES.status(assist.bad), role: assist.bad ? 'alert' : 'status' }, assist.text),
          )
        }

        let suggestionNode = null
        if (canDock) {
          if (loading || autoPending) {
            suggestionNode = h('div', { style: STYLES.row, 'data-comfort-suggest-loading': '' },
              h('span', { style: STYLES.label }, t('assist.suggest.loading')),
            )
          } else if (error) {
            suggestionNode = h('div', { style: STYLES.row, 'data-comfort-suggest-error': '' },
              h('span', { style: STYLES.status(true) }, suggestionErrorText(t, error)),
              h('button', {
                type: 'button',
                style: STYLES.linkBtn,
                'data-comfort-suggest-retry': '',
                onClick: () => runSuggest(true),
              }, t('assist.suggest.retry')),
            )
          } else if (suggestions.length > 0) {
            // inline 模式不渲染卡片：预测已交给输入框占位（见上面同步 effect）；只有卡片模式显示可选 chips。
            if (!suggestInline) {
              suggestionNode = h('div', { style: STYLES.root, 'data-comfort-suggest-strip': '' },
                h('div', { style: STYLES.row },
                  h('span', { style: STYLES.label }, t('assist.suggest.label')),
                  h('button', {
                    type: 'button',
                    style: STYLES.linkBtn,
                    'data-comfort-suggest-refresh': '',
                    onClick: () => runSuggest(true),
                  }, t('assist.suggest.refresh')),
                ),
                h('div', { style: STYLES.chips, 'data-comfort-suggest-list': '' },
                  suggestions.map((text, index) => h('button', {
                    key: `${index}:${text}`,
                    type: 'button',
                    style: canFill
                      ? { ...STYLES.chip, maxWidth: chipMaxWidth }
                      : { ...STYLES.chipDisabled, maxWidth: chipMaxWidth },
                    title: text,
                    disabled: !canFill,
                    'data-comfort-suggest-chip': '',
                    onClick: () => choose(text),
                  }, text)),
                ),
              )
            }
          } else if (closedTurn > 0) {
            suggestionNode = h('div', { style: STYLES.row },
              h('button', {
                type: 'button',
                style: STYLES.linkBtn,
                'data-comfort-suggest-manual': '',
                onClick: () => runSuggest(false),
              }, t('assist.suggest.manual')),
            )
          }
        }

        const suggestionShown = baseVisible && nearBottom
        const suggestionSurface = suggestionNode === null
          ? null
          : h('div', {
              'data-comfort-suggest-surface': '',
              'aria-hidden': suggestionShown ? undefined : 'true',
              style: STYLES.suggestSurface(suggestionShown),
            }, suggestionNode)

        if (statusNode === null && suggestionSurface === null) return null
        return h('div', {
          ref: setDockEl,
          style: STYLES.dock,
          'data-comfort-assist-dock': '',
        }, statusNode, suggestionSurface)
      }

      function SuggestWithChat (props) {
        const turn = props.useChat((chat) => lastClosedTurnOf(chat))
        return h(SuggestCore, { ...props, closedTurn: Number.isInteger(turn) ? turn : 0 })
      }

      function SuggestSlot (props) {
        if (typeof props.useChat === 'function') return h(SuggestWithChat, props)
        return h(SuggestCore, { ...props, closedTurn: Number.isInteger(props.closedTurn) ? props.closedTurn : 0 })
      }

      // ── 发送按钮前：优化输入提示词 ───────────────────────────────────────
      function OptimizeCore (props) {
        const input = props.input || EMPTY_INPUT
        const sessionId = typeof props.resolvedSessionId === 'string' ? props.resolvedSessionId : ''
        const actions = props.inputActions
        const enabled = featureOn('optimize')
        const draft = typeof input.draft === 'string' ? input.draft : ''
        const occurrences = Array.isArray(input.occurrences) ? input.occurrences.length : 0
        const phase = typeof input.phase === 'string' ? input.phase : 'plain'
        const canReplace = Boolean(actions && typeof actions.setDraft === 'function')
        const [busy, setBusy] = useState(false)
        const aliveRef = useRef(true)
        const busyRef = useRef(false)
        const draftRef = useRef(draft)
        const sessionRef = useRef(sessionId)
        const actionsRef = useRef(actions)
        const seqRef = useRef(0)
        const controllerRef = useRef(null)
        draftRef.current = draft
        sessionRef.current = sessionId
        actionsRef.current = actions

        useEffect(() => {
          aliveRef.current = true
          return () => {
            aliveRef.current = false
            const controller = controllerRef.current
            controllerRef.current = null
            if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          }
        }, [])

        useEffect(() => {
          // 会话切换或组件收到新会话：取消上一会话的在途请求
          seqRef.current += 1
          const controller = controllerRef.current
          controllerRef.current = null
          if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          busyRef.current = false
          setBusy(false)
        }, [sessionId])

        if (!enabled) return null

        const trimEmpty = draft.trim() === ''
        const hasRefs = occurrences > 0
        let disabledReason = null
        if (trimEmpty) disabledReason = 'assist.optimize.empty'
        else if (hasRefs) disabledReason = 'assist.optimize.hasRefs'
        else if (phase !== 'plain') disabledReason = 'assist.optimize.notReady'
        else if (!canReplace) disabledReason = 'assist.optimize.noInput'
        else if (sessionId === '') disabledReason = 'assist.optimize.noSession'
        const disabled = busy || disabledReason !== null

        function start () {
          if (disabled || busyRef.current) return
          const id = sessionId
          const snapshot = draft
          busyRef.current = true
          setBusy(true)
          const seq = seqRef.current + 1
          seqRef.current = seq
          if (controllerRef.current) {
            try { controllerRef.current.abort() } catch { /* 已中止 */ }
          }
          const controller = newAbort()
          controllerRef.current = controller
          let timedOut = false
          const timer = setTimeout(() => {
            timedOut = true
            if (controller) { try { controller.abort() } catch { /* 已中止 */ } }
          }, REQUEST_TIMEOUT_MS)
          postJson('/optimize', { sessionId: id, text: snapshot }, controller ? controller.signal : null)
            .then(({ ok, status, payload }) => {
              if (!ok || !payload || payload.ok === false) throw apiError(payload, status)
              return payload
            })
            .then((payload) => {
              if (!aliveRef.current || seq !== seqRef.current) return
              if (sessionRef.current !== id) return
              const nextText = typeof payload.text === 'string' ? payload.text.trim() : ''
              if (nextText === '') {
                setAssistMessage(id, optimizeErrorText(t, 'empty-output'), true)
                return
              }
              if (draftRef.current !== snapshot) {
                setAssistMessage(id, t('assist.optimize.changed'), true)
                return
              }
              const currentActions = actionsRef.current
              if (!currentActions || typeof currentActions.setDraft !== 'function') {
                setAssistMessage(id, t('assist.optimize.noInput'), true)
                return
              }
              try {
                currentActions.setDraft(nextText)
                setAssistUndo(id, snapshot, nextText)
              } catch (err) {
                console.warn(LOG, '替换优化草稿失败：', err)
                setAssistMessage(id, t('assist.optimize.fillFailed'), true)
              }
            })
            .catch((err) => {
              if (!aliveRef.current || seq !== seqRef.current) return
              if (err && err.name === 'AbortError' && !timedOut) return
              if (sessionRef.current !== id) return
              const reason = timedOut ? 'timeout' : failureReason(err, 'unknown')
              setAssistMessage(id, optimizeErrorText(t, reason), true)
            })
            .finally(() => {
              clearTimeout(timer)
              if (seq === seqRef.current) {
                busyRef.current = false
                if (aliveRef.current) setBusy(false)
              }
            })
        }

        const title = busy
          ? t('assist.optimize.busy')
          : disabledReason !== null ? t(disabledReason) : t('assist.optimize.button')
        return h('button', {
          type: 'button',
          style: STYLES.optimize(disabled, busy),
          disabled,
          title,
          'aria-label': t('assist.optimize.button'),
          'data-comfort-optimize': '',
          onClick: start,
        }, busy ? t('assist.optimize.busy') : t('assist.optimize.button'))
      }

      function OptimizeWithSession (props) {
        const id = props.useSession((snapshot) => (
          snapshot && typeof snapshot.sessionId === 'string' ? snapshot.sessionId : ''
        ))
        return h(OptimizeCore, { ...props, resolvedSessionId: typeof id === 'string' ? id : '' })
      }

      function OptimizeSessionBridge (props) {
        const direct = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : ''
        if (direct !== '') return h(OptimizeCore, { ...props, resolvedSessionId: direct })
        if (typeof props.useSession === 'function') return h(OptimizeWithSession, props)
        return h(OptimizeCore, { ...props, resolvedSessionId: '' })
      }

      function OptimizeWithInput (props) {
        const input = props.useInput((state) => state)
        return h(OptimizeSessionBridge, { ...props, input })
      }

      function OptimizeSlot (props) {
        if (typeof props.useInput === 'function') return h(OptimizeWithInput, props)
        return h(OptimizeCore, {
          ...props,
          input: props.input || EMPTY_INPUT,
          resolvedSessionId: typeof props.sessionId === 'string' ? props.sessionId : '',
        })
      }

      function register (name, id, order, labelKey, Component) {
        try {
          return ctx.slots.inject(name, () => ctx.slots.register({
            name,
            id,
            order,
            locale: NS,
            label: () => t(labelKey),
          }, Component))
        } catch (error) {
          console.warn(LOG, '注册槽位失败：', name, error)
          return () => {}
        }
      }

      const disposeDock = register('conversation.input.dock', 'dsh-comfort-llm-suggest', 20, 'assist.suggest.label', SuggestSlot)
      const disposeRight = register('conversation.input.right', 'dsh-comfort-llm-optimize', 10, 'assist.optimize.button', OptimizeSlot)

      return () => {
        try { disposeDock() } catch { /* 已卸载 */ }
        try { disposeRight() } catch { /* 已卸载 */ }
        clearInlineGhost()
        resetAssistStore()
      }
    }

    return { mount }
  },
})
