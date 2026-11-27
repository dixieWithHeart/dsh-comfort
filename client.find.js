/* global NodeFilter */
// dsh-comfort 的包内动态 chunk：会话内查找。
//
// 由主模块 `require.async('./client.find.js')` 加载（宿主 CLIENT_CHUNK 校验
// `client.<name>.js`）。约定：
//   · 注册形式 `{ id, chunk, factory }`，id 与包名一致；
//   · 只导出 `mount(ctx, deps)`，所有注册在 mount 内完成并返回 disposer；
//   · 不 require 任何相对路径或 Harness 客户端包，只用主模块传进来的 h / 样式 / 文案。
//
// 搜索是纯 DOM：TreeWalker 收集文本节点 → splitText 切段 → 包 <mark>。
// 两种模式：字面量（不区分大小写）与正则（`gi`，写错就地报错，不清空已有结果之外的区域）。
// 流式输出与 React 重渲染会擦掉高亮，第一版不自动重扫，重新输入即刷新。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.find.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const LOG = '[dsh-comfort:find]'
    const MARK_ATTR = 'data-comfort-find'
    const ACTIVE_ATTR = 'data-comfort-find-active'
    const BAR_ATTR = 'data-comfort-find-bar'
    const REGEX_PREF = 'dsh-comfort:find-regex'
    const DEBOUNCE_MS = 220
    const NS = 'comfort'
    const MAX_MARKS = 2000

    // ── 偏好与状态 ─────────────────────────────────────────────────────────
    function readRegexPref () {
      try {
        return window.localStorage.getItem(REGEX_PREF) === '1'
      } catch {
        return false
      }
    }

    function writeRegexPref (on) {
      try {
        window.localStorage.setItem(REGEX_PREF, on ? '1' : '0')
      } catch { /* 隐私模式或配额满：本次会话内仍然生效 */ }
    }

    let state = { open: false, query: '', count: 0, active: 0, regex: readRegexPref(), badRegex: null }
    const listeners = new Set()
    const emit = () => { for (const fn of listeners) fn(state) }
    const setState = (patch) => { state = { ...state, ...patch }; emit() }
    /** 卸载后置位：防抖回调与异步搜索不得再碰已移除的 DOM。 */
    let disposed = false

    /** 由 mount 注入的主模块文案函数。 */
    let translate = (key) => key
    /** 输入防抖定时器。 */
    let debounce = null

    // ── 匹配：字面量与正则 ──────────────────────────────────────────────────
    /**
     * 返回一个文本节点内全部命中的 [start, end) 区间。
     * 正则模式用 `gi`（不区分大小写），零宽匹配跳过以免死循环。
     * @returns {{ ok: boolean, ranges: Array<[number, number]>, error?: string }}
     */
    function findRanges (text, query, useRegex, budget = MAX_MARKS) {
      const ranges = []
      if (query === '' || budget <= 0) return { ok: true, ranges }
      if (useRegex) {
        let re
        try {
          re = new RegExp(query, 'gi')
        } catch (error) {
          return { ok: false, ranges, error: error && error.message ? error.message : String(error) }
        }
        let match
        while ((match = re.exec(text)) !== null) {
          if (match[0].length === 0) {
            re.lastIndex += 1
            continue
          }
          ranges.push([match.index, match.index + match[0].length])
          if (ranges.length >= budget) break
        }
        return { ok: true, ranges }
      }
      const lower = text.toLowerCase()
      const needle = query.toLowerCase()
      let from = 0
      while (ranges.length < budget) {
        const at = lower.indexOf(needle, from)
        if (at === -1) break
        ranges.push([at, at + needle.length])
        from = at + needle.length
      }
      return { ok: true, ranges }
    }

    // ── DOM：范围、跳过规则、高亮 ───────────────────────────────────────────
    /**
     * 搜索范围：有 `[data-chat-turn]` 时只搜这些行的父容器（消息流），
     * 找不到时退回整个 body。宿主用同一个属性做视口定位，稳定性较高。
     */
    function searchRoots () {
      const rows = document.querySelectorAll('[data-chat-turn]')
      if (rows.length === 0) return [document.body]
      const roots = new Set()
      for (const row of rows) {
        if (row.parentElement) roots.add(row.parentElement)
      }
      return roots.size > 0 ? [...roots] : [document.body]
    }

    /** 当前页面是否像会话页；设置页等非会话页不接管 Ctrl+F。 */
    function hasConversation () {
      return document.querySelectorAll('[data-chat-turn]').length > 0
    }

    /** 不可搜的区域：查找条自身、表单控件、可编辑区、脚本样式、侧栏导航。 */
    function isSkipped (el) {
      if (!el || typeof el.closest !== 'function') return true
      if (el.closest(`[${BAR_ATTR}]`)) return true
      if (el.closest('script, style, noscript, textarea, input, select, option')) return true
      if (el.isContentEditable) return true
      if (el.closest('nav, aside')) return true
      return false
    }

    function clearMarks () {
      for (const mark of document.querySelectorAll(`mark[${MARK_ATTR}]`)) {
        const parent = mark.parentNode
        if (!parent) continue
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark)
        parent.normalize()
      }
    }

    /** 按区间在单个文本节点内切段并包 <mark>；marks 按出现顺序累积。 */
    function markRanges (node, ranges, marks) {
      let rest = node
      let consumed = 0
      for (const [start, end] of ranges) {
        if (end <= consumed) continue
        const localStart = Math.max(0, start - consumed)
        const localEnd = end - consumed
        if (localStart > 0) rest = rest.splitText(localStart)
        const after = rest.splitText(localEnd - localStart)
        const mark = document.createElement('mark')
        mark.setAttribute(MARK_ATTR, '')
        mark.style.cssText = 'background:transparent;color:inherit;text-decoration:underline;text-decoration-color:var(--dsw-alias-warning,#c8862a);text-underline-offset:2px'
        rest.parentNode.insertBefore(mark, rest)
        mark.appendChild(rest)
        marks.push(mark)
        rest = after
        consumed = end
      }
    }

    function collectNodes (root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode (node) {
          if (!node.nodeValue || node.nodeValue.trim() === '') return NodeFilter.FILTER_REJECT
          if (isSkipped(node.parentElement)) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      })
      const nodes = []
      while (walker.nextNode()) nodes.push(walker.currentNode)
      return nodes
    }

    function runSearch (query, useRegex) {
      if (disposed) return
      clearMarks()
      if (!query) {
        setState({ count: 0, active: 0, badRegex: null })
        return
      }
      const marks = []
      let failure = null
      for (const root of searchRoots()) {
        for (const node of collectNodes(root)) {
          if (!node.nodeValue || !node.parentNode) continue
          const budget = MAX_MARKS - marks.length
          if (budget <= 0) break
          const result = findRanges(node.nodeValue, query, useRegex, budget)
          if (!result.ok) {
            failure = result.error
            break
          }
          if (result.ranges.length > 0) markRanges(node, result.ranges, marks)
        }
        if (failure !== null || marks.length >= MAX_MARKS) break
      }
      if (failure !== null) {
        clearMarks()
        setState({ count: 0, active: 0, badRegex: failure })
        return
      }
      setState({ count: marks.length, active: 0, badRegex: null })
      if (marks.length > 0) activate(0)
    }

    /** 高亮第 index 个命中并滚到视野中央；返回实际索引。 */
    function activate (index) {
      const marks = [...document.querySelectorAll(`mark[${MARK_ATTR}]`)]
      if (marks.length === 0) {
        setState({ active: 0 })
        return 0
      }
      const next = ((index % marks.length) + marks.length) % marks.length
      for (const mark of marks) {
        mark.removeAttribute(ACTIVE_ATTR)
        mark.style.outline = ''
        mark.style.borderRadius = ''
      }
      const current = marks[next]
      current.setAttribute(ACTIVE_ATTR, '')
      current.style.outline = '2px solid var(--dsw-alias-accent,#4f7cff)'
      current.style.borderRadius = '2px'
      if (typeof current.scrollIntoView === 'function') current.scrollIntoView({ block: 'center' })
      setState({ active: next })
      return next
    }

    function close () {
      clearMarks()
      setState({ open: false, count: 0, active: 0, badRegex: null })
    }

    function schedule () {
      if (debounce !== null) clearTimeout(debounce)
      debounce = setTimeout(() => {
        debounce = null
        runSearch(state.query, state.regex)
      }, DEBOUNCE_MS)
    }

    function setQuery (query) {
      setState({ open: true, query })
      schedule()
    }

    function toggleRegex () {
      const next = !state.regex
      writeRegexPref(next)
      setState({ regex: next, badRegex: null })
      if (state.query) runSearch(state.query, next)
    }

    // ── 组件 ────────────────────────────────────────────────────────────────
    const BAR_STYLE = {
      position: 'fixed', top: '64px', left: '50%', transform: 'translateX(-50%)',
      zIndex: 60, display: 'grid', gap: '6px',
      padding: '8px 10px', borderRadius: '10px',
      maxWidth: 'calc(100vw - 32px)',
      border: '1px solid var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      background: 'var(--dsw-alias-surface-raised, #1b1b1f)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
      color: 'var(--dsw-alias-text-primary, inherit)',
    }
    const ROW_STYLE = { display: 'flex', alignItems: 'center', gap: '6px' }
    const INPUT_STYLE = {
      width: '230px', padding: '4px 7px', fontSize: '13px',
      border: '1px solid var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      borderRadius: '6px', background: 'transparent',
      color: 'var(--dsw-alias-text-primary, inherit)',
    }
    const COUNT_STYLE = {
      minWidth: '48px', textAlign: 'center', fontSize: '12px',
      color: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
    }
    const BUTTON_STYLE = {
      border: 0, background: 'transparent', cursor: 'pointer',
      color: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
      fontSize: '13px', lineHeight: 1, padding: '2px 5px',
    }
    const CLOSE_STYLE = { ...BUTTON_STYLE, fontSize: '16px', padding: '0 6px' }
    const REGEX_STYLE = (on) => ({
      ...BUTTON_STYLE,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '12px', padding: '3px 6px', borderRadius: '5px',
      border: '1px solid ' + (on ? 'var(--dsw-alias-accent, #4f7cff)' : 'transparent'),
      color: on ? 'var(--dsw-alias-accent, #4f7cff)' : 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
    })
    const ERROR_STYLE = {
      fontSize: '12px', color: 'var(--dsw-alias-danger, #e5534b)',
      maxWidth: '430px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    }

    function FindBar () {
      const [snap, setSnap] = useState(state)
      const input = useRef(null)

      useEffect(() => {
        listeners.add(setSnap)
        setSnap(state)
        return () => { listeners.delete(setSnap) }
      }, [])

      useEffect(() => {
        if (snap.open && input.current) {
          input.current.focus()
          input.current.select()
        }
      }, [snap.open])

      if (!snap.open) return null
      const countText = snap.query === ''
        ? ''
        : snap.count === 0 ? translate('find.none') : `${snap.active + 1} / ${snap.count}`

      return h('div', {
        'data-comfort-find-bar': '',
        role: 'search',
        style: BAR_STYLE,
      },
        h('div', { style: ROW_STYLE },
          h('input', {
            ref: input,
            type: 'text',
            value: snap.query,
            placeholder: translate(snap.regex ? 'find.regexPlaceholder' : 'find.placeholder'),
            'aria-label': translate(snap.regex ? 'find.regexPlaceholder' : 'find.placeholder'),
            spellCheck: false,
            style: INPUT_STYLE,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                close()
              }
            },
          }),
          h('button', {
            type: 'button',
            style: REGEX_STYLE(snap.regex),
            title: translate('find.regexOn'),
            'aria-label': translate('find.regex'),
            'aria-pressed': snap.regex ? 'true' : 'false',
            onClick: () => toggleRegex(),
          }, '.*'),
          h('span', { style: COUNT_STYLE, 'aria-live': 'polite' }, countText),
          h('button', {
            type: 'button',
            style: BUTTON_STYLE,
            title: translate('find.prev'),
            'aria-label': translate('find.prev'),
            onClick: () => activate(state.active - 1),
          }, '↑'),
          h('button', {
            type: 'button',
            style: BUTTON_STYLE,
            title: translate('find.next'),
            'aria-label': translate('find.next'),
            onClick: () => activate(state.active + 1),
          }, '↓'),
          h('button', {
            type: 'button',
            style: CLOSE_STYLE,
            title: translate('find.close'),
            'aria-label': translate('find.close'),
            onClick: () => close(),
          }, '×'),
        ),
        snap.badRegex
          ? h('div', { role: 'alert', style: ERROR_STYLE }, translate('find.badRegex', { error: snap.badRegex }))
          : null,
      )
    }

    // ── 挂载 ────────────────────────────────────────────────────────────────
    /**
     * 注册查找条与全局快捷键。返回 disposer；重复调用会叠加监听，调用方保证只调一次。
     * @param {object} ctx - 插件客户端根上下文
     * @param {object} deps - 主模块传入的 { h, S, C, t, featureOn }
     */
    function mount (ctx, deps) {
      translate = deps.t
      disposed = false

      const onKeyDown = (event) => {
        try {
          if (disposed) return
          if (!deps.featureOn('find')) return
          const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
          const mod = event.ctrlKey || event.metaKey
          if (mod && !event.altKey && key === 'f') {
            // 非会话页且未打开时不接管：让宿主/浏览器的原生查找继续工作
            if (!hasConversation() && !state.open) return
            event.preventDefault()
            // Ctrl+F 作为开关：打开时再按一次关闭
            if (state.open) close()
            else setState({ open: true })
            return
          }
          if (!state.open) return
          if (key === 'escape') {
            event.preventDefault()
            close()
            return
          }
          if (key === 'enter') {
            event.preventDefault()
            if (state.count > 0) activate(state.active + (event.shiftKey ? -1 : 1))
            return
          }
          if (key === 'f3') {
            event.preventDefault()
            if (state.count > 0) activate(state.active + (event.shiftKey ? -1 : 1))
          }
        } catch (error) {
          console.warn(LOG, '键盘处理失败：', error)
        }
      }

      document.addEventListener('keydown', onKeyDown, true)
      const disposeBar = ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'dsh-comfort-find', order: 40, locale: NS, label: () => translate('find.nav') },
        FindBar,
      ))

      return () => {
        disposed = true
        if (debounce !== null) {
          clearTimeout(debounce)
          debounce = null
        }
        document.removeEventListener('keydown', onKeyDown, true)
        try { disposeBar() } catch { /* 已卸载 */ }
        close()
      }
    }

    return { mount }
  },
})
