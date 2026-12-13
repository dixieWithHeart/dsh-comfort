/* global MutationObserver */
// dsh-comfort — 浏览器半 / browser half
//
// 两件事：
//   1. 设置页（settings.section）：功能卡 + 总开关，全部无感保存；
//   2. 交付卡片点击拦截：命中 [data-presented-file] 后改调宿主
//      session.openWorkspacePath({ path })，交给系统默认程序。
//
// 契约：
//   · window.__ModuleLoader__.load({ id, factory }) —— id 必须等于包名
//   · factory 里的 require 只认白名单模块（react 等），同步 require 不认相对路径。
//     需要拆文件时用 `require.async('./client.<name>.js')`（宿主 CLIENT_CHUNK 校验）。
//   · 通用控件与样式来自共享 UI 基座（`// @ui-kit v…` 段）；改基座后跑
//     `node tools/sync-ui-kit.mjs` 同步，`node tools/check-ui-kit.mjs` 校验
//   · 不 require 任何 @deepseek-ai/dsh-client-* 包
//   · 样式只用 --dsw-alias-* 主题 token，且都带 fallback
//
// 设置页上的每个样式键都必须真实存在：少一个（如 S.btn）会在渲染时抛
// `S.btn is not a function`，表现为“左侧导航出现、右边一片空白”。
// node --check 查不出这类问题，用 `node tools/test-client-render.mjs <client.js>` 自证。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // ═══ 1. 常量 ═══════════════════════════════════════════════════════
    const API = '/api/dsh-comfort'
    const POLL_MS = 5000
    const LOG = '[dsh-comfort]'
    const NS = 'comfort'
    /** 与 src/constants.js 的 DEFAULTS.rewindMaxFileMB 一致；settings 缺失时兜底。 */
    const DEFAULT_MAX_FILE_MB = 16
    const DEFAULT_FIND_LIST_LIMIT = 100
    const DEFAULT_FIND_CONTEXT_CHARS = 50

    /** 交付卡片容器标记，由 ui-deliverables 打在 div 上。 */
    const CARD_SELECTOR = '[data-presented-file]'
    /** 卡片里铺满整块的预览按钮：CSS module 类名形如 `<hash>_cardPreview`。 */
    const PREVIEW_BUTTON_SELECTOR = 'button[class*="cardPreview"]'
    /** 轮末改动卡容器；右键在这里接管，左键保持审阅。 */
    const CHANGES_SELECTOR = '[data-changed-files]'
    /** 绝对路径的样子：盘符、UNC 或 POSIX 根。避免把普通 title 文案当路径。 */
    const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

    /**
     * 客户端功能注册表（与 src/constants.js 的 FEATURES 保持 id 集合一致；
     * 漂移由 tools/smoke-test.mjs 断言）。
     */
    const FEATURES = [
      {
        id: 'open-native',
        settingsKey: 'openNative',
        titleKey: 'feature.openNative.title',
        descKey: 'feature.openNative.desc',
      },
      {
        id: 'find',
        settingsKey: 'findEnabled',
        titleKey: 'feature.find.title',
        descKey: 'feature.find.desc',
      },
      {
        id: 'rewind',
        settingsKey: 'rewindEnabled',
        titleKey: 'feature.rewind.title',
        descKey: 'feature.rewind.desc',
      },
      {
        id: 'rewind-restore',
        settingsKey: 'rewindRestoreFiles',
        titleKey: 'feature.rewindRestore.title',
        descKey: 'feature.rewindRestore.desc',
      },
      {
        id: 'workspace-order',
        settingsKey: 'autoOrderWorkspaces',
        titleKey: 'feature.workspaceOrder.title',
        descKey: 'feature.workspaceOrder.desc',
      },
    ]

    /** 界面字典：zh / en 键集合必须完全一致（tools/test-locale.mjs 断言）。 */
    const DICTS = {
      zh: {
        nav: '多功能质量改善',
        title: '多功能质量改善',
        desc: '每个功能独立开关；关掉总开关只停动作。',
        on: '开',
        off: '关',
        toggleAll: '启用',
        statusLoading: '正在读取…',
        statusActive: '{count} 项已启用',
        statusOff: '已关闭',
        statusError: '连接异常：{error}',
        masterTitle: '总开关',
        masterDesc: '关闭后所有功能停用；设置页仍可打开。',
        'feature.openNative.title': '右键打开原文件',
        'feature.openNative.titleShort': '打开原文件',
        'key.rightClick': '右键',
        'feature.openNative.desc': '交付卡片与轮末改动卡：右键 → 系统默认程序；左键 → 预览 / 审阅。',
        'feature.find.title': '会话内查找',
        'feature.find.desc': 'Ctrl+F 搜当前会话（含代码块与工具卡片），不搜输入框与侧栏。',
        'feature.find.list': '结果列表',
        'feature.find.listDesc': '在查找条下方列出命中与上下文；关掉只留计数与跳转。',
        'feature.find.listLimit': '列表条数',
        'feature.find.listLimitHint': '超出的命中仍可跳转，只是不列出。',
        'feature.find.contextChars': '上下文长度',
        'feature.find.contextCharsHint': '每条命中前后显示的字数。',
        'find.listLimitValue': '{value} 条',
        'find.contextCharsValue': '{value} 字',
        'feature.rewind.title': '会话撤回',
        'feature.rewind.desc': '点消息旁的 ↶ 撤回该消息及之后内容，原文回到输入框。',
        'feature.rewind.confirm': '二次确认',
        'feature.rewind.confirmDesc': '首次点击只显示“确认撤回”，3 秒内再点一次才执行。',
        'feature.rewindRestore.title': '撤回时恢复文件',
        'feature.rewindRestore.desc': '只恢复文本文件；会覆盖你后来的修改，所以默认关。',
        'feature.rewindRestore.maxSize': '单文件上限',
        'feature.rewindRestore.maxSizeHint': '超过上限的文件跳过；上限越大越占内存。',
        'feature.rewindRestore.maxSizeValue': '{value} MB',
        'feature.workspaceOrder.title': '工作区自动排序',
        'feature.workspaceOrder.desc': '按最近对话时间排列左侧工作区；手动拖拽的顺序会被覆盖。',
        'workspace.pin': '不自动排序',
        'workspace.unpin': '恢复自动排序',
        'workspace.pinFailed': '操作失败',
        'workspace.pinned': '不自动排序',
        'rewind.attachmentSkipped': '已跳过 {count} 个过大的文件',
        'rewind.actionLatest': '撤回最新一条消息',
        'rewind.failed': '撤回失败：{reason}',
        'rewind.failNotLive': '会话已关闭，无法撤回',
        'rewind.failBusy': '回合 20 秒内没有停下，请稍后重试',
        'rewind.failRejected': '宿主拒绝了撤回标记',
        'find.nav': '会话内查找',
        'find.placeholder': '在会话中查找',
        'find.regexPlaceholder': '正则表达式',
        'find.none': '无结果',
        'find.prev': '上一个',
        'find.next': '下一个',
        'find.close': '关闭查找',
        'find.regex': '正则',
        'find.regexOn': '正则模式：写错就地报错',
        'find.badRegex': '正则无效：{error}',
        'find.expandFailed': '折叠块没有展开，跳转已取消',
        'find.filter.all': '全部',
        'find.filter.user': '用户',
        'find.filter.assistant': '助手',
        'find.filter.reasoning': '思考',
        'find.filter.tool': '工具',
        'find.role.user': '用户',
        'find.role.assistant': '助手',
        'find.role.reasoning': '思考',
        'find.role.tool': '工具',
        'find.role.other': '其他',
        'find.caseSensitive': '区分大小写',
        'find.caseSensitiveLabel': 'Aa',
        'find.wholeWord': '全词匹配：只认两侧不是字母、数字、下划线的命中',
        'find.wholeWordLabel': '词',
        'find.turn': '第 {turn} 回合',
        'find.more': '还有 {count} 条未显示',
        'find.outsideList': '当前第 {index} 条不在列表里',
        'turnChanges.title': '本轮改动 {count} 个文件',
        'turnChanges.aria': '历史轮改动文件',
        'rewind.nav': '撤回',
        'rewind.action': '撤回这条消息',
        'rewind.confirm': '确认撤回',
        'rewind.confirmHint': '再点一次确认：撤回这条及之后 {count} 条',
        'rewind.restored': '已恢复 {count} 个文件',
        'rewind.restoredSkipped': '已恢复 {restored} 个文件，跳过 {skipped} 个',
        'rewind.restoreNothing': '没有可恢复的文件（跳过 {skipped} 个）',
        'rewind.restorePartialFailed': '恢复文件：成功 {restored} 个，失败 {failed} 个',
        'rewind.restoreFailed': '恢复文件失败：{error}',
        'rewind.restoreFailedUnknown': '未知原因',
        footer: '设置保存在 {path}；改动即时生效。',
        saveFailed: '保存失败：{error}',
        stillRunning: '请确认 DSH 仍在运行',
        savedOn: '已开启',
        savedOff: '已关闭',
        savedFeatureOn: '已开启',
        savedFeatureOff: '已关闭',
        localeFallback: 'locale 服务不可用：界面文案固定中文',
      },
      en: {
        nav: 'Comfort',
        title: 'Comfort',
        desc: 'Each feature has its own switch; the master switch only stops actions.',
        on: 'On',
        off: 'Off',
        toggleAll: 'Enable',
        statusLoading: 'Loading…',
        statusActive: '{count} active',
        statusOff: 'Off',
        statusError: 'Connection error: {error}',
        masterTitle: 'Master switch',
        masterDesc: 'Turning it off stops every feature; this page stays available.',
        'feature.openNative.title': 'Right-click to open',
        'feature.openNative.titleShort': 'Open file',
        'key.rightClick': 'Right-click',
        'feature.openNative.desc': 'Cards and turn-end change cards: right-click → system app; left-click → preview / review.',
        'feature.find.title': 'Find in conversation',
        'feature.find.desc': 'Ctrl+F searches the current conversation (code blocks and tool cards included), never inputs or the sidebar.',
        'feature.find.list': 'Result list',
        'feature.find.listDesc': 'Lists matches and context under the find bar; off keeps only the counter and the jump.',
        'feature.find.listLimit': 'List rows',
        'feature.find.listLimitHint': 'Matches beyond the limit still jump; they are just not listed.',
        'feature.find.contextChars': 'Context length',
        'feature.find.contextCharsHint': 'Characters shown around each match.',
        'find.listLimitValue': '{value} rows',
        'find.contextCharsValue': '{value} chars',
        'feature.rewind.title': 'Rewind a message',
        'feature.rewind.desc': 'Click ↶ next to a message to withdraw it and everything after; the text returns to the composer.',
        'feature.rewind.confirm': 'Second-click confirmation',
        'feature.rewind.confirmDesc': 'The first click only shows "Confirm"; a second click within 3 seconds performs it.',
        'feature.rewindRestore.title': 'Restore files on rewind',
        'feature.rewindRestore.desc': 'Text files only; a restore overwrites later edits, so it is off by default.',
        'feature.rewindRestore.maxSize': 'Per-file limit',
        'feature.rewindRestore.maxSizeHint': 'Files above the limit are skipped; a higher limit costs more memory.',
        'feature.rewindRestore.maxSizeValue': '{value} MB',
        'feature.workspaceOrder.title': 'Auto-order workspaces',
        'feature.workspaceOrder.desc': 'Orders sidebar workspaces by the latest conversation; a manual drag order is overwritten.',
        'workspace.pin': 'Exclude from auto-order',
        'workspace.unpin': 'Include in auto-order',
        'workspace.pinFailed': 'Failed to update',
        'workspace.pinned': 'Excluded from auto-order',
        'rewind.attachmentSkipped': 'Skipped {count} oversized file(s)',
        'rewind.actionLatest': 'Rewind the latest message',
        'rewind.failed': 'Rewind failed: {reason}',
        'rewind.failNotLive': 'The session is closed and cannot be rewound',
        'rewind.failBusy': 'The running turn did not stop within 20 seconds',
        'rewind.failRejected': 'The host rejected the rewind marker',
        'find.nav': 'Find in conversation',
        'find.placeholder': 'Find in conversation',
        'find.regexPlaceholder': 'Regular expression',
        'find.none': 'No results',
        'find.prev': 'Previous',
        'find.next': 'Next',
        'find.close': 'Close find',
        'find.regex': 'Regex',
        'find.regexOn': 'Regex mode: invalid patterns report inline',
        'find.badRegex': 'Invalid regex: {error}',
        'find.expandFailed': 'The collapsed block did not open; the jump was cancelled',
        'find.filter.all': 'All',
        'find.filter.user': 'You',
        'find.filter.assistant': 'Assistant',
        'find.filter.reasoning': 'Thinking',
        'find.filter.tool': 'Tools',
        'find.role.user': 'You',
        'find.role.assistant': 'Assistant',
        'find.role.reasoning': 'Thinking',
        'find.role.tool': 'Tool',
        'find.role.other': 'Other',
        'find.caseSensitive': 'Match case',
        'find.caseSensitiveLabel': 'Aa',
        'find.wholeWord': 'Whole word: only matches not touching letters, digits, or underscores',
        'find.wholeWordLabel': 'W',
        'find.turn': 'Turn {turn}',
        'find.more': '{count} more not shown',
        'find.outsideList': 'Current #{index} is outside the list',
        'turnChanges.title': '{count} files changed in this turn',
        'turnChanges.aria': 'Files changed in this turn',
        'rewind.nav': 'Rewind',
        'rewind.action': 'Rewind this message',
        'rewind.confirm': 'Confirm',
        'rewind.confirmHint': 'Click again to rewind this and {count} later message(s)',
        'rewind.restored': 'Restored {count} file(s)',
        'rewind.restoredSkipped': 'Restored {restored} file(s), skipped {skipped}',
        'rewind.restoreNothing': 'Nothing to restore ({skipped} skipped)',
        'rewind.restorePartialFailed': 'Restore: {restored} restored, {failed} failed',
        'rewind.restoreFailed': 'Restore failed: {error}',
        'rewind.restoreFailedUnknown': 'unknown error',
        footer: 'Settings live in {path}; changes apply immediately.',
        saveFailed: 'Save failed: {error}',
        stillRunning: 'Make sure DSH is still running',
        savedOn: 'On',
        savedOff: 'Off',
        savedFeatureOn: 'On',
        savedFeatureOff: 'Off',
        localeFallback: 'locale service unavailable: UI text stays in Chinese',
      },
    }

    /** 占位符替换，语义与宿主 locale 的 translate 一致（`{name}` → params.name）。 */
    function fill (template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m))
    }

    // apply 前只有兜底值（内置中文）；宿主 locale 可用时替换为 bind(NS)。
    let t = (key, params) => fill(DICTS.zh[key] === undefined ? key : DICTS.zh[key], params)

    // ═══ 2. 纯函数 ═════════════════════════════════════════════════════
    /** 读元素 title 上的绝对路径；不是路径时返回 null。 */
    function pathOf (element) {
      const title = element === null || element === undefined ? null : element.getAttribute('title')
      return typeof title === 'string' && ABSOLUTE_PATH.test(title) ? title : null
    }

    /** 找卡片上那个“点了会预览”的按钮：先按类名，再退回“第一个 title 是绝对路径的按钮”。 */
    function findPreviewButton (card) {
      const byClass = card.querySelector(PREVIEW_BUTTON_SELECTOR)
      if (byClass !== null) return byClass
      for (const candidate of card.querySelectorAll('button[title]')) {
        if (pathOf(candidate) !== null) return candidate
      }
      return null
    }

    /**
     * 功能此刻是否生效：总开关与功能开关是“与”关系。
     * 读 settings 而不是宿主算好的 features：宿主模块未重载时 features 可能缺新键，
     * settings 合并后仍保留客户端默认值，右键在刷新页面后即可用。
     */
    function featureOn (id) {
      if (!state.settings.enabled) return false
      const feature = FEATURES.find((item) => item.id === id)
      return feature ? Boolean(state.settings[feature.settingsKey]) : false
    }

    /**
     * 读一个配置键的当前值（缺省时返回 fallback）。
     * 传给 chunk 的是这个函数而不是快照：chunk 只在页面加载时 mount 一次，
     * 用快照会让改设置必须刷新页面才生效。
     */
    function setting (key, fallback) {
      const value = state.settings[key]
      return value === undefined ? fallback : value
    }

    /**
     * 改动卡把绝对路径挂在 `aria-describedby` 指向的隐藏节点里（源码 ChangedFiles.tsx），
     * 不在 title 上。一个按钮可能关联多个 id，取第一个能解析成绝对路径的。
     */
    function pathFromDescription (button) {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return null
      const ids = button.getAttribute('aria-describedby')
      if (typeof ids !== 'string' || ids === '') return null
      for (const id of ids.split(/\s+/)) {
        const node = document.getElementById(id)
        const text = node && typeof node.textContent === 'string' ? node.textContent.trim() : ''
        if (ABSOLUTE_PATH.test(text)) return text
      }
      return null
    }

    // ═══ 3. store：轮询与状态 ══════════════════════════════════════════
    let state = {
      loading: true,
      error: null,
      version: '',
      settings: {
        // 与 src/constants.js 的 DEFAULTS 保持一致：首次 /state 返回前用它们兜底。
        // 只放这里会漏键，漏掉的键在首帧按各自 fallback 显示，可能与真实值不一致。
        enabled: true,
        openNative: true,
        findEnabled: true,
        findList: true,
        findListLimit: 100,
        findContextChars: 50,
        rewindEnabled: true,
        rewindConfirm: true,
        rewindRestoreFiles: false,
        rewindMaxFileMB: 16,
        autoOrderWorkspaces: true,
      },
      features: {
        'open-native': true,
        find: true,
        rewind: true,
        'rewind-restore': false,
        'workspace-order': true,
      },
      /** 置顶的工作区 id，按置顶先后；右键菜单据此显示“置顶 / 取消置顶”。 */
      pinnedWorkspaces: [],
      settingsPath: '',
    }
    const listeners = new Set()
    const emit = () => { for (const fn of listeners) fn(state) }

    async function refresh () {
      try {
        const r = await fetch(API + '/state', { headers: { accept: 'application/json' } })
        if (!r.ok) throw new Error('HTTP ' + r.status)
        const j = await r.json()
        state = {
          ...state,
          loading: false,
          error: null,
          version: j.version || '',
          settings: { ...state.settings, ...(j.settings || {}) },
          features: j.features || state.features,
          pinnedWorkspaces: Array.isArray(j.pinnedWorkspaces) ? j.pinnedWorkspaces : state.pinnedWorkspaces,
          settingsPath: j.settingsPath || state.settingsPath,
        }
      } catch (e) {
        state = { ...state, loading: false, error: (e && e.message) || '无法连接宿主路由' }
      }
      emit()
      syncWorkspacePinMarks()
    }

    async function save (patch) {
      const r = await fetch(API + '/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      let j = null
      try { j = await r.json() } catch { /* 非 JSON 响应按失败处理 */ }
      if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP ' + r.status))
      state = {
        ...state,
        settings: { ...state.settings, ...(j.settings || {}) },
        features: j.features || state.features,
        settingsPath: j.settingsPath || state.settingsPath,
        error: null,
      }
      emit()
      return j
    }

    /** 当前工作区是否置顶（右键菜单据此显示动作）。 */
    function isWorkspacePinned (workspaceId) {
      return typeof workspaceId === 'string'
        && Array.isArray(state.pinnedWorkspaces)
        && state.pinnedWorkspaces.includes(workspaceId)
    }

    // ── 置顶项目的视觉标记：图钉 + 标题加粗 ───────────────────────────────
    const PIN_STYLE_ID = 'dsh-comfort-workspace-pin-style'
    const PIN_MARK_ATTR = 'data-comfort-workspace-pin'
    const PIN_ROW_ATTR = 'data-comfort-pinned'
    /** 14px 实心图钉，与宿主会话置顶指示器同款视觉。 */
    const PIN_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
      + '<path d="M9 4h6l-1 5 4 4v2H6v-2l4-4-1-5z"/>'
      + '<path d="M12 15v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
    let pinObserver = null
    let pinSyncScheduled = false
    /** 视觉标记是否仍在生效：卸载后排队中的微任务与在途请求都不该再插图钉。 */
    let pinsAlive = false

    function ensurePinStyle () {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
      if (typeof document.head === 'undefined' || typeof document.createElement !== 'function') return
      if (document.getElementById(PIN_STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = PIN_STYLE_ID
      style.textContent = [
        `[${PIN_MARK_ATTR}] { display: inline-flex; align-items: center; flex: none; line-height: 0;`,
        '  color: var(--dsw-alias-label-secondary, rgba(140,140,150,1)); }',
        // 标题加粗：宿主 CSS module 的类名带 projectText / title，选择器比只靠行属性更稳
        `[data-row-key^="workspace:"][${PIN_ROW_ATTR}="true"] [class*="projectText"] [class*="title"] {`,
        '  font-weight: 600; }',
      ].join('\n')
      document.head.appendChild(style)
    }

    /** 从行根的 data-row-key 解析工作区 id。 */
    function workspaceIdOfRow (row) {
      const key = row.getAttribute('data-row-key')
      if (typeof key !== 'string' || !key.startsWith('workspace:')) return null
      const id = key.slice('workspace:'.length)
      return id === '' ? null : id
    }

    /** 给一行加/去掉置顶标记；幂等，重复调用不会插第二个图钉。 */
    function applyPinMark (row, pinned) {
      const existing = row.querySelector(`[${PIN_MARK_ATTR}]`)
      if (!pinned) {
        if (existing !== null) existing.remove()
        row.removeAttribute(PIN_ROW_ATTR)
        return
      }
      row.setAttribute(PIN_ROW_ATTR, 'true')
      if (existing !== null) return
      const mark = document.createElement('span')
      mark.setAttribute(PIN_MARK_ATTR, '')
      mark.setAttribute('role', 'img')
      mark.title = t('workspace.pinned')
      mark.setAttribute('aria-label', mark.title)
      mark.innerHTML = PIN_SVG
      // 行根是横向 flex；标题容器可能是纵向布局，插进去会换行。
      // 所以插到“标题容器之前”——即 folder 图标与标题文字之间。
      const text = row.querySelector('[class*="projectText"]')
      if (text !== null && text.parentElement !== null) text.parentElement.insertBefore(mark, text)
      else row.appendChild(mark)
    }

    /** 按当前置顶集合刷新左侧所有项目行；React 重渲染后由 observer 再补。 */
    function syncWorkspacePinMarks () {
      if (!pinsAlive) return
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return
      const pinned = new Set(Array.isArray(state.pinnedWorkspaces) ? state.pinnedWorkspaces : [])
      for (const row of document.querySelectorAll('[data-row-key^="workspace:"]')) {
        const id = workspaceIdOfRow(row)
        if (id === null) continue
        applyPinMark(row, pinned.has(id))
      }
    }

    function schedulePinSync () {
      if (pinSyncScheduled) return
      pinSyncScheduled = true
      queueMicrotask(() => {
        pinSyncScheduled = false
        // 微任务可能排在清理之后：observer 已断开就说明插件卸载了，不能再同步
        if (pinObserver === null) return
        syncWorkspacePinMarks()
      })
    }

    /** 置顶 / 取消置顶：写宿主数据文件，并让宿主立刻重排一次。 */
    async function setWorkspacePinned (workspaceId, pinned) {
      const r = await fetch(API + '/workspace/pin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, pinned }),
      })
      let j = null
      try { j = await r.json() } catch { /* 非 JSON 响应按失败处理 */ }
      if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP ' + r.status))
      if (Array.isArray(j.pinnedWorkspaces)) state = { ...state, pinnedWorkspaces: j.pinnedWorkspaces }
      emit()
      syncWorkspacePinMarks()
      return j
    }

    function useStore () {
      const [snap, setSnap] = useState(state)
      useEffect(() => {
        listeners.add(setSnap)
        setSnap(state)
        return () => { listeners.delete(setSnap) }
      }, [])
      return snap
    }

    // ═══ 4. 样式（只用主题 token，全部带 fallback）══════════════════════
    // @ui-kit v1.4.3  共享 UI 基座（源：plugins/_shared/ui-kit.js；改源后重新复制本段）
    // ═════════════════════════════ [C] 颜色 token ═════════════════════════
    const C = {
      border: 'var(--dsw-alias-border-subtle, rgba(130,130,140,0.28))',
      text: 'var(--dsw-alias-text-primary, inherit)',
      dim: 'var(--dsw-alias-text-secondary, rgba(140,140,150,1))',
      accent: 'var(--dsw-alias-accent, #4f7cff)',
      surface: 'var(--dsw-alias-surface-raised, rgba(130,130,140,0.06))',
      ok: 'var(--dsw-alias-success, #2f9e6b)',
      warn: 'var(--dsw-alias-warning, #c8862a)',
      danger: 'var(--dsw-alias-danger, #e5534b)',
      radius: 'var(--dsw-radius-lg, 12px)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
      mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    }

    // ═════════════════════════ [S_BASE] 通用样式 ═════════════════════════
    // 插件用 `{ ...S_BASE, ...特有键 }` 组装自己的 S，特有键不要回填本文件。
    const S_BASE = {
      card: { border: '1px solid ' + C.border, borderRadius: C.radius, padding: '16px 18px', display: 'grid', gap: '14px', color: C.text },
      head: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      title: { fontSize: '15px', fontWeight: 600, margin: 0 },
      badge: { fontSize: '12px', color: C.dim, border: '1px solid ' + C.border, borderRadius: '999px', padding: '1px 8px' },
      status: { marginLeft: 'auto', fontSize: '12px', color: C.dim },
      desc: { margin: 0, fontSize: '13px', lineHeight: 1.6, color: C.dim },
      /* 行布局自适应：空间不够时控件整体换到下一行，而不是把标题挤成一字一列 */
      row: { display: 'flex', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' },
      rowText: { display: 'grid', gap: '2px', flex: '1 1 200px', minWidth: '180px' },
      rowTitle: { fontSize: '13px', fontWeight: 550 },
      rowDesc: { fontSize: '12px', color: C.dim, lineHeight: 1.5 },
      field: { display: 'grid', gap: '4px' },
      label: { fontSize: '12px', color: C.dim },
      hint: { fontSize: '12px', color: C.dim, lineHeight: 1.5 },
      inline: { display: 'flex', alignItems: 'center', gap: '8px', flex: '0 1 auto', flexWrap: 'wrap', justifyContent: 'flex-end' },
      toggle: (on) => ({
        width: '38px', height: '22px', borderRadius: '999px', border: '1px solid ' + C.border,
        background: on ? C.accent : 'rgba(130,130,140,0.25)', position: 'relative', cursor: 'pointer',
        flex: 'none', marginTop: '2px', transition: 'background 160ms ease',
      }),
      knob: (on) => ({
        position: 'absolute', top: '2px', left: on ? '18px' : '2px', width: '16px', height: '16px',
        borderRadius: '50%', background: '#fff', transition: 'left 160ms ease',
      }),
      chip: (on) => ({
        padding: '3px 10px', fontSize: '12px', borderRadius: '999px', cursor: 'pointer',
        border: '1px solid ' + (on ? C.accent : C.border),
        background: on ? C.accent : 'transparent',
        color: on ? '#fff' : C.dim,
      }),
      chips: { display: 'flex', gap: '6px', flexWrap: 'wrap', minWidth: 0 },
      panel: { background: C.surface, borderRadius: C.radiusSm, padding: '12px 14px', display: 'grid', gap: '10px' },
      input: {
        width: '110px', padding: '5px 8px', fontSize: '13px', textAlign: 'right',
        border: '1px solid ' + C.border, borderRadius: C.radiusSm, background: 'transparent', color: C.text,
      },
      textarea: {
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.6, padding: '8px 10px',
        resize: 'vertical', border: '1px solid ' + C.border, borderRadius: '6px',
        background: 'transparent', color: C.text, minHeight: '56px', width: '100%', boxSizing: 'border-box',
      },
      /* 文本输入：与 textarea 同族的全宽、等宽、左对齐；行内需要伸缩时在使用处加 flex */
      textInput: {
        width: '100%', boxSizing: 'border-box',
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.6, padding: '7px 9px',
        border: '1px solid ' + C.border, borderRadius: '6px',
        background: 'transparent', color: C.text,
      },
      btn: (disabled) => ({
        padding: '5px 12px', fontSize: '13px', borderRadius: C.radiusSm,
        border: '1px solid ' + C.border, background: 'transparent', color: C.text,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, flex: 'none',
      }),
      link: { fontSize: '13px', padding: '5px 12px', borderRadius: C.radiusSm, border: '1px solid ' + C.border, background: 'transparent', color: C.text, cursor: 'pointer' },
      line: {
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.6, wordBreak: 'break-all',
        background: 'rgba(130,130,140,0.12)', borderRadius: '6px', padding: '8px 10px', color: C.text,
      },
      empty: { fontSize: '12.5px', color: C.dim, fontStyle: 'italic' },
      msg: (bad) => ({ fontSize: '12px', color: bad ? C.danger : C.dim }),
      foot: { fontSize: '12px', color: C.dim, lineHeight: 1.6, margin: 0 },
      mono: { fontFamily: C.mono, wordBreak: 'break-all' },
      statItem: { display: 'grid', gap: '2px' },
      statValue: { fontSize: '18px', fontWeight: 600 },
      statKey: { fontSize: '12px', color: C.dim },
      range: { width: '100%', accentColor: C.accent, cursor: 'pointer' },
      sliderHead: { display: 'flex', alignItems: 'baseline', gap: '8px', justifyContent: 'space-between' },
      sliderValue: { fontSize: '13px', fontWeight: 600, fontFamily: C.mono },
    }

    // ═════════════════════════ [P] 页面骨架样式 ═════════════════════════
    // 页面骨架（Page / Card / Section / Footer）用 P，不并入插件的 S。
    // 插件无法通过覆盖 S 改变页面层级，六个插件的设置页因此保持同构。
    const P = {
      page: { display: 'grid', gap: '14px', color: C.text },
      head: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      title: { fontSize: '16px', fontWeight: 600, margin: 0, lineHeight: 1.3 },
      meta: { fontSize: '12px', color: C.dim },
      headRight: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' },
      badge: { fontSize: '12px', color: C.dim, border: '1px solid ' + C.border, borderRadius: '999px', padding: '1px 8px' },
      card: {
        border: '1px solid ' + C.border, borderRadius: C.radius, padding: '16px 18px',
        display: 'grid', gap: '12px',
      },
      cardHead: { display: 'grid', gap: '3px' },
      cardTitleRow: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      cardTitle: { fontSize: '15px', fontWeight: 600, margin: 0 },
      cardAction: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      cardDesc: { margin: 0, fontSize: '12px', lineHeight: 1.6, color: C.dim },
      section: { borderTop: '1px solid ' + C.border, paddingTop: '10px', display: 'grid', gap: '10px' },
      sectionHead: {
        display: 'flex', alignItems: 'baseline', gap: '8px', width: '100%',
        background: 'transparent', border: 0, padding: 0, cursor: 'pointer',
        color: C.text, textAlign: 'left',
      },
      sectionTitle: { fontSize: '13px', fontWeight: 600 },
      sectionHint: { fontSize: '12px', color: C.dim, flex: '1 1 auto', minWidth: 0 },
      sectionChevron: { fontSize: '12px', color: C.dim, flex: 'none' },
      sectionBody: { display: 'grid', gap: '10px' },
      footer: { fontSize: '12px', color: C.dim, lineHeight: 1.6, margin: 0 },
      ok: { fontSize: '12px', color: C.ok },
      bad: { fontSize: '12px', color: C.danger },
      note: { fontSize: '12px', color: C.dim },
      empty: { fontSize: '12.5px', color: C.dim, fontStyle: 'italic' },
    }

    // ═════════════════════════ [组件] 通用控件 ═════════════════════════
    /** 开关按钮。 */
    function Toggle ({ on, label, onChange }) {
      return h('button', {
        type: 'button',
        'aria-label': label,
        'aria-pressed': on ? 'true' : 'false',
        style: S.toggle(on),
        onClick: () => onChange(!on),
      }, h('span', { style: S.knob(on) }))
    }

    /** 一行设置：左标题与说明，右控件。 */
    function Row ({ title, desc, control }) {
      return h('div', { style: S.row },
        h('div', { style: S.rowText },
          h('div', { style: S.rowTitle }, title),
          desc ? h('div', { style: S.rowDesc }, desc) : null,
        ),
        control,
      )
    }

    /** 一行文本：有值显示内容，无值显示占位说明。 */
    function Line ({ text, placeholder }) {
      return text
        ? h('div', { style: S.line }, text)
        : h('div', { style: S.empty }, placeholder)
    }

    /** 标签 + 值（值默认等宽）。 */
    function Field ({ label, value, mono }) {
      return h('div', { style: S.field },
        h('span', { style: S.label }, label),
        h('span', { style: mono === false ? { fontSize: '12.5px' } : { fontFamily: C.mono, fontSize: '12.5px' } }, value),
      )
    }

    /** 百分比滑条。valueText 传当前值的可读形式（如 "30%"），不传则只显示标签。 */
    function Slider ({ label, value, min, max, step, hint, valueText, disabled, onChange }) {
      return h('div', { style: S.field },
        h('div', { style: S.sliderHead },
          h('span', { style: S.rowTitle }, label),
          valueText ? h('span', { style: S.sliderValue }, valueText) : null,
        ),
        h('input', {
          type: 'range',
          min,
          max,
          step,
          value: Number(value) || 0,
          style: S.range,
          'aria-label': label,
          disabled,
          onChange: (e) => onChange(Number(e.target.value)),
        }),
        hint ? h('span', { style: S.hint }, hint) : null,
      )
    }

    /** 数据卡片：一个数值 + 一句说明。 */
    function Stat ({ value, label }) {
      return h('div', { style: S.statItem },
        h('div', { style: S.statValue }, value),
        h('div', { style: S.statKey }, label),
      )
    }

    /** 设置页骨架：页头（标题 / 版本 / 自定义徽章 / 状态 / 开关）+ 可选说明 + 内容 + 脚注。 */
    function Page ({ title, version, badge, status, toggle, desc, children, footer }) {
      return h('div', { style: P.page },
        h('div', { style: P.head },
          h('h3', { style: P.title }, title),
          version ? h('span', { style: P.badge }, 'v' + version) : null,
          badge ? h('span', { style: P.badge }, badge) : null,
          h('div', { style: P.headRight },
            status ? h('span', { style: P.meta }, status) : null,
            toggle || null,
          ),
        ),
        desc ? h('p', { style: P.meta }, desc) : null,
        children,
        footer ? h('p', { style: P.footer }, footer) : null,
      )
    }

    /** 内容卡片：标题 + 可选说明 + 标题行右侧操作 + 内容。 */
    function Card ({ title, desc, status, action, children }) {
      return h('section', { style: P.card },
        (title || desc || status || action) ? h('div', { style: P.cardHead },
          (title || status || action) ? h('div', { style: P.cardTitleRow },
            title ? h('h4', { style: P.cardTitle }, title) : null,
            status ? h('span', { style: P.meta }, status) : null,
            action ? h('span', { style: P.cardAction }, action) : null,
          ) : null,
          desc ? h('p', { style: P.cardDesc }, desc) : null,
        ) : null,
        children,
      )
    }

    /** 可折叠分组：标题行 + 折叠内容（收起时保留 DOM，只用 display 隐藏）。 */
    function Section ({ title, hint, open, onToggle, children }) {
      return h('section', { style: P.section },
        h('button', {
          type: 'button',
          style: P.sectionHead,
          'aria-expanded': open ? 'true' : 'false',
          onClick: onToggle,
        },
          h('span', { style: P.sectionTitle }, title),
          hint ? h('span', { style: P.sectionHint }, hint) : null,
          h('span', { style: P.sectionChevron }, open ? '▾' : '▸'),
        ),
        h('div', { style: open ? P.sectionBody : { ...P.sectionBody, display: 'none' } }, children),
      )
    }

    /** 纵向堆叠。 */
    function Stack ({ gap, children }) {
      return h('div', { style: { display: 'grid', gap: gap || '10px' } }, children)
    }

    /** 横向排列，空间不足时换行。 */
    function Inline ({ gap, children }) {
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: gap || '8px', flexWrap: 'wrap' } }, children)
    }

    /** 保存状态行：saving / saved / error；text 为空时不渲染。 */
    function StatusLine ({ state, text }) {
      if (!text) return null
      const style = state === 'error' ? P.bad : state === 'saved' ? P.ok : P.note
      return h('div', { style, role: state === 'error' ? 'alert' : 'status' }, text)
    }

    /** 脚注：存储路径、数据来源等。 */
    function Footer ({ children }) {
      return h('p', { style: P.footer }, children)
    }

    /** 互斥选项组（药丸按钮）。options 为 `[[value, label], ...]`。 */
    function ChipGroup ({ value, options, disabled, onChange }) {
      return h('div', { style: S.chips },
        options.map(([key, label]) => h('button', {
          key,
          type: 'button',
          style: S.chip(value === key),
          'aria-pressed': value === key ? 'true' : 'false',
          disabled,
          onClick: () => onChange(key, label),
        }, label))
      )
    }
    // 模板优先：通用键全部来自 S_BASE，这里只放本插件特有的结构样式。
    /** 操作键帽：把“右键”“左键”这类操作词从说明文字里挑出来，视觉上先看到它。 */
    const KEYCAP = {
      display: 'inline-block', fontFamily: C.mono, fontSize: '11px', lineHeight: 1.4,
      padding: '1px 6px', borderRadius: '4px',
      border: '1px solid ' + C.border, background: 'rgba(130,130,140,0.14)',
    }
    /** 键帽与文字同一行的容器。 */
    const KEYCAP_ROW = { display: 'inline-flex', alignItems: 'center', gap: '6px' }
    const S = {
      ...S_BASE,
    }

    /** 操作键帽：一个短操作词（右键 / 左键），用于在标题里突出操作方式。 */
    function Keycap ({ children }) {
      return h('span', { style: KEYCAP }, children)
    }

    // ═══ 5. 设置页（slot: settings.section）═════════════════════════════
    /** 设置页导航图标：圆环 + 四向刻度（表示“舒适度调节”，跟随 currentColor）。 */
    function SettingsIcon ({ size }) {
      const px = Number(size) || 18
      return h('svg', {
        width: px, height: px, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 7 }),
        h('circle', { cx: 12, cy: 12, r: 2.2 }),
        h('path', { d: 'M12 2.6v1.8M12 19.6v1.8M2.6 12h1.8M19.6 12h1.8' }),
      )
    }

    /** 图钉线框：未置顶。 */
    function PinIcon ({ size }) {
      const px = Number(size) || 16
      return h('svg', {
        width: px, height: px, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M9 4h6l-1 5 4 4v2H6v-2l4-4-1-5z' }),
        h('path', { d: 'M12 15v6' }),
      )
    }

    /** 实心图钉：已置顶。 */
    function PinFilledIcon ({ size }) {
      const px = Number(size) || 16
      return h('svg', {
        width: px, height: px, viewBox: '0 0 24 24', fill: 'currentColor',
        stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('path', { d: 'M9 4h6l-1 5 4 4v2H6v-2l4-4-1-5z' }),
        h('path', { d: 'M12 15v6', fill: 'none', strokeWidth: 1.8, strokeLinecap: 'round' }),
      )
    }

    function SettingsCard () {
      const s = useStore()
      const [msg, setMsg] = useState(null)
      /** 滑条拖动中的本地值（按配置键）：轮询回来之前以它为准，避免拖到一半被旧值弹回。 */
      const [preview, setPreview] = useState({})
      useEffect(() => {
        const keys = Object.keys(preview)
        if (keys.length === 0) return
        const settled = keys.filter((key) => Number(s.settings[key]) === preview[key])
        if (settled.length === 0) return
        setPreview((prev) => {
          const next = { ...prev }
          for (const key of settled) delete next[key]
          return next
        })
      }, [s.settings, preview])

      /**
       * 提示条定时器必须是单例：反复 flash 而不清旧定时器时，旧定时器会在拖拽中途把
       * 提示条移除，下一次 onChange 又插回来——提示条不断占位/让位，页面就上下跳。
       */
      const flashTimer = useRef(null)
      const flash = (text, bad) => {
        setMsg({ text, bad })
        if (flashTimer.current) clearTimeout(flashTimer.current)
        flashTimer.current = window.setTimeout(() => {
          flashTimer.current = null
          setMsg(null)
        }, 2600)
      }

      // 每次保存一个序号：连续改两处时，先发的响应回来不能盖掉后一次的结果
      const saveSeq = useRef(0)
      const persist = useCallback(async (patch, okText) => {
        const seq = ++saveSeq.current
        try {
          await save(patch)
          if (seq !== saveSeq.current) return
          if (okText) flash(okText, false)
        } catch (e) {
          if (seq !== saveSeq.current) return
          flash(t('saveFailed', { error: (e && e.message) || t('stillRunning') }), true)
        }
      }, [])

      /**
       * 滑条的拖拽保存：拖动中只更新本地值，停手 350ms 才写盘，且不弹保存提示。
       * 拖动时逐次保存 + 逐次 flash 会让提示条反复出现，页面高度跟着变。
       * 按配置键合并：连续拖第二个滑条时，前一个尚未落盘的值一起提交。
       */
      const saveTimer = useRef(null)
      const pendingSaves = useRef({})
      const scheduleSave = useCallback((key, value) => {
        pendingSaves.current[key] = value
        if (saveTimer.current) clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(() => {
          saveTimer.current = null
          const patch = pendingSaves.current
          pendingSaves.current = {}
          if (Object.keys(patch).length > 0) void persist(patch)
        }, 350)
      }, [persist])

      // 卸载时清掉两个定时器；拖拽中还没落盘的值立即保存，避免切页丢失
      useEffect(() => () => {
        if (flashTimer.current) clearTimeout(flashTimer.current)
        if (saveTimer.current) {
          clearTimeout(saveTimer.current)
          saveTimer.current = null
          const patch = pendingSaves.current
          pendingSaves.current = {}
          if (Object.keys(patch).length > 0) void persist(patch)
        }
      }, [persist])

      const enabled = Boolean(s.settings.enabled)
      const features = s.features || {}
      const activeCount = Object.values(features).filter(Boolean).length
      const statusText = s.error ? t('statusError', { error: s.error })
        : s.loading ? t('statusLoading')
          : enabled ? t('statusActive', { count: activeCount })
            : t('statusOff')

      /** 功能卡片右侧的开关。 */
      const featureToggle = (key, labelKey) => h(Toggle, {
        on: Boolean(s.settings[key]),
        label: t(labelKey),
        onChange: (v) => persist(
          { [key]: v },
          v ? t('savedFeatureOn') : t('savedFeatureOff'),
        ),
      })

      /** 一张功能卡片：标题 + 说明 + 右侧开关 + 可选子项；titleNode 用于带键帽的自定义标题。 */
      const featureCard = (id, children, titleNode) => {
        const feature = FEATURES.find((item) => item.id === id)
        return h(Card, {
          key: id,
          title: titleNode ?? t(feature.titleKey),
          desc: t(feature.descKey),
          action: featureToggle(feature.settingsKey, feature.titleKey),
          children: children ?? null,
        })
      }

      /**
       * 数值配置的滑条。拖动中只更新本地预览值，停手 350ms 才写盘。
       * 范围必须与宿主 `NUMBER_LIMITS` 一致，否则会出现“页面能拖、服务端拒绝”。
       * @param {string} key - 配置键
       * @param {string} labelKey / hintKey / valueKey - 文案键（valueKey 带 {value}）
       * @param {number} min / max - 与宿主一致的取值范围
       * @param {number} fallback - 设置缺失时的兜底值
       * @param {boolean} disabled - 依赖的开关没开时只读
       */
      const numberSlider = (key, labelKey, hintKey, min, max, fallback, valueKey, disabled) => {
        const raw = Number(s.settings[key])
        const value = preview[key] ?? (Number.isInteger(raw) ? raw : fallback)
        return h(Slider, {
          label: t(labelKey),
          value,
          min,
          max,
          step: 1,
          valueText: t(valueKey, { value }),
          hint: t(hintKey),
          disabled: Boolean(disabled),
          onChange: (v) => {
            setPreview((prev) => ({ ...prev, [key]: v }))
            scheduleSave(key, v)
          },
        })
      }

      return h(Page, {
        title: t('title'),
        version: s.version,
        status: statusText,
        desc: t('desc'),
        footer: t('footer', { path: s.settingsPath || '~/.dsh/dsh-comfort.json' }),
        children: [
          msg ? h(StatusLine, { state: msg.bad ? 'error' : 'saved', text: msg.text }) : null,

          h(Card, {
            title: t('masterTitle'),
            desc: t('masterDesc'),
            action: h(Inline, { gap: '8px' },
              h('span', { style: S.hint }, enabled ? t('on') : t('off')),
              h(Toggle, {
                on: enabled,
                label: t('toggleAll'),
                onChange: (v) => persist({ enabled: v }, v ? t('savedOn') : t('savedOff')),
              }),
            ),
          }),

          h('div', { style: { display: 'grid', gap: '12px' } },
            featureCard('open-native', null, h('span', { style: KEYCAP_ROW },
              h(Keycap, null, t('key.rightClick')),
              h('span', null, t('feature.openNative.titleShort')),
            )),
            featureCard('find', h(Stack, { gap: '12px' },
              h(Row, {
                title: t('feature.find.list'),
                desc: t('feature.find.listDesc'),
                control: featureToggle('findList', 'feature.find.list'),
              }),
              numberSlider(
                'findListLimit', 'feature.find.listLimit', 'feature.find.listLimitHint',
                20, 500, DEFAULT_FIND_LIST_LIMIT, 'find.listLimitValue', !Boolean(s.settings.findList),
              ),
              numberSlider(
                'findContextChars', 'feature.find.contextChars', 'feature.find.contextCharsHint',
                20, 200, DEFAULT_FIND_CONTEXT_CHARS, 'find.contextCharsValue', !Boolean(s.settings.findList),
              ),
            )),
            featureCard('rewind', h(Stack, { gap: '12px' },
              h(Row, {
                title: t('feature.rewind.confirm'),
                desc: t('feature.rewind.confirmDesc'),
                control: featureToggle('rewindConfirm', 'feature.rewind.confirm'),
              }),
              h(Row, {
                title: t('feature.rewindRestore.title'),
                desc: t('feature.rewindRestore.desc'),
                control: featureToggle('rewindRestoreFiles', 'feature.rewindRestore.title'),
              }),
              numberSlider(
                'rewindMaxFileMB', 'feature.rewindRestore.maxSize', 'feature.rewindRestore.maxSizeHint',
                1, 256, DEFAULT_MAX_FILE_MB, 'feature.rewindRestore.maxSizeValue',
                !Boolean(s.settings.rewindRestoreFiles),
              ),
            )),
            featureCard('workspace-order'),
          ),
        ],
      })
    }

    // ═══ 6. 注册 ═══════════════════════════════════════════════════════
    function contribute (ctx, key, options, Component, what) {
      const fail = (e) => console.error(LOG, 'could not register ' + what + ':', e)
      try {
        return ctx.slots.inject(key, () => {
          try {
            return ctx.slots.register(options, Component)
          } catch (e) {
            fail(e)
            return () => {}
          }
        })
      } catch (e) {
        fail(e)
        return () => {}
      }
    }

    const inject = ['slots', 'locale', 'remote', 'remote.session', 'contextMenus']

    /** 交给宿主用系统默认程序打开。返回是否已受理（调用本身是异步的）。 */
    function openWithDefaultApp (ctx, path) {
      const session = ctx.remote && ctx.remote.session
      if (!session || typeof session.openWorkspacePath !== 'function') {
        console.warn(LOG, '宿主缺少 remote.session.openWorkspacePath，已跳过接管')
        return false
      }
      session.openWorkspacePath({ path }).then((result) => {
        if (!(result && (result.opened === true || result.ok === true))) {
          console.warn(LOG, '宿主没有受理原生打开：', path, result)
        }
      }).catch((error) => {
        console.warn(LOG, '原生打开调用异常：', path, error)
      })
      return true
    }

    /**
     * 交付卡片与改动卡统一为：
     *   · 左键：宿主自己的预览 / 审阅；
     *   · 右键：用系统默认程序打开原文件。
     * 任何判断失败都放行，让宿主按原逻辑处理。
     */
    function installCardHooks (ctx) {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return () => {}
      }

      const onContextMenu = (event) => {
        try {
          if (!featureOn('open-native')) return
          const target = event.target
          if (!target || typeof target.closest !== 'function') return

          // present 交付卡片：路径在预览按钮的 title 上
          const presented = target.closest(CARD_SELECTOR)
          if (presented !== null) {
            const previewButton = findPreviewButton(presented)
            if (previewButton === null) return
            // 卡片右下角的动作按钮是独立 <button>：右键它们时放行，走宿主自己的菜单
            const clickedButton = target.closest('button')
            if (clickedButton !== null && clickedButton !== previewButton) return
            const path = pathOf(previewButton)
            if (path === null) return
            if (!openWithDefaultApp(ctx, path)) return
            event.preventDefault()
            event.stopPropagation()
            return
          }

          // 轮末改动卡：路径在 aria-describedby 关联的隐藏节点里
          const card = target.closest(CHANGES_SELECTOR)
          if (card === null) return
          const row = target.closest('button[aria-describedby]')
          if (row === null || !card.contains(row)) return
          const path = pathFromDescription(row)
          if (path === null) return
          if (!openWithDefaultApp(ctx, path)) return

          event.preventDefault()
          event.stopPropagation()
        } catch (error) {
          console.warn(LOG, '卡片右键处理失败：', error)
        }
      }

      document.addEventListener('contextmenu', onContextMenu, true)
      return () => {
        document.removeEventListener('contextmenu', onContextMenu, true)
      }
    }

    function apply (ctx) {
      // 界面文案接入宿主 locale；缺服务时退回内置中文，不让整块 UI 崩掉。
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'dsh-comfort-dicts')
        t = ctx.locale.bind(NS)
      } else {
        console.warn(LOG, t('localeFallback'))
      }

      // 轮询：只在前台刷新，页面隐藏时停手
      ctx.effect(() => {
        refresh()
        const timer = setInterval(() => { if (!document.hidden) refresh() }, POLL_MS)
        const onVisible = () => { if (!document.hidden) refresh() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, 'dsh-comfort-poll')

      // 卡片入口：present 左键 + 改动卡右键
      ctx.effect(() => installCardHooks(ctx), 'dsh-comfort-card-hooks')

      // 置顶项目的视觉标记（图钉 + 标题加粗）：DOM 增强，React 重渲染后由 observer 补回
      ctx.effect(() => {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
          return () => {}
        }
        pinsAlive = true
        ensurePinStyle()
        syncWorkspacePinMarks()
        if (typeof MutationObserver === 'function' && document.body !== null) {
          pinObserver = new MutationObserver(() => schedulePinSync())
          pinObserver.observe(document.body, { childList: true, subtree: true })
        }
        return () => {
          pinsAlive = false
          if (pinObserver !== null) {
            pinObserver.disconnect()
            pinObserver = null
          }
          for (const mark of document.querySelectorAll(`[${PIN_MARK_ATTR}]`)) mark.remove()
          for (const row of document.querySelectorAll(`[${PIN_ROW_ATTR}]`)) row.removeAttribute(PIN_ROW_ATTR)
          document.getElementById(PIN_STYLE_ID)?.remove()
        }
      }, 'dsh-comfort-workspace-pins')

      // 工作区右键菜单：置顶 / 取消置顶（宿主 contextMenus 服务，缺服务时静默跳过）
      ctx.effect(() => {
        if (!ctx.contextMenus || typeof ctx.contextMenus.register !== 'function') return () => {}
        return ctx.contextMenus.register({
          id: 'dsh-comfort.workspace-pin',
          target: 'workspace',
          // 排在“重命名”(100) 之前
          order: 80,
          resolve: ({ workspaceId }) => {
            const pinned = isWorkspacePinned(workspaceId)
            return [{
              id: pinned ? 'unpin' : 'pin',
              label: t(pinned ? 'workspace.unpin' : 'workspace.pin'),
              icon: { key: pinned ? 'comfort.workspace.unpin' : 'comfort.workspace.pin' },
              failureLabel: t('workspace.pinFailed'),
              run: () => setWorkspacePinned(workspaceId, !pinned),
            }]
          },
        })
      }, 'dsh-comfort-workspace-pin')

      // 菜单图标：两个 key 注册到 contextMenu.icon
      if (ctx.slots && typeof ctx.slots.inject === 'function') {
        ctx.effect(() => ctx.slots.inject('contextMenu.icon', function * () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'comfort.workspace.pin' }, PinIcon)
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'comfort.workspace.unpin' }, PinFilledIcon)
        }), 'dsh-comfort-workspace-pin-icons')
      }

      // 功能三：会话内查找（独立 chunk；加载失败只影响查找，不影响其他功能）
      // 总是加载：只在开关打开时加载会让“首次关着、之后开启”必须刷新页面才生效；
      // chunk 内部每次按键都现读 featureOn('find')，关着时不接管。
      if (typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeFind = null
          require.async('./client.find.js')
            .then((mod) => {
              if (disposed) return
              disposeFind = mod.mount(ctx, { t, featureOn, setting })
            })
            .catch((error) => console.warn(LOG, '查找功能加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposeFind === 'function') disposeFind()
          }
        }, 'dsh-comfort-find')
      }

      // 功能四：会话撤回（独立 chunk；加载失败只影响撤回）
      if (featureOn('rewind') && typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeRewind = null
          require.async('./client.rewind.js')
            .then((mod) => {
              if (disposed) return
              disposeRewind = mod.mount(ctx, { t, featureOn, setting })
            })
            .catch((error) => console.warn(LOG, '撤回功能加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposeRewind === 'function') disposeRewind()
          }
        }, 'dsh-comfort-rewind')
      }

      // 历史轮改动文件列表：宿主摘要只在内存，靠插件补显；总是加载，缺数据时组件返回 null
      if (typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeTail = null
          require.async('./client.turn-changes.js')
            .then((mod) => {
              if (disposed) return
              disposeTail = mod.mount(ctx, { t })
            })
            .catch((error) => console.warn(LOG, '历史改动卡加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposeTail === 'function') disposeTail()
          }
        }, 'dsh-comfort-turn-changes')
      }

      // 自研插件一律用 kind: 'list' 的槽位；single 槽位第二个注册会连带杀掉核心插件。
      ctx.effect(
        () => contribute(
          ctx,
          'settings.section',
          { name: 'settings.section', id: 'dsh-comfort', order: 240, locale: NS, label: () => t('nav') },
          SettingsCard,
          'settings.section',
        ),
        'dsh-comfort-settings-section',
      )

      ctx.effect(
        () => contribute(
          ctx,
          'settings.section.icon',
          { name: 'settings.section.icon', id: 'dsh-comfort' },
          SettingsIcon,
          'settings.section.icon',
        ),
        'dsh-comfort-settings-icon',
      )
    }

    return { inject, apply }
  },
})
