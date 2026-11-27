/* global MutationObserver, Event, crypto, getComputedStyle, Node */
// dsh-comfort 的包内动态 chunk：会话撤回入口。
//
// 由主模块 `require.async('./client.rewind.js')` 加载。结构：
//   · 在 `conversation.chat.turnTail` 挂一个渲染 null 的桥，拿 sessionId
//     （该槽是 session 作用域且 props 带 sessionId；header.utilities 不带）；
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
    const { useEffect } = React

    const LOG = '[dsh-comfort:rewind]'
    const API = '/api/dsh-comfort'
    const BTN_ATTR = 'data-comfort-rewind-btn'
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
    const NS = 'comfort'

    /** 回转箭头：与官方动作图标同风格的线框 SVG。 */
    const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
      + ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v.5"/></svg>'

    let translate = (key) => key
    let featureOn = () => true

    let sessionId = null
    let turnToSeq = new Map()
    let seqToTurn = new Map()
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
    /** 插件根上下文，供撤回后重新发起一轮消息。 */
    let rootCtx = null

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
      for (const btn of document.querySelectorAll(`[${BTN_ATTR}]`)) btn.remove()
      for (const host of document.querySelectorAll('[data-comfort-rewind-host]')) host.remove()
      for (const el of document.querySelectorAll(`.${PERSISTENT_CLASS}`)) el.classList.remove(PERSISTENT_CLASS)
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
        const nextCall = new Map()
        const nextReplies = new Set()
        for (const item of Array.isArray(json.candidates) ? json.candidates : []) {
          if (!Number.isInteger(item?.turn) || !Number.isInteger(item?.seq)) continue
          next.set(item.turn, item.seq)
          nextSeqTurn.set(item.seq, item.turn)
          if (typeof item.callId === 'string' && item.callId !== '') {
            nextCall.set(item.callId, item.seq)
            nextReplies.add(item.seq)
          }
        }
        turnToSeq = next
        seqToTurn = nextSeqTurn
        callToSeq = nextCall
        replySeqs = nextReplies
        scheduleInject()
      } catch (error) {
        console.warn(LOG, '读取撤回候选失败：', error)
      }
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

    /** 把原文写回输入框；用原生 value setter + input 事件，兼容 React 受控组件。 */
    function refillComposer (text) {
      if (typeof text !== 'string' || text === '') return false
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
          if ((el.textContent || '').includes(text)) return true
        }
      } catch {
        /* 退到直接赋值 */
      }
      el.textContent = text
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.focus()
      return true
    }

    /** 第一次点击只武装按钮：改成「确认」，3 秒内再点才执行。 */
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
     * 2026-11-28 停用：随「present/改动卡统一右键」与设置页收敛，撤回后不再自动重问。
     * 代码保留供日后启用；恢复时取消 `onButtonClick` 里的调用注释即可。
     */
    // eslint-disable-next-line no-unused-vars -- 停用：撤回后重新提问
    async function requestReask (reask) {
      if (!featureOn('rewind-reask')) return
      if (sessionId === null) return
      const session = rootCtx && rootCtx.remote ? rootCtx.remote.session : undefined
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

    async function onButtonClick (event, target) {
      event.preventDefault()
      event.stopPropagation()
      const btn = event.currentTarget
      if (btn.hasAttribute('disabled')) return
      const seq = typeof target?.seq === 'number' ? target.seq : turnToSeq.get(target?.turn)
      const turn = Number.isInteger(target?.turn) ? target.turn : seqToTurn.get(seq)
      if (!Number.isInteger(seq) || sessionId === null) return
      const requestSession = sessionId

      // 二次确认：第一次点击只把按钮武装起来
      if (!btn.hasAttribute('data-confirm')) {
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
          throw new Error((json && (json.error || json.reason)) || `HTTP ${res.status}`)
        }
        // 请求期间切换了会话：结果只对原会话有效，丢弃回填与隐藏
        if (sessionId !== requestSession) {
          console.warn(LOG, '会话已切换，丢弃本次撤回结果')
          return
        }
        refillComposer(json.prompt)
        hideTurns(json.hiddenTurns)
        await refreshCandidates()
        // 2026-11-28 停用：撤回后重新提问随交互调整移除
        // if (json.reask && json.reask.count > 0) await requestReask(json.reask)
      } catch (error) {
        console.warn(LOG, '撤回失败：', error)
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
        return
      }
      const targets = roots === undefined ? [undefined] : roots
      for (const root of targets) {
        for (const row of collectRows(root)) {
          if (row.querySelector(`[${BTN_ATTR}]`) !== null) continue
          const turn = Number(row.closest(TURN_ROW)?.getAttribute('data-chat-turn'))
          if (!Number.isInteger(turn) || !turnToSeq.has(turn)) continue
          const turnSeq = turnToSeq.get(turn)
          // 回答消息的入口挂在提问卡片上，不往它那条空的用户行里塞
          if (!Number.isInteger(turnSeq) || replySeqs.has(turnSeq)) continue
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
        }
        injectReplyButtons(root)
        // 2026-11-28 搁置：问答卡片入口无法稳定显示，暂不注入（代码保留，见技术库探索记录）
        // injectQuestionButtons(root)
      }
      // 新挂载的历史行也要按已撤回集合隐藏
      applyHiddenTurns()
    }

    function mount (ctx, deps) {
      translate = deps.t
      if (typeof deps.featureOn === 'function') featureOn = deps.featureOn
      rootCtx = ctx
      ensureStyle()

      /**
       * 渲染 null 的桥：只为拿到当前会话 id。
       * `sessionId` 通常由 turnTail 的标准 props 注入；不同宿主版本缺失时，
       * 用 `useSession` 的快照（SessionSnapshot.sessionId）兜底。
       */
      const BridgeCore = (props) => {
        const current = props.resolvedId ?? null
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
          callToSeq = new Map()
          replySeqs = new Set()
          hiddenTurnSet = new Set()
          removeButtons()
          if (sessionId !== null) {
            void refreshCandidates()
            void refreshCuts()
          }
        }, [current])
        useEffect(() => {
          // 卸载时清空：切到「还没有已完成回合」的会话时，turnTail 不会挂载，
          // 若保留旧 id，按钮会被注入到新会话的消息行并撤回旧会话。
          return () => {
            if (current !== null && sessionId === current) {
              sessionId = null
              turnToSeq = new Map()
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

      const disposeBridge = ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'dsh-comfort-rewind-bridge', order: 90, locale: NS, label: () => translate('rewind.nav') },
        Bridge,
      ))

      if (typeof MutationObserver === 'function' && document.body !== null) {
        observer = new MutationObserver((records) => {
          // 只处理新增节点；流式输出时避免每次 DOM 变化全量扫描所有用户行
          const roots = new Set()
          for (const record of records) {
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
        observer.observe(document.body, { childList: true, subtree: true })
      }
      scheduleInject()

      return () => {
        disposed = true
        if (observer !== null) {
          observer.disconnect()
          observer = null
        }
        removeButtons()
        try { disposeBridge() } catch { /* 已卸载 */ }
        document.getElementById(STYLE_ID)?.remove()
      }
    }

    return { mount }
  },
})
