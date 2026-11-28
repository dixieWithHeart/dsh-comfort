/* global NodeFilter, getComputedStyle, Event */
// dsh-comfort 的包内动态 chunk：会话内查找。
//
// 由主模块 `require.async('./client.find.js')` 加载（宿主 CLIENT_CHUNK 校验
// `client.<name>.js`）。约定：
//   · 注册形式 `{ id, chunk, factory }`，id 与包名一致；
//   · 只导出 `mount(ctx, deps)`，所有注册在 mount 内完成并返回 disposer；
//   · 不 require 任何相对路径或 Harness 客户端包，只用主模块传进来的 h / 样式 / 文案。
//
// 搜索是纯 DOM：TreeWalker 收集文本节点 → splitText 切段 → 包 <mark>。
// 匹配三个维度可叠加：字面量 / 正则（`g` 或 `gi`）、大小写敏感、全词（只认 ASCII 词边界）。
// 写错的正则就地报错，不清空已有结果之外的区域。
// 流式输出与 React 重渲染会擦掉高亮：跳转时发现高亮消失即按当前查询重扫一次。
// 折叠块：宿主用 `hidden="until-found"` 遮住折叠正文，并对 `beforematch` 展开该块
// （dsh-client-ui-chat 的 searchable-hidden.ts）。命中落在这类块里时，跳转先由外到内
// 逐层请求展开，等动画落定再滚动；失败时给一次性提示与控制台诊断。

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
    /** 宿主展开折叠块的动画（fade 70ms + collapse 110ms）之后再看几何。 */
    const EXPAND_SETTLE_MS = 180
    /** 逐层展开上限：整轮 → 分组 → 行；超过就放弃并给诊断。 */
    const MAX_EXPAND_LAYERS = 4
    /** 结果列表条数与上下文长度的兜底值；实际值由设置页调整，宿主侧再校验一次范围。 */
    const DEFAULT_LIST_LIMIT = 100
    const DEFAULT_CONTEXT_CHARS = 50
    const LIST_LIMIT_RANGE = { min: 20, max: 500 }
    const CONTEXT_CHARS_RANGE = { min: 20, max: 200 }
    /** 角色过滤的展示顺序；取值与 roleOf 的返回一致。 */
    const ROLE_FILTERS = ['all', 'user', 'assistant', 'reasoning', 'tool']

    /** 主模块注入的配置读取器；未注入时一律用兜底值（chunk 可独立加载）。 */
    let readSetting = (key, fallback) => fallback
    /** 功能开关读取器；未注入时视为开启，避免 chunk 被单独加载时按键直接抛错。 */
    let featureOn = () => true

    function clampInt (value, fallback, range) {
      const number = Number(value)
      if (!Number.isInteger(number)) return fallback
      return Math.min(range.max, Math.max(range.min, number))
    }

    /** 结果列表条数：设置页可调，越界夹回范围。 */
    function listLimit () {
      return clampInt(readSetting('findListLimit', DEFAULT_LIST_LIMIT), DEFAULT_LIST_LIMIT, LIST_LIMIT_RANGE)
    }

    /** 每条命中上下文前后保留的字数。 */
    function contextChars () {
      return clampInt(readSetting('findContextChars', DEFAULT_CONTEXT_CHARS), DEFAULT_CONTEXT_CHARS, CONTEXT_CHARS_RANGE)
    }

    /** 是否渲染结果列表（关掉只保留计数与上下跳转）。 */
    function listEnabled () {
      return readSetting('findList', true) !== false
    }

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

    let state = {
      open: false,
      query: '',
      count: 0,
      active: 0,
      regex: readRegexPref(),
      badRegex: null,
      notice: '',
      /** 大小写敏感与全词匹配只在本会话内有效，不落盘。 */
      caseSensitive: false,
      wholeWord: false,
      /** 角色过滤：all / user / assistant / reasoning / tool。 */
      roleFilter: 'all',
      /** 结果条目的展示快照（最多 LIST_LIMIT 条），与 mark 顺序按 index 对齐。 */
      entries: [],
    }
    const listeners = new Set()
    const emit = () => { for (const fn of listeners) fn(state) }
    const setState = (patch) => { state = { ...state, ...patch }; emit() }
    /** 卸载后置位：防抖回调与异步搜索不得再碰已移除的 DOM。 */
    let disposed = false

    /** 由 mount 注入的主模块文案函数。 */
    let translate = (key) => key
    /** 输入防抖定时器。 */
    let debounce = null
    /** 折叠块展开后的等待；关查找、重扫、连续跳转都要取消。 */
    let expandWait = null
    /** 一次性提示（展开失败）的清除定时器。 */
    let noticeTimer = null
    /** 跳转诊断每次搜索只打印一次，避免反复失败时刷屏。 */
    let diagnosedJump = false

    // ── 匹配：字面量与正则 ──────────────────────────────────────────────────
    /** ASCII 词字符；中文不参与全词判断（中文没有词边界，强行加会搜不到）。 */
    const WORD_CHAR = /[A-Za-z0-9_$]/

    /** 全词匹配：紧邻 ASCII 词字符的命中不算。 */
    function wordBoundary (text, start, end) {
      const before = text[start - 1]
      const after = text[end]
      const leftBlocked = before !== undefined && WORD_CHAR.test(before)
      const rightBlocked = after !== undefined && WORD_CHAR.test(after)
      return !leftBlocked && !rightBlocked
    }

    /**
     * 返回一个文本节点内全部命中的 [start, end) 区间。
     * 正则模式用 `g`（大小写敏感时）或 `gi`；零宽匹配跳过以免死循环。
     * @param {{ caseSensitive?: boolean, wholeWord?: boolean }} options
     * @returns {{ ok: boolean, ranges: Array<[number, number]>, error?: string }}
     */
    function findRanges (text, query, useRegex, budget = MAX_MARKS, options = {}) {
      const ranges = []
      if (query === '' || budget <= 0) return { ok: true, ranges }
      const caseSensitive = options.caseSensitive === true
      const wholeWord = options.wholeWord === true
      if (useRegex) {
        let re
        try {
          re = new RegExp(query, caseSensitive ? 'g' : 'gi')
        } catch (error) {
          return { ok: false, ranges, error: error && error.message ? error.message : String(error) }
        }
        let match
        while ((match = re.exec(text)) !== null) {
          if (match[0].length === 0) {
            re.lastIndex += 1
            continue
          }
          const start = match.index
          const end = start + match[0].length
          if (wholeWord && !wordBoundary(text, start, end)) continue
          ranges.push([start, end])
          if (ranges.length >= budget) break
        }
        return { ok: true, ranges }
      }
      const haystack = caseSensitive ? text : text.toLowerCase()
      const needle = caseSensitive ? query : query.toLowerCase()
      let from = 0
      while (ranges.length < budget) {
        const at = haystack.indexOf(needle, from)
        if (at === -1) break
        const end = at + needle.length
        if (!wholeWord || wordBoundary(text, at, end)) ranges.push([at, end])
        from = end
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

    /**
     * 命中所在的语义角色。思维链优先判断：它渲染在 assistant-step 内，
     * 靠 `[data-variant="think"]`（宿主 ReasoningRow 的根）区分。
     * @returns {'user' | 'assistant' | 'reasoning' | 'tool' | 'other'}
     */
    function roleOf (el) {
      if (el === null || typeof el.closest !== 'function') return 'other'
      if (el.closest('[data-variant="think"]') !== null) return 'reasoning'
      const flow = el.closest('[data-chat-flow-kind]')
      const kind = flow === null ? '' : flow.getAttribute('data-chat-flow-kind') || ''
      if (kind === 'user') return 'user'
      if (kind === 'assistant-step') return 'assistant'
      if (kind === 'tool-call') return 'tool'
      return 'other'
    }

    function roleAllowed (el) {
      return state.roleFilter === 'all' || roleOf(el) === state.roleFilter
    }

    /** 不可搜的区域：查找条自身、表单控件、可编辑区、脚本样式、侧栏导航、不可展开的隐藏内容。 */
    function isSkipped (el) {
      if (!el || typeof el.closest !== 'function') return true
      if (el.closest(`[${BAR_ATTR}]`)) return true
      if (el.closest('script, style, noscript, textarea, input, select, option')) return true
      if (el.isContentEditable) return true
      if (el.closest('nav, aside')) return true
      if (el.closest('[aria-hidden="true"]')) return true
      if (!roleAllowed(el)) return true
      // 折叠块：宿主用 `hidden="until-found"` 遮住折叠正文，并对 `beforematch` 展开它。
      // 这类内容纳入搜索，跳转时逐层展开；其它 hidden 值不是宿主折叠机制，仍然跳过。
      if (hiddenStateOf(el) === 'blocked') return true
      return false
    }

    /**
     * 文本所在的隐藏层级。
     * @returns {'none' | 'expandable' | 'blocked'} expandable 表示只被可展开的折叠块遮住。
     */
    function hiddenStateOf (el) {
      let node = el
      let expandable = false
      while (node !== null && node !== document.body) {
        if (typeof node.getAttribute === 'function') {
          const value = node.getAttribute('hidden')
          if (value !== null) {
            if (value !== 'until-found') return 'blocked'
            expandable = true
          }
        }
        node = node.parentElement
      }
      return expandable ? 'expandable' : 'none'
    }

    /**
     * 由内向外收集折叠层，返回最外层在前：可见性从外到内，先展开外层再逐层向内。
     * @returns {Element[]} 仍带 `hidden="until-found"` 的祖先。
     */
    function foldLayersOf (el) {
      const layers = []
      let node = el.parentElement
      while (node !== null && node !== document.body) {
        if (typeof node.getAttribute === 'function' && node.getAttribute('hidden') === 'until-found') layers.push(node)
        node = node.parentElement
      }
      return layers.reverse()
    }

    /**
     * 请宿主展开一层折叠块。宿主在块元素上监听 `beforematch`（searchable-hidden.ts），
     * 收到后把自己的展开状态置为开——比点控件稳，不依赖按钮选择器。
     */
    function requestExpand (layer) {
      try {
        layer.dispatchEvent(new Event('beforematch', { bubbles: false, cancelable: true }))
      } catch (error) {
        console.warn(LOG, '折叠块展开请求失败：', error)
      }
    }

    function clearMarks () {
      for (const mark of document.querySelectorAll(`mark[${MARK_ATTR}]`)) {
        const parent = mark.parentNode
        if (!parent) continue
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark)
        parent.normalize()
      }
    }

    /** 按区间在单个文本节点内切段并包 <mark>；marks 与 entries 按出现顺序同步累积。 */
    function markRanges (node, ranges, marks, entries, span) {
      const host = node.parentElement
      const role = roleOf(host)
      const turnHost = host === null ? null : host.closest('[data-chat-turn]')
      const turn = turnHost === null ? '' : turnHost.getAttribute('data-chat-turn') || ''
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
        // 切分后的结构固定是 [前文][mark[命中]][后文]：上下文直接取两侧兄弟文本节点。
        const beforeNode = mark.previousSibling
        const afterNode = mark.nextSibling
        entries.push({
          index: entries.length,
          before: beforeNode !== null && typeof beforeNode.nodeValue === 'string'
            ? beforeNode.nodeValue.slice(-span)
            : '',
          text: mark.textContent || '',
          after: afterNode !== null && typeof afterNode.nodeValue === 'string'
            ? afterNode.nodeValue.slice(0, span)
            : '',
          role,
          turn,
        })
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

    function runSearch (query, useRegex, activateFirst = true) {
      if (disposed) return
      cancelExpand()
      clearMarks()
      diagnosedJump = false
      if (!query) {
        setState({ count: 0, active: 0, badRegex: null, entries: [] })
        return
      }
      const marks = []
      const entries = []
      // 上下文长度按次读取：逐节点读设置会让长会话产生上千次 clampInt
      const span = contextChars()
      let failure = null
      for (const root of searchRoots()) {
        for (const node of collectNodes(root)) {
          if (!node.nodeValue || !node.parentNode) continue
          const budget = MAX_MARKS - marks.length
          if (budget <= 0) break
          const result = findRanges(node.nodeValue, query, useRegex, budget, {
            caseSensitive: state.caseSensitive,
            wholeWord: state.wholeWord,
          })
          if (!result.ok) {
            failure = result.error
            break
          }
          if (result.ranges.length > 0) {
            // 单个节点切分失败（宿主并发改文本导致 offset 越界）不该拖垮整次搜索：
            // 跳过它继续，最坏是这一处没有高亮，而不是半成品高亮 + 状态不更新。
            try {
              markRanges(node, result.ranges, marks, entries, span)
            } catch (error) {
              console.warn(LOG, '高亮切分失败，跳过该节点：', error)
            }
          }
        }
        if (failure !== null || marks.length >= MAX_MARKS) break
      }
      if (failure !== null) {
        clearMarks()
        setState({ count: 0, active: 0, badRegex: failure, entries: [] })
        return
      }
      setState({
        count: marks.length,
        active: 0,
        badRegex: null,
        // 列表关着时不把条目塞进 state：它们只服务于列表渲染
        entries: listEnabled() ? entries.slice(0, listLimit()) : [],
      })
      if (marks.length > 0 && activateFirst) activate(0)
    }

    /** 跳转失败时打印一次现场：命中在哪个层级、藏在哪种折叠里、展开试了几层。 */
    function diagnoseJump (mark, rect, extra = {}) {
      if (diagnosedJump) return
      diagnosedJump = true
      const chain = []
      let node = mark
      for (let depth = 0; depth < 10 && node !== null; depth += 1) {
        const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '?'
        const turn = typeof node.getAttribute === 'function' ? node.getAttribute('data-chat-turn') : null
        chain.push(turn === null ? tag : `${tag}[turn=${turn}]`)
        node = node.parentElement
      }
      console.info(LOG, '跳转诊断', {
        rect: { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) },
        chain: chain.join(' < '),
        marks: document.querySelectorAll(`mark[${MARK_ATTR}]`).length,
        hiddenState: hiddenStateOf(mark),
        foldLayers: foldLayersOf(mark).length,
        ...extra,
      })
    }

    /**
     * 把命中滚到最近的可滚动容器中央。
     * `scrollIntoView` 会滚动所有可滚动祖先（可能连页面一起动），
     * 这里只动消息流自己的滚动容器，位置也按容器坐标算。
     */
    function scrollMarkIntoView (mark) {
      const rect = mark.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        diagnoseJump(mark, rect)
        return
      }
      let container = mark.parentElement
      while (container !== null && container !== document.body) {
        const style = getComputedStyle(container)
        const scrollable = style.overflowY === 'auto' || style.overflowY === 'scroll'
        if (scrollable && container.scrollHeight > container.clientHeight + 1) break
        container = container.parentElement
      }
      if (container !== null && container !== document.body) {
        const box = container.getBoundingClientRect()
        const delta = rect.top - box.top - (container.clientHeight - rect.height) / 2
        container.scrollTop += delta
        return
      }
      if (typeof mark.scrollIntoView === 'function') mark.scrollIntoView({ block: 'center' })
    }

    function currentMarks () {
      return [...document.querySelectorAll(`mark[${MARK_ATTR}]`)]
    }

    function highlightMark (mark) {
      mark.setAttribute(ACTIVE_ATTR, '')
      mark.style.outline = '2px solid var(--dsw-alias-accent,#4f7cff)'
      mark.style.borderRadius = '2px'
    }

    function clearHighlight () {
      for (const mark of currentMarks()) {
        mark.removeAttribute(ACTIVE_ATTR)
        mark.style.outline = ''
        mark.style.borderRadius = ''
      }
    }

    /**
     * 展开后重新找目标：宿主重渲染可能替换节点。原位还在就继续用它；
     * 否则按索引取，索引处文本不符时找第一个同文本的标记。
     */
    function recoverMark (mark, index, expected) {
      if (document.contains(mark)) return mark
      const marks = currentMarks()
      if (marks.length === 0) return null
      const candidate = marks[Math.min(index, marks.length - 1)]
      if (candidate !== undefined && (candidate.textContent || '') === expected) return candidate
      return marks.find(item => (item.textContent || '') === expected) ?? candidate ?? null
    }

    function cancelExpand () {
      if (expandWait !== null) {
        clearTimeout(expandWait)
        expandWait = null
      }
    }

    /** 一次性提示：2.5 秒后自动清除，连续触发只保留最新的一条。 */
    function setNotice (text) {
      if (!text) return
      if (noticeTimer !== null) clearTimeout(noticeTimer)
      setState({ notice: text })
      noticeTimer = setTimeout(() => {
        noticeTimer = null
        if (!disposed) setState({ notice: '' })
      }, 2500)
    }

    /**
     * 把命中带到眼前：藏在折叠块里就先由外到内逐层展开，每层等动画落定再复查。
     * @param {Element} mark - 当前高亮的标记。
     * @param {number} index - 在命中序列里的位置，展开后用于找回。
     * @param {number} attempt - 已展开的层数。
     */
    function jumpTo (mark, index, attempt = 0) {
      if (disposed) return
      const layers = foldLayersOf(mark)
      if (layers.length === 0) {
        scrollMarkIntoView(mark)
        return
      }
      if (attempt >= MAX_EXPAND_LAYERS) {
        diagnoseJump(mark, mark.getBoundingClientRect(), { expand: 'timeout', requested: attempt })
        setNotice(translate('find.expandFailed'))
        return
      }
      const expected = mark.textContent || ''
      cancelExpand()
      requestExpand(layers[0])
      expandWait = setTimeout(() => {
        expandWait = null
        if (disposed) return
        const target = recoverMark(mark, index, expected)
        if (target === null) {
          setNotice(translate('find.expandFailed'))
          return
        }
        highlightMark(target)
        jumpTo(target, index, attempt + 1)
      }, EXPAND_SETTLE_MS)
    }

    /** 高亮第 index 个命中并带到视野里（折叠块先展开）；返回实际索引。 */
    function activate (index) {
      cancelExpand()
      let marks = currentMarks()
      if (marks.length === 0 && state.query !== '') {
        // 流式输出 / React 重渲染把高亮擦掉了：按当前查询重扫一次再跳
        runSearch(state.query, state.regex, false)
        marks = currentMarks()
      }
      if (marks.length === 0) {
        setState({ active: 0 })
        return 0
      }
      const next = ((index % marks.length) + marks.length) % marks.length
      clearHighlight()
      const current = marks[next]
      highlightMark(current)
      setState({ active: next, count: marks.length })
      revealItem(next)
      jumpTo(current, next)
      return next
    }

    function close () {
      cancelExpand()
      // 防抖未到点就关闭时，回调仍会跑：它会在没有查找条的情况下给消息流插高亮
      if (debounce !== null) {
        clearTimeout(debounce)
        debounce = null
      }
      if (noticeTimer !== null) {
        clearTimeout(noticeTimer)
        noticeTimer = null
      }
      clearMarks()
      // entries 必须一起清：只清 count 会让「重开后计数 0、列表却还在」自相矛盾
      setState({ open: false, count: 0, active: 0, badRegex: null, notice: '', entries: [] })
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

    /** 角色过滤：改的是搜索范围（重新扫描），不是已有结果的显示过滤。 */
    function setRole (role) {
      if (state.roleFilter === role) return
      setState({ roleFilter: role })
      if (state.query) runSearch(state.query, state.regex)
    }

    function toggleCase () {
      setState({ caseSensitive: !state.caseSensitive })
      if (state.query) runSearch(state.query, state.regex)
    }

    function toggleWholeWord () {
      setState({ wholeWord: !state.wholeWord })
      if (state.query) runSearch(state.query, state.regex)
    }

    /** 让结果列表里的激活项进入可视区（block:nearest 不带动整页滚动）。 */
    function revealItem (index) {
      requestAnimationFrame(() => {
        if (disposed) return
        const item = document.querySelector(`[data-comfort-find-item="${index}"]`)
        if (item !== null && typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'nearest' })
      })
    }

    // ── 组件 ────────────────────────────────────────────────────────────────
    /** 固定宽度：列表上下文长短、计数位数变化时，条不跟着变宽，居中位置也不左右跳。 */
    const BAR_WIDTH = 'min(620px, calc(100vw - 32px))'
    const BAR_STYLE = {
      position: 'fixed', top: '64px', left: '50%', transform: 'translateX(-50%)',
      width: BAR_WIDTH, boxSizing: 'border-box',
      zIndex: 60, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '6px',
      padding: '8px 10px', borderRadius: '10px',
      border: '1px solid var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      background: 'var(--dsw-alias-surface-raised, #1b1b1f)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
      color: 'var(--dsw-alias-text-primary, inherit)',
    }
    const ROW_STYLE = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }
    const INPUT_STYLE = {
      flex: '1 1 auto', minWidth: 0, padding: '4px 7px', fontSize: '13px',
      border: '1px solid var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      borderRadius: '6px', background: 'transparent',
      color: 'var(--dsw-alias-text-primary, inherit)',
    }
    const COUNT_STYLE = {
      width: '68px', flexShrink: 0, textAlign: 'center', fontSize: '12px',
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
    const NOTICE_STYLE = {
      fontSize: '12px', color: 'var(--dsw-alias-warning, #c8862a)',
      maxWidth: '430px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    }
    const FILTER_ROW_STYLE = { ...ROW_STYLE, flexWrap: 'wrap', gap: '4px' }
    const CHIP_STYLE = (on) => ({
      border: '1px solid ' + (on ? 'var(--dsw-alias-accent, #4f7cff)' : 'transparent'),
      background: 'transparent',
      color: on ? 'var(--dsw-alias-accent, #4f7cff)' : 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
      fontSize: '11px', lineHeight: 1, padding: '3px 6px', borderRadius: '999px', cursor: 'pointer',
    })
    const LIST_STYLE = {
      display: 'grid', gap: '2px', maxHeight: '240px', overflowY: 'auto', minWidth: 0,
      // 滚动条出现/消失会改变可用宽度，让整列内容跟着左右挪；预留槽位消除这种跳动。
      scrollbarGutter: 'stable',
      borderTop: '1px solid var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      paddingTop: '6px',
    }
    const LIST_MORE_STYLE = {
      padding: '4px 6px', fontSize: '11px',
      color: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
    }
    const ITEM_STYLE = {
      // 前两列固定宽度：角色徽标与回合号长短不同时，摘要起点不会左右跳。
      display: 'grid', gridTemplateColumns: '52px 64px minmax(0, 1fr)', alignItems: 'baseline', gap: '6px',
      padding: '3px 6px', borderRadius: '6px', cursor: 'pointer',
      background: 'transparent', border: '0', textAlign: 'left', width: '100%',
      color: 'var(--dsw-alias-text-primary, inherit)', fontSize: '12px', lineHeight: '1.35',
    }
    const ITEM_ACTIVE_STYLE = {
      background: 'var(--dsw-alias-surface-hover, rgba(130,130,140,0.14))',
      outline: '1px solid var(--dsw-alias-accent, #4f7cff)',
    }
    const BADGE_STYLE = {
      justifySelf: 'start', overflow: 'hidden', textOverflow: 'ellipsis',
      fontSize: '10px', lineHeight: 1, padding: '2px 4px', borderRadius: '4px',
      color: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
      background: 'var(--dsw-alias-surface-hover, rgba(130,130,140,0.14))',
      whiteSpace: 'nowrap',
    }
    const TURN_STYLE = {
      justifySelf: 'start', overflow: 'hidden', textOverflow: 'ellipsis',
      fontSize: '10px', whiteSpace: 'nowrap',
      color: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
    }
    const SNIPPET_STYLE = {
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
    }
    const HIT_STYLE = {
      color: 'var(--dsw-alias-warning, #c8862a)', fontWeight: 600,
      background: 'var(--dsw-alias-surface-hover, rgba(130,130,140,0.14))', borderRadius: '2px',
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
      const items = snap.entries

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
        h('div', { style: FILTER_ROW_STYLE },
          ...ROLE_FILTERS.map((role) => h('button', {
            type: 'button',
            key: role,
            style: CHIP_STYLE(snap.roleFilter === role),
            title: translate(`find.role.${role}`),
            'aria-label': translate(`find.role.${role}`),
            'aria-pressed': snap.roleFilter === role ? 'true' : 'false',
            onClick: () => setRole(role),
          }, translate(`find.filter.${role}`))),
          h('span', { style: { flex: '1 1 0', minWidth: 0 } }),
          h('button', {
            type: 'button',
            style: CHIP_STYLE(snap.caseSensitive),
            title: translate('find.caseSensitive'),
            'aria-label': translate('find.caseSensitive'),
            'aria-pressed': snap.caseSensitive ? 'true' : 'false',
            onClick: () => toggleCase(),
          }, translate('find.caseSensitiveLabel')),
          h('button', {
            type: 'button',
            style: CHIP_STYLE(snap.wholeWord),
            title: translate('find.wholeWord'),
            'aria-label': translate('find.wholeWord'),
            'aria-pressed': snap.wholeWord ? 'true' : 'false',
            onClick: () => toggleWholeWord(),
          }, translate('find.wholeWordLabel')),
        ),
        items.length === 0 || !listEnabled() ? null : h('div', { style: LIST_STYLE, role: 'list' },
          ...items.map((entry) => h('button', {
            type: 'button',
            key: entry.index,
            role: 'listitem',
            'data-comfort-find-item': entry.index,
            'aria-current': entry.index === snap.active ? 'true' : undefined,
            style: entry.index === snap.active ? { ...ITEM_STYLE, ...ITEM_ACTIVE_STYLE } : ITEM_STYLE,
            onClick: () => activate(entry.index),
          },
            h('span', { style: BADGE_STYLE }, translate(`find.role.${entry.role}`)),
            h('span', { style: TURN_STYLE }, entry.turn === '' ? '' : translate('find.turn', { turn: entry.turn })),
            h('span', { style: SNIPPET_STYLE },
              entry.before,
              h('span', { style: HIT_STYLE }, entry.text),
              entry.after,
            ),
          )),
          snap.count > items.length
            ? h('div', { style: LIST_MORE_STYLE }, translate('find.more', { count: snap.count - items.length }))
            : null,
          snap.active >= items.length
            ? h('div', { style: LIST_MORE_STYLE }, translate('find.outsideList', { index: snap.active + 1 }))
            : null,
        ),
        snap.badRegex
          ? h('div', { role: 'alert', style: ERROR_STYLE }, translate('find.badRegex', { error: snap.badRegex }))
          : (snap.notice
            ? h('div', { role: 'status', style: NOTICE_STYLE }, snap.notice)
            : null),
      )
    }

    // ── 挂载 ────────────────────────────────────────────────────────────────
    /**
     * 注册查找条与全局快捷键。返回 disposer；重复调用会叠加监听，调用方保证只调一次。
     * @param {object} ctx - 插件客户端根上下文
     * @param {object} deps - 主模块传入的 { t, featureOn, setting }
     */
    function mount (ctx, deps) {
      translate = deps.t
      if (typeof deps.setting === 'function') readSetting = deps.setting
      if (typeof deps.featureOn === 'function') featureOn = deps.featureOn
      disposed = false

      const onKeyDown = (event) => {
        try {
          if (disposed) return
          if (!featureOn('find')) return
          const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
          const mod = event.ctrlKey || event.metaKey
          // 只接管裸 Ctrl+F：Ctrl+Shift+F 留给宿主/浏览器的全局搜索一类快捷键
          if (mod && !event.altKey && !event.shiftKey && key === 'f') {
            // 非会话页且未打开时不接管：让宿主/浏览器的原生查找继续工作
            if (!hasConversation() && !state.open) return
            event.preventDefault()
            // Ctrl+F 作为开关：打开时再按一次关闭
            if (state.open) close()
            else {
              setState({ open: true })
              // 关闭时高亮已清掉；重开把上次查询的结果扫回来，否则计数会显示「无结果」
              if (state.query) schedule()
            }
            return
          }
          if (!state.open) return
          if (key === 'arrowdown' || key === 'arrowup') {
            // 输入框是单行，上下键没有光标用途；接管为结果列表导航。
            event.preventDefault()
            if (state.count > 0) activate(state.active + (key === 'arrowdown' ? 1 : -1))
            return
          }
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
        cancelExpand()
        if (noticeTimer !== null) {
          clearTimeout(noticeTimer)
          noticeTimer = null
        }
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
