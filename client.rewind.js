/* global MutationObserver, Event, ClipboardEvent, DataTransfer, File, crypto, getComputedStyle, Node, atob */
// dsh-comfort 的包内动态 chunk：会话撤回入口。
//
// 由主模块 `require.async('./client.rewind.js')` 加载。结构：
//   · 在 `conversation.chat.turnTail` 挂一个渲染 null 的桥，拿 sessionId
//     （该槽是 session 作用域且 props 带 sessionId；header.utilities 不带）；
//   · 0.3.0 起在 `conversation.chat.user-actions` 槽提供官方动作位 ↶（按 messageId，
//     候选里能查到才显示）；旧宿主没有该槽时仍走 DOM 注入；
//   · MutationObserver 给每个用户消息行插入 ↶（幂等，带 data-comfort-rewind-btn）；
//   · 点击调 `POST /rewind`，成功后回填输入框、隐藏被撤回的回合。
//
// 锚点来自宿主：用户行 `[data-chat-flow-kind="user"]`、回合行 `[data-chat-turn]`、
// 时间戳 `[data-clock]`、输入框 `[data-composer-input]`。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.rewind.js',
  factory: (require) => {
    const React = require('react')
    const { useEffect, useRef, useState } = React

    const LOG = '[dsh-comfort:rewind]'
    const API = '/api/dsh-comfort'
    const BTN_ATTR = 'data-comfort-rewind-btn'
    /** DOM 注入路径创建的按钮专属标记：槽位按钮是 React 节点，不能被 removeButtons 直接摘除。 */
    const DOM_BTN_ATTR = 'data-comfort-rewind-dom'
    const HIDDEN_ATTR = 'data-comfort-rewind-hidden'
    const STYLE_ID = 'dsh-comfort-rewind-style'
    const PERSISTENT_CLASS = 'dsh-comfort-rewind-persistent'
    const USER_ROW = '[data-chat-flow-kind="user"]'
    const TURN_ROW = '[data-chat-turn]'
    const TOOL_CALL_ROW = '[data-chat-flow-kind="tool-call"]'
    /** 问答卡片的唯一稳定标记：工具卡片上的 data-tool。 */
    const QUESTION_TOOL = '[data-tool="ask_user_question"]'
    const COMPOSER = '[data-composer-input]'
    const CLOCK = '[data-clock]'
    const TOAST_ID = 'dsh-comfort-rewind-toast'
    const NS = 'comfort'

    /** 回转箭头：与官方动作图标同风格的线框 SVG。 */
    const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
      + ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v.5"/></svg>'

    let translate = (key) => key
    let featureOn = () => true
    /** 配置读取器（主模块注入）；未注入时一律按默认值走。 */
    let readSetting = (key, fallback) => fallback

    /** 二次确认是否启用：关掉后点一下直接撤回。 */
    function confirmEnabled () {
      return readSetting('rewindConfirm', true) !== false
    }

    let sessionId = null
    let turnToSeq = new Map()
    let seqToTurn = new Map()
    /**
     * 0.3.0+ 宿主声明了 conversation.chat.user-actions 槽：标准用户消息行的 ↶ 由槽位独占；
     * 旧宿主没有该槽时保持 false，继续走 DOM 注入。
     */
    let slotDeclared = false
    /** 0.3.0 的 user-actions 槽按 messageId 定位；旧宿主没有该字段，映射保持为空。 */
    let messageIdToSeq = new Map()
    /**
     * 候选刷新后的订阅者：user-actions 槽的按钮只在候选里能查到该消息时显示
     *（宿主对每条持久用户消息都挂槽，而候选只含可撤回的消息）。
     */
    const candidateListeners = new Set()
    function notifyCandidatesChanged () {
      for (const listener of candidateListeners) {
        try { listener() } catch { /* 单个订阅者失败不影响其他 */ }
      }
    }
    /** 回答提问的消息：callId → seq，按钮挂在提问卡片的回答气泡上。 */
    let callToSeq = new Map()
    /** 属于回答提问的 seq；这些消息自己的用户行是空占位，不往那里注入。 */
    let replySeqs = new Set()
    /** 最近一次从宿主读到的已撤回回合；新挂载的 DOM 行也要按它隐藏。 */
    let hiddenTurnSet = new Set()
    let candidatesRequest = 0
    let observer = null
    let scheduled = false
    /** 待处理的增量根节点；null 表示下一次要全量扫描。 */
    let pendingRoots = null
    let disposed = false
    let warnedNoSession = false
    let sessionWarningScheduled = false
    let warnedBridgeProps = false
    let diagnosedInvisible = false
    let diagnosedQuestionCards = false
    /**
     * 候选补拉：新回合的消息出现时，`turnToSeq` 里还没有它的 seq，按钮就注入不了。
     * 只在 turn 比已知最新更大时触发，1.5 秒节流，同一 turn 最多重试 2 次。
     */
    let candidateRefreshTimer = null
    let lastCandidateRefreshAt = 0
    const candidateRefreshTries = new Map()
    /**
     * 用户行暂时拿不到回合号时的兜底重扫：`data-chat-turn` 可能晚于节点插入才写，
     * 而 MutationObserver 只看 childList 的话永远等不到。
     */
    let unmappedRetryTimer = null
    let unmappedRetryWindowAt = 0
    let unmappedRetryCount = 0
    let diagnosedUnmapped = false
    /** 读取 `remote.session` 命名空间：由主客户端经 0.3/0.4 双键注入，拿不到时返回 null。 */
    let getSessionRemote = null
    /**
     * 宿主的输入动作面（`InputActions`）：`ui-conversation` 用
     * `uiSession.provide({ props: ['inputActions'] })` 把它发给每个 session 作用域的
     * slot 条目，其中的 `setDraft(text)` 是回填输入框的正规通道。
     */
    let inputActions = null
    /** 最近一次回填走的通道，只在切换时打印一条，避免每次撤回刷日志。 */
    let refillChannel = null

    function ensureStyle () {
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = [
        `[${BTN_ATTR}] { display: inline-flex; align-items: center; justify-content: center; flex: none;`,
        '  margin-inline-start: 2px; line-height: 0; }',
        // 找不到可克隆的宿主按钮时，用一套接近宿主动作按钮的兜底外观
        `[${BTN_ATTR}][data-comfort-rewind-plain] { width: 20px; height: 20px; padding: 0;`,
        '  border: 0; border-radius: 4px; background: transparent; cursor: pointer;',
        '  color: var(--dsw-alias-label-secondary, currentColor); }',
        `[${BTN_ATTR}][data-comfort-rewind-plain]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(130,130,140,0.18)); }`,
        // 确认态：按钮临时变成文字，避免误触
        `[${BTN_ATTR}][data-confirm] { width: auto; height: 20px; padding: 0 6px; font-size: 11px;`,
        '  border-radius: 4px; color: var(--dsw-alias-danger, #e5534b);',
        '  background: var(--dsw-alias-danger-bg, rgba(229,83,75,0.12)); }',
        `[${BTN_ATTR}][disabled] { cursor: default; opacity: 0.4; }`,
        `[${BTN_ATTR}][data-error] { color: var(--dsw-alias-danger, #e5534b); }`,
        `[${HIDDEN_ATTR}="true"] { display: none !important; }`,
        // 官方动作行默认只在悬停时绘制，这里把它钉成常显，撤回按钮才能一直看到
        `.${PERSISTENT_CLASS} { opacity: 1 !important; visibility: visible !important; pointer-events: auto !important; }`,
        `.${PERSISTENT_CLASS} * { opacity: 1 !important; visibility: visible !important; }`,
        '[data-comfort-rewind-host] { display: flex; width: 100%; justify-content: flex-end;',
        '  align-items: center; gap: 6px; padding: 2px 6px 0; min-height: 20px; }',
        // 撤回结果提示：固定在输入框上方，自动消失，不接收指针事件
        `#${TOAST_ID} { position: fixed; left: 50%; bottom: 96px; transform: translateX(-50%);`,
        '  z-index: 60; max-width: min(560px, calc(100vw - 48px)); padding: 8px 14px; border-radius: 8px;',
        '  font-size: 12px; line-height: 1.5; white-space: pre-wrap; pointer-events: none;',
        '  color: var(--dsw-alias-label-primary, #f2f2f2);',
        '  background: var(--dsw-alias-bg-elevated, rgba(32,32,36,0.96));',
        '  border: 1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,0.12));',
        '  box-shadow: 0 6px 24px rgba(0,0,0,0.24); opacity: 1; transition: opacity .18s ease; }',
        `#${TOAST_ID}[data-bad="true"] { color: var(--dsw-alias-danger, #e5534b); }`,
        `#${TOAST_ID}[data-hide="true"] { opacity: 0; }`,
      ].join('\n')
      document.head.appendChild(style)
    }

    function scheduleInject (roots) {
      if (disposed) return
      if (roots === undefined) {
        // 全量请求覆盖之前的增量请求
        pendingRoots = null
      } else if (pendingRoots !== null) {
        for (const root of roots) pendingRoots.add(root)
      } else {
        pendingRoots = new Set(roots)
      }
      if (scheduled) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        const rootsForRun = pendingRoots
        pendingRoots = null
        injectButtons(rootsForRun === null ? undefined : [...rootsForRun])
      })
    }

    function removeButtons () {
      for (const btn of document.querySelectorAll(`[${DOM_BTN_ATTR}]`)) btn.remove()
      for (const host of document.querySelectorAll('[data-comfort-rewind-host]')) host.remove()
      for (const el of document.querySelectorAll(`.${PERSISTENT_CLASS}`)) el.classList.remove(PERSISTENT_CLASS)
    }

    /**
     * 该 seq 是否由 0.3.0 的 user-actions 槽位接管：槽已声明，且候选带了 messageId
     * （槽位按 messageId 渲染）。由槽位接管的消息跳过 DOM 注入，同一行只留一枚 ↶。
     */
    function slotHandlesSeq (seq) {
      if (!slotDeclared) return false
      for (const mapped of messageIdToSeq.values()) {
        if (mapped === seq) return true
      }
      return false
    }

    /**
     * 克隆宿主动作按钮的类名后，部分宿主版本会把按钮算成 0 尺寸或透明。
     * 这里做一次自检：不可见就用内联样式兜底，并只在第一次打印结论。
     */
    function ensureButtonVisible (btn) {
      try {
        const rect = btn.getBoundingClientRect()
        const style = getComputedStyle(btn)
        const visible = rect.width > 0 && rect.height > 0
          && style.display !== 'none' && style.visibility !== 'hidden'
          && Number(style.opacity) > 0
        if (visible) return
        btn.style.display = 'inline-flex'
        btn.style.alignItems = 'center'
        btn.style.justifyContent = 'center'
        btn.style.width = '20px'
        btn.style.height = '20px'
        btn.style.padding = '0'
        btn.style.border = '0'
        btn.style.background = 'transparent'
        btn.style.color = 'var(--dsw-alias-label-secondary, currentColor)'
        btn.style.opacity = '1'
        btn.style.visibility = 'visible'
        btn.style.cursor = 'pointer'
        if (!diagnosedInvisible) {
          diagnosedInvisible = true
          console.info(LOG, '撤回按钮被宿主类名隐藏，已用内联样式兜底', {
            width: rect.width,
            height: rect.height,
            display: style.display,
            opacity: style.opacity,
            visibility: style.visibility,
          })
        }
      } catch {
        /* 自检失败不影响按钮本身 */
      }
    }

    async function refreshCandidates () {
      if (sessionId === null) return
      const requestId = ++candidatesRequest
      try {
        const res = await fetch(`${API}/rewind/candidates?sessionId=${encodeURIComponent(sessionId)}`, {
          headers: { accept: 'application/json' },
        })
        if (!res.ok) return
        const json = await res.json()
        if (disposed || requestId !== candidatesRequest) return
        const next = new Map()
        const nextSeqTurn = new Map()
        const nextMessage = new Map()
        const nextCall = new Map()
        const nextReplies = new Set()
        for (const item of Array.isArray(json.candidates) ? json.candidates : []) {
          if (!Number.isInteger(item?.turn) || !Number.isInteger(item?.seq)) continue
          next.set(item.turn, item.seq)
          nextSeqTurn.set(item.seq, item.turn)
          if (typeof item.messageId === 'string' && item.messageId !== '') nextMessage.set(item.messageId, item.seq)
          if (typeof item.callId === 'string' && item.callId !== '') {
            nextCall.set(item.callId, item.seq)
            nextReplies.add(item.seq)
          }
        }
        turnToSeq = next
        seqToTurn = nextSeqTurn
        messageIdToSeq = nextMessage
        callToSeq = nextCall
        replySeqs = nextReplies
        // 新候选已就位：之前为这些 turn 记的重试次数作废
        candidateRefreshTries.clear()
        notifyCandidatesChanged()
        scheduleInject()
      } catch (error) {
        console.warn(LOG, '读取撤回候选失败：', error)
      }
    }

    /**
     * 为“比已知最新还新”的回合补拉候选。
     *
     * 新消息发出去后 DOM 立刻有行，但候选是挂载时拉的，`turnToSeq` 里没有它的 seq，
     * 于是按钮不出现，刷新页面才补上。已撤回的旧回合 turn 更小，不会命中这里。
     */
    function ensureCandidatesForTurn (turn) {
      if (sessionId === null || !Number.isInteger(turn)) return
      let maxKnown = 0
      for (const known of turnToSeq.keys()) {
        if (Number.isInteger(known) && known > maxKnown) maxKnown = known
      }
      if (turn <= maxKnown) return
      const tries = candidateRefreshTries.get(turn) ?? 0
      if (tries >= 2) return
      candidateRefreshTries.set(turn, tries + 1)
      if (candidateRefreshTimer !== null) return
      const wait = Math.max(0, 1500 - (Date.now() - lastCandidateRefreshAt))
      candidateRefreshTimer = window.setTimeout(() => {
        candidateRefreshTimer = null
        lastCandidateRefreshAt = Date.now()
        void refreshCandidates()
      }, wait)
    }

    /** 用户行还没有可用回合号：延时重扫，60 秒窗口内最多 5 次。 */
    function scheduleUnmappedRetry () {
      const now = Date.now()
      if (now - unmappedRetryWindowAt > 60000) {
        unmappedRetryWindowAt = now
        unmappedRetryCount = 0
      }
      if (unmappedRetryCount >= 5 || unmappedRetryTimer !== null) return
      unmappedRetryCount += 1
      unmappedRetryTimer = window.setTimeout(() => {
        unmappedRetryTimer = null
        scheduleInject()
      }, 800)
    }

    /** 只打印一次现场结构：属性名相似不代表层级命中（踩坑第 41 条）。 */
    function diagnoseUnmappedRow (row) {
      if (diagnosedUnmapped) return
      diagnosedUnmapped = true
      const chain = []
      let node = row
      for (let depth = 0; depth < 6 && node !== null; depth += 1) {
        const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '?'
        const turn = typeof node.getAttribute === 'function' ? node.getAttribute('data-chat-turn') : null
        chain.push(turn === null ? tag : `${tag}[turn=${turn}]`)
        node = node.parentElement
      }
      console.info(LOG, '用户行暂时没有回合号', {
        chain: chain.join(' < '),
        flowKind: row.getAttribute('data-chat-flow-kind'),
        anchorKey: row.getAttribute('data-chat-anchor-key'),
      })
    }

    async function refreshCuts () {
      if (sessionId === null) return
      try {
        const res = await fetch(`${API}/rewind/cuts?sessionId=${encodeURIComponent(sessionId)}`, {
          headers: { accept: 'application/json' },
        })
        if (!res.ok) return
        const json = await res.json()
        if (disposed) return
        hideTurns(json.hiddenTurns)
      } catch (error) {
        console.warn(LOG, '读取撤回记录失败：', error)
      }
    }

    /** 把最近一次的撤回集合应用到当前所有回合行（含后来滚动加载出来的行）。 */
    function applyHiddenTurns () {
      for (const row of document.querySelectorAll(TURN_ROW)) {
        const turn = Number(row.getAttribute('data-chat-turn'))
        if (hiddenTurnSet.has(turn)) row.setAttribute(HIDDEN_ATTR, 'true')
        else row.removeAttribute(HIDDEN_ATTR)
      }
    }

    /** 按回合号隐藏被撤回的行；不在集合里的行恢复显示。 */
    function hideTurns (turns) {
      hiddenTurnSet = new Set(Array.isArray(turns) ? turns : [])
      applyHiddenTurns()
    }

    /** 记下本次回填走的通道；同一通道只打一条，便于用户回报“用了哪条路”。 */
    function noteRefillChannel (channel) {
      if (refillChannel === channel) return
      refillChannel = channel
      console.info(LOG, `原文回填通道：${channel}`)
    }

    /** 只把焦点交给输入框，不写内容：setDraft 之后光标需要落回编辑器。 */
    function focusComposer () {
      const el = document.querySelector(COMPOSER)
      if (el !== null && typeof el.focus === 'function') {
        try { el.focus() } catch { /* 聚焦失败不影响回填结果 */ }
      }
    }

    /**
     * 把原文写回输入框。
     *
     * 优先走宿主的 `InputActions.setDraft(text)`：它直接改 shell 持有的 Lexical 编辑器
     * 状态，React 重渲染不会把内容擦掉。0.8.0 及以前只写 DOM，与 Lexical 状态不同步，
     * 用户实测“点完撤回输入框里是空的”。
     *
     * DOM 写入保留为回退：宿主没提供 inputActions，或 setDraft 抛错时才走。
     */
    function refillComposer (text) {
      if (typeof text !== 'string' || text === '') return false

      if (inputActions !== null && typeof inputActions.setDraft === 'function') {
        try {
          inputActions.setDraft(text)
          noteRefillChannel('setDraft')
          focusComposer()
          return true
        } catch (error) {
          console.warn(LOG, '宿主 setDraft 回填失败，退回 DOM 写入：', error)
        }
      }

      const el = document.querySelector(COMPOSER)
      if (el === null) {
        console.warn(LOG, '找不到输入框，原文未回填')
        return false
      }
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        const proto = el.constructor && el.constructor.prototype
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined
        if (typeof setter === 'function') setter.call(el, text)
        else el.value = text
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.focus()
        noteRefillChannel('dom-textarea')
        return true
      }
      if (!el.isContentEditable) {
        console.warn(LOG, '输入框类型未知，原文未回填')
        return false
      }
      // 宿主输入框是 Lexical 的 contenteditable：直接写 textContent 不同步编辑器状态。
      // 先全选再用 insertText，让宿主的 beforeinput 处理路径接管；失败才退回直接赋值。
      try {
        el.focus()
        const range = document.createRange()
        range.selectNodeContents(el)
        const selection = window.getSelection()
        if (selection !== null) {
          selection.removeAllRanges()
          selection.addRange(range)
        }
        if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) {
          if ((el.textContent || '').includes(text)) {
            noteRefillChannel('dom-insertText')
            return true
          }
        }
      } catch {
        /* 退到直接赋值 */
      }
      el.textContent = text
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.focus()
      noteRefillChannel('dom-assign')
      return true
    }

    /** 把 base64 解成字节；失败返回 null。 */
    function decodeBase64 (data) {
      if (typeof data !== 'string' || data === '') return null
      try {
        const binary = atob(data)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
        return bytes
      } catch {
        return null
      }
    }

    /** 图片扩展名：File 的 name 需要一个像样的后缀。 */
    const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

    /**
     * 读回一张图片。走宿主 `remote.session.attachment`：权限按该会话的网关作用域校验，
     * 不需要插件自己开路由。
     */
    async function fetchImageBytes (attachment, readSessionId) {
      const session = typeof getSessionRemote === 'function' ? getSessionRemote() : undefined
      if (!session || typeof session.attachment !== 'function') return null
      try {
        const result = await session.attachment({ sessionId: readSessionId, attachment })
        if (!result || result.ok !== true) {
          console.warn(LOG, '图片回读失败：', result && result.error ? result.error : result)
          return null
        }
        return decodeBase64(result.value && result.value.data)
      } catch (error) {
        console.warn(LOG, '图片回读异常：', error)
        return null
      }
    }

    /** 读回一个文件：插件自己的只读路由，宿主用 attachments.readFileStream 取字节。 */
    async function fetchFileBytes (seq, index, readSessionId) {
      try {
        const query = `sessionId=${encodeURIComponent(readSessionId)}&seq=${seq}&index=${index}`
        const res = await fetch(`${API}/rewind/file?${query}`, { headers: { accept: 'application/json' } })
        // 超过“单个文件上限”：不读、不回填，计入跳过数
        if (res.status === 413) return { tooLarge: true }
        if (!res.ok) return null
        const json = await res.json()
        if (json === null || json.ok !== true) return null
        const bytes = decodeBase64(json.data)
        if (bytes === null) return null
        return { bytes, name: typeof json.name === 'string' && json.name !== '' ? json.name : 'attachment' }
      } catch (error) {
        console.warn(LOG, '文件回读异常：', error)
        return null
      }
    }

    /**
     * 把文件放回输入框：模拟一次只含文件的粘贴。
     * 宿主输入框的 PASTE_COMMAND 读 `clipboardData.files` 后自己创建草稿附件，
     * 这是唯一不需要私有 API 的入口；事件不是用户产生的也能被接住（处理器不校验 isTrusted）。
     */
    function pasteFiles (files) {
      if (files.length === 0) return false
      if (typeof DataTransfer !== 'function' || typeof document === 'undefined') return false
      let transfer
      try {
        transfer = new DataTransfer()
        for (const file of files) transfer.items.add(file)
      } catch (error) {
        console.warn(LOG, '构造附件传输失败：', error)
        return false
      }
      const target = document.querySelector(COMPOSER) ?? document.body
      if (target === null) return false
      let event
      try {
        event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
      } catch {
        event = new Event('paste', { bubbles: true, cancelable: true })
      }
      try {
        // 部分浏览器构造 ClipboardEvent 时忽略 init.clipboardData
        if (event.clipboardData !== transfer) {
          Object.defineProperty(event, 'clipboardData', { value: transfer })
        }
      } catch { /* 无法覆盖时交给宿主自己的读取路径 */ }
      try {
        target.dispatchEvent(event)
        return true
      } catch (error) {
        console.warn(LOG, '粘贴附件失败：', error)
        return false
      }
    }

    /**
     * 撤回成功后把消息里的图片与文件放回输入框。
     * 图片走 `remote.session.attachment`（按会话权限读），文件走插件路由；
     * 任一附件读不到只跳过它，不影响其余回填。
     */
    async function refillAttachments (items, seq, readSessionId) {
      if (!Array.isArray(items) || items.length === 0) return
      if (typeof readSessionId !== 'string' || readSessionId === '') return
      const files = []
      let skippedTooLarge = 0
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index]
        const ref = item && item.attachment
        if (!ref || typeof ref.attachmentId !== 'string') continue
        if (item.kind === 'image') {
          const bytes = await fetchImageBytes(ref, readSessionId)
          if (bytes === null) continue
          const mediaType = typeof ref.mediaType === 'string' && ref.mediaType.startsWith('image/')
            ? ref.mediaType
            : 'image/png'
          const ext = IMAGE_EXT[mediaType] ?? 'png'
          const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : `image-${index + 1}.${ext}`
          files.push(new File([bytes], name, { type: mediaType }))
        } else if (item.kind === 'file') {
          const result = await fetchFileBytes(seq, index, readSessionId)
          if (result === null) continue
          if (result.tooLarge === true) {
            skippedTooLarge += 1
            continue
          }
          files.push(new File([result.bytes], result.name, { type: 'application/octet-stream' }))
        }
      }
      const skippedNotice = () => {
        if (skippedTooLarge > 0) {
          showToast(translate('rewind.attachmentSkipped', { count: skippedTooLarge }), false)
        }
      }
      if (files.length === 0) {
        skippedNotice()
        return
      }
      if (pasteFiles(files)) {
        console.info(LOG, `附件回填：${files.length} 个`)
        skippedNotice()
      } else {
        console.warn(LOG, '附件回填失败：宿主没有接受粘贴')
      }
    }

    /** 撤回结果提示的定时器（隐藏 / 移除两段）。 */
    let toastHideTimer = null
    let toastRemoveTimer = null

    /** 一次性提示：几秒后淡出并移除，不接收指针事件，不改变布局。 */
    function showToast (text, bad) {
      if (typeof document === 'undefined' || document.body === null) return
      let node = document.getElementById(TOAST_ID)
      if (node === null) {
        node = document.createElement('div')
        node.id = TOAST_ID
        node.setAttribute('role', 'status')
        document.body.appendChild(node)
      }
      const current = node
      current.textContent = text
      if (bad) current.setAttribute('data-bad', 'true')
      else current.removeAttribute('data-bad')
      current.removeAttribute('data-hide')
      if (toastHideTimer) clearTimeout(toastHideTimer)
      if (toastRemoveTimer) clearTimeout(toastRemoveTimer)
      toastHideTimer = setTimeout(() => {
        current.setAttribute('data-hide', 'true')
        toastRemoveTimer = setTimeout(() => current.remove(), 200)
      }, 3200)
    }

    /**
     * 把接口的 `restore` 结果翻成一句提示。
     * 没有结果（未打开“恢复文件”或该回合没改文件）返回 null，不打扰用户。
     */
    function restoreNoticeOf (restore) {
      if (!restore || typeof restore !== 'object') return null
      if (restore.failed === true) {
        const reason = typeof restore.message === 'string' && restore.message !== ''
          ? restore.message
          : translate('rewind.restoreFailedUnknown')
        return { text: translate('rewind.restoreFailed', { error: reason }), bad: true }
      }
      if (restore.available === false) return null
      const restored = Number(restore.restored) || 0
      const skipped = Number(restore.skipped) || 0
      const failed = Number(restore.failed) || 0
      if (restored === 0 && skipped === 0 && failed === 0) return null
      if (failed > 0) {
        return { text: translate('rewind.restorePartialFailed', { restored, failed }), bad: true }
      }
      if (restored === 0) return { text: translate('rewind.restoreNothing', { skipped }), bad: false }
      return skipped > 0
        ? { text: translate('rewind.restoredSkipped', { restored, skipped }), bad: false }
        : { text: translate('rewind.restored', { count: restored }), bad: false }
    }

    /** 第一次点击只武装按钮：改成“确认”，3 秒内再点才执行。 */
    function armConfirm (btn, turn) {
      const later = Number.isInteger(turn)
        ? [...turnToSeq.keys()].filter((item) => item > turn).length
        : 0
      btn.setAttribute('data-confirm', '')
      btn.textContent = translate('rewind.confirm')
      const hint = translate('rewind.confirmHint', { count: later })
      btn.title = hint
      btn.setAttribute('aria-label', hint)
      if (btn._confirmTimer) clearTimeout(btn._confirmTimer)
      btn._confirmTimer = setTimeout(() => disarmConfirm(btn), 3000)
    }

    function disarmConfirm (btn) {
      if (btn._confirmTimer) {
        clearTimeout(btn._confirmTimer)
        btn._confirmTimer = null
      }
      btn.removeAttribute('data-confirm')
      btn.innerHTML = ICON
      btn.title = translate('rewind.action')
      btn.setAttribute('aria-label', btn.title)
    }

    /**
     * 2026-11-28 停用：随“present/改动卡统一右键”与设置页收敛，撤回后不再自动重问。
     * 代码保留供日后启用；恢复时取消 `onButtonClick` 里的调用注释即可。
     */
    // eslint-disable-next-line no-unused-vars -- 停用：撤回后重新提问
    async function requestReask (reask) {
      if (!featureOn('rewind-reask')) return
      if (sessionId === null) return
      const session = typeof getSessionRemote === 'function' ? getSessionRemote() : undefined
      if (!session || typeof session.prompt !== 'function') {
        console.warn(LOG, '宿主没有 remote.session.prompt，跳过重问')
        return
      }
      const question = typeof reask?.question === 'string' ? reask.question.trim() : ''
      const options = Array.isArray(reask?.options) ? reask.options.map((item) => item?.label).filter(Boolean) : []
      const detail = question === ''
        ? ''
        : `\n\n问题：${question}${options.length > 0 ? `\n选项：${options.join(' / ')}` : ''}`
      const text = detail === ''
        ? '刚才那条消息和你的提问一起被撤回了。请把你刚才问我的问题原样再问一次（问题与选项保持不变）。'
        : `刚才那条消息和你的提问一起被撤回了。请把下面这个问题原样再问我一次（问题与选项保持不变）：${detail}`
      // SessionPromptRequest 的必填字段：requestId / sessionId / mode / content（宿主 types 原文）
      const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dsh-comfort-${Date.now()}-${Math.random().toString(16).slice(2)}`
      try {
        const result = await session.prompt({
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text }],
        })
        // remote 调用返回 RemoteResult：失败不会抛错，必须检查 ok
        if (!result || result.ok !== true) {
          console.warn(LOG, '让 Agent 重问失败：', result && result.error ? result.error : result)
        }
      } catch (error) {
        console.warn(LOG, '让 Agent 重问失败：', error)
      }
    }

    /** 把路由返回的 reason 翻成一句用户能懂的原因。 */
    function rewindFailureReason (error) {
      const code = typeof error?.code === 'string' ? error.code : ''
      const text = error && error.message ? error.message : String(error)
      const haystack = `${code} ${text}`
      if (haystack.includes('not-live')) return translate('rewind.failNotLive')
      if (haystack.includes('turn-not-stopped')) return translate('rewind.failBusy')
      if (haystack.includes('marker-rejected')) return translate('rewind.failRejected')
      return text
    }

    async function onButtonClick (event, target) {
      event.preventDefault()
      event.stopPropagation()
      const btn = event.currentTarget
      if (btn.hasAttribute('disabled')) return
      const seq = typeof target?.seq === 'number' ? target.seq : turnToSeq.get(target?.turn)
      const turn = Number.isInteger(target?.turn) ? target.turn : seqToTurn.get(seq)
      if (!Number.isInteger(seq) || sessionId === null) return
      const requestSession = sessionId

      // 二次确认：第一次点击只把按钮武装起来；设置里关掉时直接执行
      if (confirmEnabled() && !btn.hasAttribute('data-confirm')) {
        armConfirm(btn, turn)
        return
      }
      disarmConfirm(btn)

      btn.setAttribute('disabled', '')
      try {
        const res = await fetch(`${API}/rewind`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, seq }),
        })
        let json = null
        try { json = await res.json() } catch { /* 非 JSON 响应按失败处理 */ }
        if (!res.ok || json === null || json.ok === false) {
          const reason = (json && (json.reason || json.error)) || `HTTP ${res.status}`
          const failure = new Error(String(reason))
          if (json && typeof json.reason === 'string') failure.code = json.reason
          throw failure
        }
        // 请求期间切换了会话：结果只对原会话有效，丢弃回填与隐藏
        if (sessionId !== requestSession) {
          console.warn(LOG, '会话已切换，丢弃本次撤回结果')
          return
        }
        refillComposer(json.prompt)
        hideTurns(json.hiddenTurns)
        const restoreNotice = restoreNoticeOf(json.restore)
        if (restoreNotice !== null) showToast(restoreNotice.text, restoreNotice.bad)
        // 附件需要逐张读字节，异步进行，不阻塞界面收尾
        void refillAttachments(json.attachments, json.targetSeq, requestSession)
        await refreshCandidates()
        // 并发撤回时，单个响应里的 hiddenTurns 可能被乱序覆盖；再拉一次全量校正
        void refreshCuts()
        // 2026-11-28 停用：撤回后重新提问随交互调整移除
        // if (json.reask && json.reask.count > 0) await requestReask(json.reask)
      } catch (error) {
        console.warn(LOG, '撤回失败：', error)
        showToast(translate('rewind.failed', { reason: rewindFailureReason(error) }), true)
        btn.setAttribute('data-error', '')
        setTimeout(() => btn.removeAttribute('data-error'), 1600)
      } finally {
        btn.removeAttribute('disabled')
      }
    }

    /** 生成一个撤回按钮；seq 是撤回目标，turn 只用于确认提示的条数。 */
    function createButton (seq, turn) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.setAttribute(BTN_ATTR, '')
      btn.setAttribute(DOM_BTN_ATTR, '')
      btn.innerHTML = ICON
      btn.title = translate('rewind.action')
      btn.setAttribute('aria-label', translate('rewind.action'))
      if (!Number.isInteger(turn)) btn.style.marginInlineStart = '4px'
      btn.addEventListener('click', (event) => { void onButtonClick(event, { seq, turn }) })
      return btn
    }

    /** 收集一个增量根（或整个文档）里需要注入按钮的用户行。 */
    function collectRows (root) {
      const rows = []
      if (root === undefined) {
        for (const row of document.querySelectorAll(USER_ROW)) rows.push(row)
        return rows
      }
      if (!root || root.nodeType !== 1) return rows
      if (typeof root.matches === 'function' && root.matches(USER_ROW)) rows.push(root)
      if (typeof root.querySelectorAll === 'function') {
        for (const row of root.querySelectorAll(USER_ROW)) rows.push(row)
      }
      return rows
    }

    /** 收集提问卡片里的回答气泡（回答消息自己的用户行是空占位）。 */
    function collectReplies (root) {
      const replies = []
      if (root === undefined) {
        for (const el of document.querySelectorAll('[data-question-reply]')) replies.push(el)
        return replies
      }
      if (!root || root.nodeType !== 1) return replies
      if (typeof root.matches === 'function' && root.matches('[data-question-reply]')) replies.push(root)
      if (typeof root.querySelectorAll === 'function') {
        for (const el of root.querySelectorAll('[data-question-reply]')) replies.push(el)
      }
      return replies
    }

    /** 回答提问的消息：把撤回入口挂在提问卡片的回答气泡上。 */
    function injectReplyButtons (root) {
      for (const bubble of collectReplies(root)) {
        if (bubble.querySelector(`[${BTN_ATTR}]`) !== null) continue
        const callId = bubble.getAttribute('data-question-reply')
        const seq = callId === null ? undefined : callToSeq.get(callId)
        if (!Number.isInteger(seq)) continue
        const btn = createButton(seq, seqToTurn.get(seq))
        bubble.appendChild(btn)
        ensureButtonVisible(btn)
      }
    }

    /** 问答卡片之前最近的一条用户消息；撤回它就是撤回整轮问答。 */
    function previousUserTarget (flow) {
      let found = null
      for (const row of document.querySelectorAll(USER_ROW)) {
        if ((flow.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) === 0) continue
        found = row
      }
      if (found !== null) {
        const turn = Number(found.getAttribute('data-chat-turn'))
        const seq = turnToSeq.get(turn)
        if (Number.isInteger(seq)) return { seq, turn }
      }
      // 虚拟列表 / 分片渲染时 DOM 比较可能失败：按 turn 顺序回退到最近的一条
      // （允许同 turn：提问前的用户输入常与问答卡片在同一回合）
      const flowTurn = Number(flow.getAttribute('data-chat-turn'))
      if (!Number.isInteger(flowTurn)) return null
      let best = null
      for (const candidateTurn of turnToSeq.keys()) {
        if (!Number.isInteger(candidateTurn) || candidateTurn > flowTurn) continue
        if (best === null || candidateTurn > best) best = candidateTurn
      }
      if (best === null) return null
      const seq = turnToSeq.get(best)
      return Number.isInteger(seq) ? { seq, turn: best } : null
    }

    /**
     * 问答卡片的回答记录是 tool/result，不是用户消息；卡片本身在
     * `[data-chat-flow-kind="tool-call"]` 里，带 `[data-tool="ask_user_question"]`。
     * 在卡片上放一个 ↶，点击撤回提问前的那条用户消息（整轮）。
     */
    function collectQuestionCards (root) {
      const cards = []
      if (root === undefined) {
        for (const card of document.querySelectorAll(QUESTION_TOOL)) cards.push(card)
        return cards
      }
      if (!root || root.nodeType !== 1) return cards
      if (typeof root.matches === 'function' && root.matches(QUESTION_TOOL)) cards.push(root)
      if (typeof root.querySelectorAll === 'function') {
        for (const card of root.querySelectorAll(QUESTION_TOOL)) cards.push(card)
      }
      return cards
    }

    /**
     * 2026-11-28 搁置：问答卡片（ask_user_question）的撤回入口无法稳定显示。
     * 回答记录是 tool/result 而不是 user/message；卡片在 tool-call 内，
     * 但按钮注入后 `target` 常为 null，且插入动作行/标题行都不可见。
     * 代码保留供日后启用，探索过程见
     * `知识库\技术库\dsh-comfort问答卡片撤回探索_2026-11-28.md`。
     * 当前不调用；恢复时先在 `injectButtons` 里取消下面一行的注释。
     */
    // eslint-disable-next-line no-unused-vars -- 搁置：代码保留供日后启用
    function injectQuestionButtons (root) {
      const cards = collectQuestionCards(root)
      if (cards.length > 0 && !diagnosedQuestionCards) {
        diagnosedQuestionCards = true
        console.info(LOG, '问答卡片自检', cards.map((card) => {
          const flow = card.closest(TOOL_CALL_ROW)
          const target = flow === null ? null : previousUserTarget(flow)
          return {
            inFlow: flow !== null,
            flowTurn: flow === null ? null : flow.getAttribute('data-chat-turn'),
            hasButton: card.querySelector(`[${BTN_ATTR}]`) !== null,
            target: target === null ? null : `${target.turn}:${target.seq}`,
          }
        }))
      }
      for (const card of cards) {
        const flow = card.closest(TOOL_CALL_ROW)
        if (flow === null) continue

        // 卡片底部的动作行（与复制图标同一行）最适合放入口；没有则退回 header / 卡片
        const clocks = flow.querySelectorAll(CLOCK)
        const actions = clocks.length > 0 ? clocks[clocks.length - 1] : null
        const header = card.querySelector('header')
        const host = actions ?? header ?? card

        // 已有按钮先归位：即使这一轮算不出 target，也不让旧按钮留在错误位置
        const existing = flow.querySelector(`[${BTN_ATTR}]`)
        if (existing !== null) {
          if (existing.parentElement !== host) host.appendChild(existing)
          continue
        }

        const target = previousUserTarget(flow)
        if (target === null) continue

        const btn = createButton(target.seq, target.turn)
        const reference = host.querySelector('button')
        if (reference !== null && typeof reference.className === 'string' && reference.className.trim() !== '') {
          btn.className = reference.className
        }
        host.appendChild(btn)
        btn.style.marginInlineStart = '4px'
        btn.style.flex = 'none'
        btn.style.verticalAlign = 'middle'
        ensureButtonVisible(btn)
      }
    }

    /** 在一条用户行上放撤回按钮；已存在时返回 false。 */
    function injectIntoRow (row, turnSeq, turn) {
      if (row.querySelector(`[${BTN_ATTR}]`) !== null) return false
      // 0.3.0 槽位已接管这条消息（按 messageId 渲染）：不再插第二枚
      if (slotHandlesSeq(turnSeq)) return false
      const btn = createButton(turnSeq, turn)
      // 官方动作行：`[data-clock]` 是稳定标记，按钮追加进去才与复制图标同一行
      const actions = row.querySelector(CLOCK)
      let anchor = actions
      if (anchor === null) {
        const host = row.querySelector('[data-slot="conversation.chat.node"]') ?? row
        anchor = document.createElement('div')
        anchor.setAttribute('data-comfort-rewind-host', '')
        host.appendChild(anchor)
      } else if (!anchor.classList.contains(PERSISTENT_CLASS)) {
        anchor.classList.add(PERSISTENT_CLASS)
      }
      // 克隆宿主动作按钮的类名：hover、尺寸、圆角与官方按钮一致
      const reference = typeof anchor.querySelector === 'function' ? anchor.querySelector('button') : null
      if (reference !== null && typeof reference.className === 'string' && reference.className.trim() !== '') {
        btn.className = reference.className
      } else {
        btn.setAttribute('data-comfort-rewind-plain', '')
      }
      anchor.appendChild(btn)
      ensureButtonVisible(btn)
      return true
    }

    /**
     * 最新一条消息始终拿不到回合号时（例如还停在宿主的待提交区），
     * 用候选里唯一的新回合与之配对。只有“未映射行 1 条 + 更新回合 1 个”才配对，
     * 避免把按钮挂到错误的行上、撤回错消息。
     */
    function pairUnmappedRow (rows) {
      if (rows.length !== 1 || sessionId === null) return
      const all = document.querySelectorAll(USER_ROW)
      // 只给“文档中最后一条用户行”配对：历史行缺属性时，配错就会撤回别的消息
      if (all[all.length - 1] !== rows[0]) return
      if (rows[0].closest(TURN_ROW) !== null) return
      let maxMapped = 0
      for (const row of all) {
        const value = Number(row.closest(TURN_ROW)?.getAttribute('data-chat-turn'))
        if (Number.isInteger(value) && value > maxMapped) maxMapped = value
      }
      const fresh = []
      for (const [turn, seq] of turnToSeq) {
        if (Number.isInteger(turn) && Number.isInteger(seq) && turn > maxMapped) fresh.push({ turn, seq })
      }
      if (fresh.length !== 1) return
      const { turn, seq } = fresh[0]
      if (replySeqs.has(seq)) return
      if (slotHandlesSeq(seq)) return
      if (injectIntoRow(rows[0], seq, turn)) {
        // 明确告知目标：这枚按钮撤的是最新一条，不是“这一行对应的旧消息”
        const btn = rows[0].querySelector(`[${BTN_ATTR}]`)
        if (btn !== null) {
          btn.title = translate('rewind.actionLatest')
          btn.setAttribute('aria-label', btn.title)
        }
        console.info(LOG, '最新消息还没有回合号，已按候选唯一匹配补上撤回按钮')
      }
    }

    function injectButtons (roots) {
      if (disposed) return
      if (!featureOn('rewind') || sessionId === null) {
        // 首帧扫描通常早于 turnTail 桥挂载：等一会儿仍拿不到才提示，避免误导
        if (!warnedNoSession && sessionId === null && featureOn('rewind') && !sessionWarningScheduled) {
          sessionWarningScheduled = true
          window.setTimeout(() => {
            sessionWarningScheduled = false
            if (!disposed && sessionId === null && featureOn('rewind')) {
              warnedNoSession = true
              console.warn(LOG, '拿不到 sessionId，撤回按钮不显示')
            }
          }, 1500)
        }
        removeButtons()
        notifyCandidatesChanged()
        return
      }
      const targets = roots === undefined ? [undefined] : roots
      const unmapped = []
      for (const root of targets) {
        for (const row of collectRows(root)) {
          if (row.querySelector(`[${BTN_ATTR}]`) !== null) continue
          // 已撤回的行还挂在 DOM 里（只是被隐藏），不要为它反复拉候选
          if (row.closest(`[${HIDDEN_ATTR}="true"]`) !== null) continue
          const turn = Number(row.closest(TURN_ROW)?.getAttribute('data-chat-turn'))
          if (!Number.isInteger(turn) || turn <= 0) {
            // 回合号还没写上来（新行先插入、属性后补）：诊断一次并延时重扫
            diagnoseUnmappedRow(row)
            scheduleUnmappedRetry()
            unmapped.push(row)
            continue
          }
          if (!turnToSeq.has(turn)) {
            ensureCandidatesForTurn(turn)
            continue
          }
          const turnSeq = turnToSeq.get(turn)
          // 回答消息的入口挂在提问卡片上，不往它那条空的用户行里塞
          if (!Number.isInteger(turnSeq) || replySeqs.has(turnSeq)) continue
          injectIntoRow(row, turnSeq, turn)
        }
        injectReplyButtons(root)
        // 2026-11-28 搁置：问答卡片入口无法稳定显示，暂不注入（代码保留，见技术库探索记录）
        // injectQuestionButtons(root)
      }
      pairUnmappedRow(unmapped)
      // 新挂载的历史行也要按已撤回集合隐藏
      applyHiddenTurns()
    }

    function mount (ctx, deps) {
      translate = deps.t
      if (typeof deps.featureOn === 'function') featureOn = deps.featureOn
      if (typeof deps.setting === 'function') readSetting = deps.setting
      getSessionRemote = typeof deps.remoteSession === 'function' ? deps.remoteSession : null
      ensureStyle()
      console.info(LOG, 'rewind chunk ready: turn-attr watcher')

      /**
       * 渲染 null 的桥：只为拿到当前会话 id。
       * `sessionId` 通常由 turnTail 的标准 props 注入；不同宿主版本缺失时，
       * 用 `useSession` 的快照（SessionSnapshot.sessionId）兜底。
       */
      const BridgeCore = (props) => {
        const current = props.resolvedId ?? null
        // session 作用域的 slot 条目都带 inputActions（宿主 uiSession.provide 注入）。
        // 记下来，撤回成功后用它回填输入框；拿不到时回填退回 DOM 写入。
        useEffect(() => {
          if (props.inputActions && typeof props.inputActions.setDraft === 'function') {
            inputActions = props.inputActions
          }
        }, [props.inputActions])
        useEffect(() => {
          if (current === null && !warnedBridgeProps) {
            warnedBridgeProps = true
            console.info(LOG, '撤回桥没有会话 id；turnTail props:', Object.keys(props).join(','))
          }
        }, [current])
        useEffect(() => {
          if (current === sessionId) return
          sessionId = current
          turnToSeq = new Map()
          seqToTurn = new Map()
          messageIdToSeq = new Map()
          callToSeq = new Map()
          replySeqs = new Set()
          hiddenTurnSet = new Set()
          candidateRefreshTries.clear()
          lastCandidateRefreshAt = 0
          if (candidateRefreshTimer !== null) {
            clearTimeout(candidateRefreshTimer)
            candidateRefreshTimer = null
          }
          removeButtons()
          notifyCandidatesChanged()
          if (sessionId !== null) {
            void refreshCandidates()
            void refreshCuts()
          }
        }, [current])
        /** 每个回合关闭时 turnTail 都会重渲染一次：用它补拉候选。 */
        const lastTailSeq = useRef(null)
        useEffect(() => {
          if (current === null || !Number.isInteger(props.seq)) return
          if (lastTailSeq.current === props.seq) return
          lastTailSeq.current = props.seq
          void refreshCandidates()
        }, [current, props.seq])
        useEffect(() => {
          // 卸载时清空：切到“还没有已完成回合”的会话时，turnTail 不会挂载，
          // 若保留旧 id，按钮会被注入到新会话的消息行并撤回旧会话。
          return () => {
            if (current !== null && sessionId === current) {
              sessionId = null
              turnToSeq = new Map()
              messageIdToSeq = new Map()
              hiddenTurnSet = new Set()
              removeButtons()
            }
          }
        }, [current])
        return null
      }

      const BridgeWithSession = (props) => {
        const snapshotId = props.useSession((snapshot) => (
          snapshot && typeof snapshot.sessionId === 'string' ? snapshot.sessionId : null
        ))
        return React.createElement(BridgeCore, { ...props, resolvedId: snapshotId })
      }

      const Bridge = (props) => {
        const direct = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : null
        if (direct !== null) return React.createElement(BridgeCore, { ...props, resolvedId: direct })
        if (typeof props.useSession === 'function') return React.createElement(BridgeWithSession, props)
        return React.createElement(BridgeCore, { ...props, resolvedId: null })
      }

      /**
       * 0.3.0 的 `conversation.chat.user-actions` 槽：用户消息行内的官方动作位。
       * 槽声明后由它独占标准用户消息的按钮（slotHandlesSeq 让 DOM 注入跳过）；
       * 旧宿主没有该槽，槽位回调不执行，DOM 注入照常兜底。
       */
      const SlotAction = (props) => {
        const ref = useRef(null)
        const [, setTick] = useState(0)
        const messageId = typeof props.messageId === 'string' && props.messageId !== '' ? props.messageId : null
        const label = translate('rewind.action')
        /** 候选里能查到才渲染：宿主对每条持久用户消息都挂槽，而候选只有可撤回的消息。 */
        const available = featureOn('rewind') && messageId !== null && messageIdToSeq.has(messageId)
        useEffect(() => {
          if (messageId === null) return undefined
          const listener = () => setTick((n) => n + 1)
          candidateListeners.add(listener)
          return () => { candidateListeners.delete(listener) }
        }, [messageId])
        useEffect(() => {
          const btn = ref.current
          if (!available || btn === null || messageId === null) return undefined
          btn.setAttribute(BTN_ATTR, '')
          btn.setAttribute('data-comfort-rewind-plain', '')
          btn.innerHTML = ICON
          btn.title = label
          btn.setAttribute('aria-label', label)
          const pseudo = () => ({ preventDefault () {}, stopPropagation () {}, currentTarget: btn })
          const handler = (event) => {
            const seq = messageIdToSeq.get(messageId)
            if (Number.isInteger(seq)) {
              void onButtonClick(event, { seq, turn: seqToTurn.get(seq) })
              return
            }
            // 候选刷新期间映射可能被换掉：拉一次再试
            void refreshCandidates().then(() => {
              const next = messageIdToSeq.get(messageId)
              if (Number.isInteger(next)) void onButtonClick(pseudo(), { seq: next, turn: seqToTurn.get(next) })
            })
          }
          btn.addEventListener('click', handler)
          ensureButtonVisible(btn)
          return () => {
            btn.removeEventListener('click', handler)
            if (btn._confirmTimer) { clearTimeout(btn._confirmTimer); btn._confirmTimer = null }
          }
        }, [messageId, available, label])
        if (!available) return null
        return React.createElement('button', { ref, type: 'button' })
      }

      const disposeSlotAction = ctx.slots.inject('conversation.chat.user-actions', () => {
        // 槽位接管前可能已插过 DOM 按钮：先清掉，避免遗留双按钮
        removeButtons()
        let disposeRegister
        try {
          disposeRegister = ctx.slots.register(
            { name: 'conversation.chat.user-actions', id: 'dsh-comfort-rewind', order: 90, locale: NS, label: () => translate('rewind.action') },
            SlotAction,
          )
        } catch (error) {
          // 槽位注册失败时保持 slotDeclared=false，继续走 DOM 注入兜底
          slotDeclared = false
          console.warn(LOG, 'user-actions 槽注册失败，改用 DOM 注入：', error)
          scheduleInject()
          return () => {}
        }
        slotDeclared = true
        return () => {
          slotDeclared = false
          try { disposeRegister() } catch { /* 已卸载 */ }
          // 槽位声明消失（宿主卸载 / 重载）：回到 DOM 注入
          scheduleInject()
        }
      })

      const disposeBridge = ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'dsh-comfort-rewind-bridge', order: 90, locale: NS, label: () => translate('rewind.nav') },
        Bridge,
      ))

      if (typeof MutationObserver === 'function' && document.body !== null) {
        observer = new MutationObserver((records) => {
          // 只处理新增节点与回合号属性变化；流式输出时避免每次 DOM 变化全量扫描
          const roots = new Set()
          for (const record of records) {
            if (record.type === 'attributes') {
              // 新行先插入、data-chat-turn 后写：这一下才是真正的注入时机
              if (record.target && record.target.nodeType === 1) roots.add(record.target)
              continue
            }
            for (const node of record.addedNodes) {
              if (node.nodeType !== 1) continue
              // 自己注入的按钮/兜底容器会再次触发 observer，跳过以免空转
              if (node.hasAttribute?.(BTN_ATTR)) continue
              if (node.hasAttribute?.('data-comfort-rewind-host')) continue
              roots.add(node)
            }
          }
          if (roots.size > 0) scheduleInject([...roots])
        })
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-chat-turn'],
        })
      }
      scheduleInject()

      return () => {
        disposed = true
        if (observer !== null) {
          observer.disconnect()
          observer = null
        }
        removeButtons()
        try { disposeSlotAction() } catch { /* 已卸载 */ }
        try { disposeBridge() } catch { /* 已卸载 */ }
        if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null }
        if (toastRemoveTimer) { clearTimeout(toastRemoveTimer); toastRemoveTimer = null }
        if (candidateRefreshTimer !== null) {
          clearTimeout(candidateRefreshTimer)
          candidateRefreshTimer = null
        }
        if (unmappedRetryTimer !== null) {
          clearTimeout(unmappedRetryTimer)
          unmappedRetryTimer = null
        }
        document.getElementById(TOAST_ID)?.remove()
        document.getElementById(STYLE_ID)?.remove()
      }
    }

    return { mount }
  },
})
