/* global fetch */
// dsh-comfort 的包内动态 chunk：历史轮改动文件列表。
//
// 宿主 `workspaceChanges` 只把改动摘要存在内存，会话关闭或 DSH 重启后旧轮次的
// `/api/changes.summary` 返回 404，宿主的改动卡就空了。这个 chunk 在
// `conversation.chat.turnTail` 挂一个补偿组件（受设置页“历史轮改动文件”开关控制）：
//   1. 先取本轮最新 workspace/changes 的 seq（TurnLocation.data 的 deliverables），
//      宿主仍能提供摘要时不渲染，避免两张卡；
//   2. 宿主缺失时读取插件持久化的文件列表（`/api/dsh-comfort/changes`）；
//   3. 外观与 DOM 结构对齐宿主原生改动卡（ChangedFiles），没有 diff 预览。
//
// 约定同 client.rewind.js：只导出 mount，所有注册在 mount 内完成并返回 disposer。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.turn-changes.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const API = '/api/dsh-comfort'
    const LOG = '[dsh-comfort:changes]'
    const NS = 'comfort'
    const STYLE_ID = 'dsh-comfort-changes-style'
    /** 折叠前显示的条数，与宿主原生改动卡一致。 */
    const COLLAPSED_ROWS = 4
    const NUMBER = new Intl.NumberFormat('en-US')

    /** 插件路由结果缓存：滚动回同一轮时不重复请求。 */
    const cache = new Map()

    // ── 图标与原生样式素材（来源：@deepseek-ai/dsh-client-ui-primitives）────────────
    const FILE_BODY = 'M8.48924 28H19.5108C21.6479 28 22.7165 28 23.5594 27.6509C24.6833 27.1853 25.5762 26.2924 26.0417 25.1685C26.3909 24.3256 26.3909 23.257 26.3909 21.1199V8.79443C26.3909 8.32877 26.3909 8.09593 26.3471 7.87507C26.2887 7.58058 26.173 7.30042 26.0067 7.05048C25.882 6.86303 25.7177 6.69799 25.3893 6.36792L20.0611 1.01354C19.7304 0.681235 19.5651 0.515081 19.3769 0.38885C19.126 0.220541 18.8443 0.103463 18.5481 0.0443412C18.3259 0 18.0915 0 17.6226 0H8.48924C6.35209 0 5.28351 0 4.4406 0.349145C3.31672 0.814671 2.4238 1.70759 1.95828 2.83147C1.60913 3.67438 1.60913 4.74296 1.60913 6.88011V21.1199C1.60913 23.257 1.60913 24.3256 1.95828 25.1685C2.4238 26.2924 3.31672 27.1853 4.4406 27.6509C5.28351 28 6.35209 28 8.48924 28Z'
    const FILE_FOLD = 'M26.3909 7.37445L19.0525 0V3.77445C19.0525 4.89271 19.0525 5.45184 19.2352 5.89289C19.4788 6.48096 19.946 6.94818 20.5341 7.19176C20.9751 7.37445 21.5342 7.37445 22.6525 7.37445H26.3909Z'
    const LARGE_FILE_MARK_TRANSFORM = 'translate(14 16) scale(1.22) translate(-14 -16)'
    const CODE_MARKS = [
      'M10.0053 13.126L7.0236 16.3788C6.96052 16.4476 6.96052 16.5532 7.0236 16.622L10.0053 19.8748',
      'M17.9941 13.126L20.9759 16.3788C21.039 16.4476 21.039 16.5532 20.9759 16.622L17.9941 19.8748',
      'M15.2652 12.957L12.7344 20.0433',
    ]
    const MD_MARK = 'M8.7588 19.5V14.6H9.8998L11.9298 17.932H11.3278L13.3018 14.6H14.4428L14.4568 19.5H13.1828L13.1688 16.539H13.3858L11.9088 19.017H11.2928L9.7738 16.539H10.0398V19.5H8.7588ZM15.4375 19.5V14.6H17.7545C18.2958 14.6 18.7718 14.7003 19.1825 14.901C19.5932 15.1017 19.9128 15.384 20.1415 15.748C20.3748 16.112 20.4915 16.546 20.4915 17.05C20.4915 17.5493 20.3748 17.9833 20.1415 18.352C19.9128 18.716 19.5932 18.9983 19.1825 19.199C18.7718 19.3997 18.2958 19.5 17.7545 19.5H15.4375ZM16.8235 18.394H17.6985C17.9785 18.394 18.2212 18.3427 18.4265 18.24C18.6365 18.1327 18.7998 17.9787 18.9165 17.778C19.0332 17.5727 19.0915 17.33 19.0915 17.05C19.0915 16.7653 19.0332 16.5227 18.9165 16.322C18.7998 16.1213 18.6365 15.9697 18.4265 15.867C18.2212 15.7597 17.9785 15.706 17.6985 15.706H16.8235V18.394Z'
    const CHEVRON_DOWN = 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6'
    const CHEVRON_UP = 'M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10'

    /** 原生 ChangedFiles.module.css 的 1:1 拷贝（类名改为 dcc- 前缀）。 */
    const CSS = [
      '.dcc-card { --dchg-fill: var(--dsw-alias-card-fill, rgba(130,130,140,0.08)); --dchg-fill-hover: var(--dsw-alias-card-fill-hover, rgba(130,130,140,0.14)); display: flex; flex-direction: column; min-width: 0; margin-top: 4px; overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l2, rgba(130,130,140,0.28)); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, inherit); }',
      ".dcc-card[data-single='true'] { border-color: var(--dsw-alias-border-l1, rgba(130,130,140,0.2)); }",
      '.dcc-header { display: flex; align-items: center; gap: 10px; box-sizing: border-box; width: 100%; min-width: 0; height: 60px; margin: 0; padding: 8px 10px; border: 0; background: var(--dchg-fill); color: inherit; font: inherit; text-align: left; }',
      'button.dcc-header { cursor: pointer; transition: background-color 120ms ease; }',
      'button.dcc-header:focus-visible { background: var(--dchg-fill-hover); }',
      '@media (hover: hover) { button.dcc-header:hover:not(:disabled) { background: var(--dchg-fill-hover); } }',
      'button.dcc-header:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4f7cff)); }',
      'button.dcc-header:disabled { cursor: progress; }',
      '.dcc-tile { display: grid; flex: none; place-items: center; box-sizing: border-box; width: 40px; height: 40px; border: 0.5px solid var(--dsw-alias-border-l1, rgba(130,130,140,0.2)); border-radius: 10px; background: var(--dsw-alias-card-tile-fill, rgba(130,130,140,0.08)); }',
      '.dcc-titles { display: flex; flex: 1; flex-direction: column; min-width: 0; }',
      '.dcc-title { overflow: hidden; font-size: 13px; font-weight: 500; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }',
      '.dcc-stat { display: inline-flex; font-size: 10px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(140,140,150,1)); }',
      '.dcc-statCounts { display: inline-flex; gap: 6px; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }',
      '.dcc-previewHint { display: none; }',
      'button.dcc-header:focus-visible .dcc-statCounts { display: none; }',
      '@media (hover: hover) { button.dcc-header:hover .dcc-statCounts { display: none; } }',
      'button.dcc-header:focus-visible .dcc-previewHint { display: inline; }',
      '@media (hover: hover) { button.dcc-header:hover .dcc-previewHint { display: inline; } }',
      '.dcc-added { color: var(--dsw-alias-state-success-primary, #2f9e6b); }',
      '.dcc-deleted { color: var(--dsw-alias-state-error-primary, #e5534b); }',
      '.dcc-list { margin: 0; padding: 0; list-style: none; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(130,130,140,0.28)); }',
      '.dcc-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; box-sizing: border-box; width: 100%; min-width: 0; min-height: 24px; margin: 0; padding: 7px 18px 7px 14px; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary, rgba(140,140,150,1)); cursor: pointer; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 11px; line-height: 18px; text-align: left; }',
      '.dcc-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover, rgba(130,130,140,0.18)); }',
      '@media (hover: hover) { .dcc-row:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(130,130,140,0.18)); } }',
      '.dcc-row:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4f7cff)); }',
      '.dcc-row:disabled { cursor: progress; }',
      '.dcc-path { min-width: 0; overflow: hidden; font-family: var(--dsw-font-family, inherit); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }',
      '.dcc-counts { display: inline-flex; flex: none; gap: 6px; white-space: nowrap; color: var(--dsw-alias-label-tertiary, rgba(140,140,150,1)); }',
      '.dcc-toggle { display: inline-flex; align-items: center; justify-content: flex-start; gap: 4px; box-sizing: border-box; width: 100%; margin: 0; padding: 10px 18px 10px 14px; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary, rgba(140,140,150,1)); cursor: pointer; font: inherit; font-size: 12px; line-height: 18px; text-align: left; }',
      '@media (hover: hover) { .dcc-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(130,130,140,0.18)); } }',
      '.dcc-toggle svg { flex: none; width: 14px; height: 14px; }',
      '@media (pointer: coarse) { .dcc-row, .dcc-toggle { min-height: 44px; } }',
      '.dcc-icon { color: var(--dsw-static-deepseek-500, #4d6bfe); }',
    ].join('\n')

    function ensureStyle () {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
      if (typeof document.head === 'undefined' || typeof document.createElement !== 'function') return
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    function basename (path) {
      const text = typeof path === 'string' ? path : ''
      const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
      return index >= 0 ? text.slice(index + 1) : text
    }

    /** 相对路径按 cwd 还原成绝对路径（供右键默认应用打开使用，与宿主按钮同一套 DOM 契约）。 */
    function absolutePath (cwd, filePath) {
      if (typeof filePath !== 'string' || filePath === '') return ''
      if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(filePath)) return filePath
      if (typeof cwd !== 'string' || cwd === '') return ''
      const base = cwd.replace(/[\\/]+$/, '')
      const rel = filePath.replace(/^\.[\\/]+/, '')
      const sep = /^[A-Za-z]:/.test(base) || base.includes('\\') ? '\\' : '/'
      return base + sep + rel.replace(/[\\/]/g, sep)
    }

    function fileGlyph (size, markdown) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 28 28', fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': true, className: 'dcc-icon',
      },
        h('path', { d: FILE_BODY, fill: 'currentColor' }),
        h('path', { d: FILE_FOLD, fill: 'var(--dsw-static-neutral-00, #ffffff)', fillOpacity: 0.7 }),
        markdown
          ? h('g', { color: 'var(--dsw-static-neutral-00, #ffffff)', 'data-file-type-mark': '', transform: LARGE_FILE_MARK_TRANSFORM },
            h('path', { d: MD_MARK, fill: 'currentColor' }))
          : h('g', { color: 'var(--dsw-static-neutral-00, #ffffff)', 'data-file-type-mark': '' },
            ...CODE_MARKS.map((d, index) => h('path', { key: index, d, stroke: 'currentColor', strokeWidth: 1.35 }))),
      )
    }

    function glyphForPath (path, size) {
      const name = basename(path).toLowerCase()
      const dot = name.lastIndexOf('.')
      const ext = dot >= 0 ? name.slice(dot + 1) : ''
      const markdown = ext === 'md' || ext === 'mdx' || ext === 'markdown'
        || name === 'readme' || name === 'changelog' || name === 'contributing'
      return fileGlyph(size, markdown)
    }

    function chevron (up) {
      return h('svg', { width: 14, height: 14, viewBox: '1 1 14 14', fill: 'none', strokeWidth: 1, xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': true },
        h('path', { vectorEffect: 'non-scaling-stroke', d: up ? CHEVRON_UP : CHEVRON_DOWN, stroke: 'currentColor' }))
    }

    /**
     * 会话 id 的来源有两种（宿主直给 props.sessionId，或 session 作用域 slot 的 useSession）。
     * 不能在一个函数里先判 props.sessionId 再条件调用 useSession——Hook 的调用顺序必须稳定，
     * 所以用组件分流（TurnChangesTail 选择渲染 Core 或 WithSession）。
     */

    /** 宿主摘要可用时返回 true；404 / 网络失败都视为不可用。 */
    async function hostHasSummary (sessionId, seq) {
      try {
        const response = await fetch(
          `/api/changes.summary?sessionId=${encodeURIComponent(sessionId)}&seq=${seq}`,
          { cache: 'no-store' },
        )
        return response.ok
      } catch {
        return false
      }
    }

    /**
     * 读取插件持久化的本轮文件列表。query 可给 seq（workspace/changes 事件 seq）
     * 或 turn（回合号，0.3.0 的 turnTail 只稳定提供回合号）；拿不到返回 null。
     */
    async function loadEntry (sessionId, query) {
      const seq = Number.isInteger(query?.seq) ? query.seq : null
      const turn = Number.isInteger(query?.turn) ? query.turn : null
      const key = `${sessionId}:${seq ?? ''}:${turn ?? ''}`
      if (cache.has(key)) return cache.get(key)
      const params = [`sessionId=${encodeURIComponent(sessionId)}`]
      if (seq !== null) params.push(`seq=${seq}`)
      if (turn !== null) params.push(`turn=${turn}`)
      try {
        const response = await fetch(
          `${API}/changes?${params.join('&')}`,
          { cache: 'no-store' },
        )
        // 只缓存成功条目：404（记录还没落盘）与临时失败（401 / 5xx）不缓存，
        // 下次挂载还能重试，不会把一次失败固定成“永远没有”。
        if (!response.ok) return null
        const data = await response.json()
        const entry = data && data.ok && Array.isArray(data.files) && data.files.length > 0 ? data : null
        if (entry !== null) cache.set(key, entry)
        return entry
      } catch (error) {
        console.warn(LOG, 'load failed', error)
        return null
      }
    }

    /**
     * 本轮最新一条 workspace/changes 宣告的 seq。
     * 0.3.0 的 TurnTail owner 里 props.turn 是 TurnLocation；它携带的 deliverables 数据
     * 记录了宿主改动卡同款的 `changes.seq`。旧宿主 / 数据缺失时返回 null，退回按回合号查。
     */
    function changeSeqOf (turn) {
      try {
        const store = turn && typeof turn === 'object' ? turn.data : undefined
        const deliverables = store && typeof store.get === 'function' ? store.get('deliverables') : undefined
        const seq = deliverables && deliverables.changes ? deliverables.changes.seq : undefined
        return Number.isInteger(seq) ? seq : null
      } catch {
        return null
      }
    }

    function TurnChangesTailCore (props) {
      const sessionId = typeof props.resolvedSessionId === 'string' && props.resolvedSessionId !== ''
        ? props.resolvedSessionId
        : null
      const seq = props.seq
      // 0.3.0 的 turnTail props.turn 是 TurnLocation 对象；旧宿主可能是数字。
      // 直接塞进 data-turn 会把对象转成 [object Object]，这里只取数字。
      const turnNumber = Number.isInteger(props.turn)
        ? props.turn
        : (props.turn && Number.isInteger(props.turn.turn) ? props.turn.turn : null)
      const changeSeq = changeSeqOf(props.turn)
      const [entry, setEntry] = useState(null)
      const [hostOwns, setHostOwns] = useState(true)
      const [expanded, setExpanded] = useState(false)

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        if (changeSeq === null && turnNumber === null && !Number.isInteger(seq)) return undefined
        let alive = true
        setEntry(null)
        setHostOwns(true)
        ;(async () => {
          // 宿主仍有内存摘要时由宿主自己的改动卡显示，这里不重复渲染
          if (changeSeq !== null) {
            const hasHost = await hostHasSummary(sessionId, changeSeq)
            if (!alive || hasHost) return
          }
          let loaded = await loadEntry(sessionId, changeSeq !== null
            ? { seq: changeSeq }
            : (turnNumber !== null ? { turn: turnNumber } : { seq }))
          if (!alive) return
          // 旧宿主拿不到 deliverables 数据时按 turn 查到记录：再用记录自己的 seq 探一次宿主摘要
          if (loaded === null && changeSeq === null && turnNumber !== null && Number.isInteger(seq)) {
            loaded = await loadEntry(sessionId, { seq })
            if (!alive) return
          }
          if (!alive || loaded === null) return
          if (changeSeq === null) {
            const storedSeq = Number.isInteger(loaded.seq) ? loaded.seq : null
            if (storedSeq !== null) {
              const hasHost = await hostHasSummary(sessionId, storedSeq)
              if (!alive || hasHost) return
            }
          }
          if (!alive) return
          setHostOwns(false)
          setEntry(loaded)
        })()
        return () => { alive = false }
      }, [sessionId, seq, turnNumber, changeSeq])

      useEffect(() => {
        setExpanded(false)
      }, [entry?.seq, entry?.turn])

      if (hostOwns || entry === null || !Array.isArray(entry.files) || entry.files.length === 0) return null

      const translate = typeof props.t === 'function' ? props.t : (key) => key
      const files = entry.files
      const total = Number.isInteger(entry.total) ? entry.total : files.length
      const added = Number.isFinite(Number(entry.added)) ? Number(entry.added) : 0
      const deleted = Number.isFinite(Number(entry.deleted)) ? Number(entry.deleted) : 0
      const cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
      const single = total === 1 ? files[0] : null
      const foldable = files.length > COLLAPSED_ROWS
      const rows = foldable && !expanded ? files.slice(0, COLLAPSED_ROWS) : files
      const idPrefix = `dsh-comfort-changes-${String(sessionId ?? '').replace(/[^A-Za-z0-9_-]/g, '')}-${Number.isInteger(entry.seq) ? entry.seq : (turnNumber ?? 'x')}`
      const openFile = typeof props.openFile === 'function' ? props.openFile : () => {}
      /** 历史轮记录带的是该轮开始时的 cwd；相对路径必须按它还原，不能按点击时的当前会话目录解析。 */
      const openEntryFile = (filePath) => {
        if (typeof filePath !== 'string' || filePath === '') return
        const target = absolutePath(cwd, filePath)
        openFile(target || filePath)
      }

      const counts = (add, del) => [
        h('span', { key: 'added', className: 'dcc-added' }, translate('turnChanges.added', { count: NUMBER.format(add) })),
        h('span', { key: 'deleted', className: 'dcc-deleted' }, translate('turnChanges.deleted', { count: NUMBER.format(del) })),
      ]
      /** 与宿主 ChangedFiles 一致：二进制 / 过大优先于行数统计。 */
      const statOf = (file, add, del) => (
        file && file.binary === true
          ? translate('turnChanges.binary')
          : file && file.oversized === true
            ? translate('turnChanges.oversized')
            : counts(add, del)
      )

      const headerTarget = single !== null ? single : files[0]
      const header = h('button', {
        type: 'button',
        className: 'dcc-header',
        'aria-label': single !== null
          ? translate('turnChanges.viewFile', { name: single.display || single.path })
          : translate('turnChanges.openReview'),
        ...(single !== null ? { 'aria-describedby': idPrefix } : {}),
        onClick: () => { openEntryFile(headerTarget.path) },
      },
        h('span', { className: 'dcc-tile' },
          single !== null ? glyphForPath(single.path, 20) : fileGlyph(20, false)),
        h('span', { className: 'dcc-titles' },
          h('span', { className: 'dcc-title' }, single !== null
            ? translate('turnChanges.singleTitle', { name: basename(single.path) })
            : translate('turnChanges.title', { count: String(total) })),
          h('span', { className: 'dcc-stat' },
            h('span', { className: 'dcc-statCounts' }, single !== null ? statOf(single, added, deleted) : counts(added, deleted)),
            h('span', { className: 'dcc-previewHint' }, translate('turnChanges.preview')),
          ),
        ),
      )

      const list = single === null
        ? h('ul', { className: 'dcc-list' },
          rows.map((file, index) => {
            const display = typeof file.display === 'string' && file.display !== '' ? file.display : file.path
            const itemId = `${idPrefix}-${index}`
            const fileAdded = Number.isFinite(Number(file.added)) ? Number(file.added) : 0
            const fileDeleted = Number.isFinite(Number(file.deleted)) ? Number(file.deleted) : 0
            return h('li', { key: `${file.path}:${index}` },
              h('button', {
                type: 'button',
                className: 'dcc-row',
                'aria-label': translate('turnChanges.viewFile', { name: display }),
                'aria-describedby': itemId,
                onClick: () => { openEntryFile(file.path) },
              },
                h('span', { className: 'dcc-path' }, display),
                h('span', { className: 'dcc-counts' }, statOf(file, fileAdded, fileDeleted)),
              ),
              h('span', { id: itemId, hidden: true }, absolutePath(cwd, file.path)),
            )
          }),
        )
        : null

      const toggle = foldable
        ? h('button', {
          type: 'button',
          className: 'dcc-toggle',
          'aria-expanded': expanded,
          'aria-label': translate(expanded ? 'turnChanges.collapseAria' : 'turnChanges.expandAria', { count: String(files.length) }),
          onClick: () => { setExpanded((value) => !value) },
        },
          h('span', null, translate(expanded ? 'turnChanges.collapse' : 'turnChanges.all', { count: String(files.length) })),
          chevron(expanded),
        )
        : null

      return h('div', {
        className: 'dcc-card',
        'data-comfort-turn-changes': '',
        'data-changed-files': '',
        ...(single !== null ? { 'data-single': 'true' } : {}),
        ...(turnNumber === null ? {} : { 'data-turn': turnNumber }),
      },
        single !== null
          ? [header, h('span', { key: 'path', id: idPrefix, hidden: true }, absolutePath(cwd, single.path))]
          : [header, list, toggle],
      )
    }

    /** 宿主提供 useSession 时，在组件顶层无条件调用它读当前会话 id。 */
    function TurnChangesTailWithSession (props) {
      const snapshotId = props.useSession((snapshot) => (
        snapshot && typeof snapshot.sessionId === 'string' ? snapshot.sessionId : null
      ))
      return h(TurnChangesTailCore, { ...props, resolvedSessionId: snapshotId })
    }

    function TurnChangesTail (props) {
      const featureOn = props.featureOn
      const subscribe = props.subscribe
      const [enabled, setEnabled] = useState(() => (
        typeof featureOn === 'function' ? Boolean(featureOn('turn-changes')) : true
      ))
      useEffect(() => {
        if (typeof featureOn !== 'function') return undefined
        const sync = () => setEnabled(Boolean(featureOn('turn-changes')))
        sync()
        return typeof subscribe === 'function' ? subscribe(sync) : undefined
      }, [])
      if (!enabled) return null
      const direct = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : null
      if (direct !== null) return h(TurnChangesTailCore, { ...props, resolvedSessionId: direct })
      if (typeof props.useSession === 'function') return h(TurnChangesTailWithSession, props)
      return h(TurnChangesTailCore, { ...props, resolvedSessionId: null })
    }

    /**
     * @param {object} ctx - 宿主客户端上下文
     * @param {{ t: Function }} deps - 主模块传入的翻译函数
     * @returns {() => void} disposer
     */
    function mount (ctx, deps) {
      const t = deps && typeof deps.t === 'function' ? deps.t : (key) => key
      const featureOn = deps && typeof deps.featureOn === 'function' ? deps.featureOn : () => true
      const subscribe = deps && typeof deps.subscribe === 'function' ? deps.subscribe : null
      const Tail = (props) => h(TurnChangesTail, { ...props, t, featureOn, subscribe })
      if (!ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
        return () => {}
      }
      ensureStyle()
      const disposeSlot = ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        {
          name: 'conversation.chat.turnTail',
          id: 'dsh-comfort-turn-changes',
          order: 91,
          locale: NS,
          label: () => t('turnChanges.aria'),
        },
        Tail,
      ))
      return () => {
        try { disposeSlot() } catch { /* 已卸载 */ }
        if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
          document.getElementById(STYLE_ID)?.remove()
        }
      }
    }

    return { mount }
  },
})
