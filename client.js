/* global MutationObserver, getComputedStyle */
// dsh-comfort — 浏览器半 / browser half
//
// 两件事：
//   1. 设置页（settings.section）：功能卡 + 总开关，全部无感保存；
//   2. 卡片右键打开：命中 [data-presented-file] / [data-changed-files] 后改调宿主
//      remote.desktopFiles.open({ path })（旧宿主退回 session.openWorkspacePath），
//      交给系统默认程序。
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
    /** 与宿主 STRING_LIMITS.continueWhitelist / continueBlacklist 一致；超长提交会被服务端回退。 */
    const MAX_CONTINUE_LIST_CHARS = 2000

    /** 交付卡片容器标记，由 ui-deliverables 打在 div 上。 */
    const CARD_SELECTOR = '[data-presented-file]'
    /** 卡片里铺满整块的预览按钮：CSS module 类名形如 `<hash>_cardPreview`。 */
    const PREVIEW_BUTTON_SELECTOR = 'button[class*="cardPreview"]'
    /** 轮末改动卡容器；右键在这里接管，左键保持审阅。 */
    const CHANGES_SELECTOR = '[data-changed-files]'
    /** 绝对路径的样子：盘符、UNC 或 POSIX 根。避免把普通 title 文案当路径。 */
    const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

    /**
     * 0.3.0 起原生打开改走 `remote.desktopFiles.open({ path })`；`remote.session.openWorkspacePath`
     * 已在新宿主源码里移除，只在旧宿主上存在。用可选注入拿新命名空间，拿不到时回退旧通道。
     */
    let desktopFiles = null

    /**
     * `remote.session`（0.4 为 `remote:session`）命名空间：撤回后的图片附件回填用（停用的重问同读）。
     * 主插件的静态 inject 不能同时写 0.3 / 0.4 两个键名（另一版本永远等不到，插件会卡在未激活），
     * 所以与 desktopFiles 一样走 `injectRemoteNamespace` 双键注入；未声明该依赖时，
     * Cordis 里访问 `ctx.remote.session` 会直接抛 “cannot get property … without inject”。
     */
    let sessionRemote = null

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
        id: 'turn-changes',
        settingsKey: 'turnChangesEnabled',
        titleKey: 'feature.turnChanges.title',
        descKey: 'feature.turnChanges.desc',
      },
      {
        id: 'plan-auto-enter',
        settingsKey: 'planAutoEnterEnabled',
        titleKey: 'feature.planAutoEnter.title',
        descKey: 'feature.planAutoEnter.desc',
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
      {
        id: 'interrupt-continue',
        settingsKey: 'continueEnabled',
        titleKey: 'feature.continue.title',
        descKey: 'feature.continue.desc',
      },
    ]

    /**
     * 设置页 12 个详情页（顺序固定，与首页四组顺序一致）：详情页标题与冒烟测试均以此为准。
     * 原“简单功能”聚合页拆成 4 个单卡页（rewind / turn-changes / workspace-order / open-native），
     * 标题直接复用卡片标题键，不新增文案键。
     */
    const SETTINGS_PAGES = [
      ['conditional', 'tab.conditional'],
      ['title', 'tab.title'],
      ['plan-mode', 'tab.plan'],
      ['surgery', 'tab.surgery'],
      ['llm', 'tab.llm'],
      ['rewind', 'feature.rewind.title'],
      ['doomLoop', 'tab.doomLoop'],
      ['interrupt-continue', 'tab.continue'],
      ['notify', 'tab.notify'],
      ['turn-changes', 'feature.turnChanges.title'],
      ['workspace-order', 'feature.workspaceOrder.title'],
      ['open-native', 'feature.openNative.title'],
    ]

    /**
     * 首页功能卡片分组（13 张卡，四组 3/3/3/4）：按功能相近 / 联动归组（规则与注入 / LLM 与上下文 /
     * 对话与回合 / 界面与交互）；组内与组间均按模块体量从大到小（口径见审美决策记录 §18）。
     * page 指向 SETTINGS_PAGES 的详情页 id；source 指定状态取自 /state 的 features 还是 modules。
     */
    const HOME_GROUPS = [
      {
        id: 'rules',
        titleKey: 'home.group.rules',
        cards: [
          { id: 'conditional', titleKey: 'tab.conditional', descKey: 'home.card.conditional.desc', page: 'conditional', source: 'module', stateKey: 'conditional' },
          { id: 'title', titleKey: 'tab.title', descKey: 'home.card.title.desc', page: 'title', source: 'module', stateKey: 'title' },
          { id: 'plan-mode', titleKey: 'planMode.cardTitle', descKey: 'home.card.planMode.desc', page: 'plan-mode', source: 'feature', stateKey: 'plan-auto-enter' },
        ],
      },
      {
        id: 'context',
        titleKey: 'home.group.context',
        cards: [
          { id: 'surgery', titleKey: 'tab.surgery', descKey: 'home.card.surgery.desc', page: 'surgery', source: 'feature', stateKey: 'surgery' },
          { id: 'suggest', titleKey: 'home.card.suggest.title', descKey: 'home.card.suggest.desc', page: 'llm', source: 'feature', stateKey: 'suggest' },
          { id: 'optimize', titleKey: 'home.card.optimize.title', descKey: 'home.card.optimize.desc', page: 'llm', source: 'feature', stateKey: 'optimize' },
        ],
      },
      {
        id: 'turn',
        titleKey: 'home.group.turn',
        cards: [
          { id: 'rewind', titleKey: 'feature.rewind.title', descKey: 'home.card.rewind.desc', page: 'rewind', source: 'feature', stateKey: 'rewind' },
          { id: 'doomLoop', titleKey: 'tab.doomLoop', descKey: 'home.card.doomLoop.desc', page: 'doomLoop', source: 'module', stateKey: 'doomLoop' },
          { id: 'interrupt-continue', titleKey: 'feature.continue.title', descKey: 'home.card.continue.desc', page: 'interrupt-continue', source: 'feature', stateKey: 'interrupt-continue' },
        ],
      },
      {
        id: 'ui',
        titleKey: 'home.group.ui',
        cards: [
          { id: 'notify', titleKey: 'tab.notify', descKey: 'home.card.notify.desc', page: 'notify', source: 'module', stateKey: 'notify' },
          { id: 'turn-changes', titleKey: 'feature.turnChanges.title', descKey: 'home.card.turnChanges.desc', page: 'turn-changes', source: 'feature', stateKey: 'turn-changes' },
          { id: 'workspace-order', titleKey: 'feature.workspaceOrder.title', descKey: 'home.card.workspaceOrder.desc', page: 'workspace-order', source: 'feature', stateKey: 'workspace-order' },
          { id: 'open-native', titleKey: 'feature.openNative.title', descKey: 'home.card.openNative.desc', page: 'open-native', source: 'feature', stateKey: 'open-native' },
        ],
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
        'feature.turnChanges.title': '历史轮改动文件',
        'feature.turnChanges.desc': 'DSH 重启或会话重开后，旧回合的改动卡仍列出文件名与增删行数；关掉只隐藏这些持久卡片，已保存的记录保留。',
        'feature.planAutoEnter.title': '自动进入计划模式',
        'feature.planAutoEnter.desc': '允许模型在符合条件时调用 enter_plan_mode 进入 Plan 模式；需要 personal preset 的 planning 组挂载本插件子入口。关闭后该工具不注册。',
        'feature.planAutoEnter.noAutoSidebar': '不自动在侧边栏打开计划',
        'feature.planAutoEnter.noAutoSidebarDesc': '开启后，计划待审时不再自动在右侧打开 Markdown 计划；仍可点计划卡片或“查看全文”手动打开。',
        'planMode.cardTitle': '自动进入计划模式',
        'planMode.cardDesc': '控制何时自动进入 Plan 模式（默认短触发规则）、提示词与侧边栏是否自动打开计划。',
        'planMode.prompt': '计划模式提示词',
        'planMode.promptChars': '{count} / {max} 字符',
        'planMode.promptHint': '默认只含保守的进入触发规则（何时调用 enter_plan_mode）；可按需补充进入后的探索、提问与计划写法。失焦保存，下一次模型请求生效（无需重启 DSH）。留空或点“恢复默认提示词”使用内置默认。',
        'planMode.promptReset': '恢复默认提示词',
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
        'feature.workspaceOrder.pauseOnHover': '悬停时暂停排序',
        'feature.workspaceOrder.pauseOnHoverDesc': '鼠标停在左侧工作区 / 会话列表时不重排，移开后 2 秒再排。',
        'feature.workspaceOrder.turnEndOnly': '只在回合结束时排序',
        'feature.workspaceOrder.turnEndOnlyDesc': '关闭时用户消息与回合结束都会触发；开启后只在每轮回答结束时排序。',
        'feature.continue.title': '中断继续',
        'feature.continue.desc': '回合因临时故障（超时 / 限流 / 服务器错误 / 网络错误 / 空响应 / 流提前结束）中断后，自动补发 continue 继续跑；余额或配额不足默认不续跑。',
        'feature.continue.maxRetries': '最大连续次数',
        'feature.continue.maxRetriesHint': '同一会话连续失败达到该次数后停止续跑；下一回合成功或你手动发消息后重置。',
        'feature.continue.maxRetriesValue': '{value} 次',
        'feature.continue.mode': '名单模式',
        'feature.continue.mode.whitelist': '白名单',
        'feature.continue.mode.blacklist': '黑名单',
        'feature.continue.modeWhitelistDesc': '只续跑名单里列出的错误场景；留空表示不续跑任何错误。',
        'feature.continue.modeBlacklistDesc': '续跑名单之外的错误（不可恢复错误始终排除）。',
        'feature.continue.whitelist': '白名单错误码 / 场景',
        'feature.continue.whitelistHint': '逗号或换行分隔，匹配错误 code（含 cause 链）或错误文本。DSH 常见码：TIMEOUT 超时、RATE_LIMIT 请求限流、SERVER 服务器错误、TRANSPORT 网络错误、EMPTY_RESPONSE 空响应、STREAM_CLOSED 流提前结束、QUOTA 配额已用尽、ACCOUNT_QUOTA 账户余额或配额不足；输出截断（max-tokens）另有开关。',
        'feature.continue.whitelistPlaceholder': '例如 TIMEOUT, RATE_LIMIT',
        'feature.continue.blacklist': '黑名单错误码 / 场景',
        'feature.continue.blacklistHint': '逗号或换行分隔，名单中的错误不续跑。不可恢复错误（AUTH、凭据无效或缺失、上下文超出窗口、请求无效、已中止等）在两种模式下都永不续跑。',
        'feature.continue.blacklistPlaceholder': '例如 QUOTA, ACCOUNT_QUOTA',
        'feature.continue.maxTokens': '输出截断时续跑',
        'feature.continue.maxTokensDesc': '回合因输出达到长度上限结束时也补发 continue；关掉只处理错误。',
        'feature.continue.last': '最近一次续跑：{time} · 第 {count}/{max} 次 · {result}',
        'feature.continue.lastNone': '最近一次续跑：暂无',
        'feature.continue.lastSent': '已发送（{code}）',
        'feature.continue.lastSkipped': '已取消（{code}）',
        'feature.continue.lastFailed': '发送失败（{code}）',
        'feature.continue.current': '当前最高连续失败：{count}/{max}',
        saved: '已保存',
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
        'turnChanges.title': '已编辑 {count} 个文件',
        'turnChanges.singleTitle': '已编辑 {name}',
        'turnChanges.added': '+{count}',
        'turnChanges.deleted': '-{count}',
        'turnChanges.binary': '二进制',
        'turnChanges.oversized': '过大',
        'turnChanges.openReview': '在侧边栏查看本轮改动',
        'turnChanges.all': '全部 {count} 个文件',
        'turnChanges.expandAria': '展开全部 {count} 个改动文件',
        'turnChanges.collapse': '收起',
        'turnChanges.collapseAria': '收起改动文件列表',
        'turnChanges.preview': '在侧边栏预览',
        'turnChanges.viewFile': '查看 {name} 的改动',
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
        'home.nav': '全部功能',
        'home.group.rules': '规则与注入',
        'home.group.context': 'LLM 与上下文',
        'home.group.turn': '对话与回合',
        'home.group.ui': '界面与交互',
        'home.back': '返回首页',
        'home.enter': '进入',
        'home.open': '打开 {title}',
        'home.statusOn': '已启用',
        'home.statusOff': '已关闭',
        'home.count': '{on} / {total} 项启用',
        'home.card.suggest.title': '推荐继续提示词',
        'home.card.optimize.title': '优化输入提示词',
        'home.card.openNative.desc': '交付卡片与轮末改动卡：右键用系统默认程序打开原文件。',
        'home.card.turnChanges.desc': '重启或重开会话后，旧回合的改动文件卡仍然保留。',
        'home.card.rewind.desc': '把一条用户消息及之后内容撤回，原文回到输入框。',
        'home.card.workspaceOrder.desc': '按最近对话时间自动排列左侧工作区；可置顶。',
        'home.card.suggest.desc': '回合结束后在输入框上方推荐 3 条后续提示词。',
        'home.card.optimize.desc': '把输入框草稿改写成更清晰的提示词，可撤销。',
        'home.card.surgery.desc': '给 Agent 压缩上下文的工具：列出、预览、检索与替换旧范围。',
        'home.card.planMode.desc': '自动进入 Plan 模式的提示词、触发与侧栏打开设置。',
        'home.card.continue.desc': '临时故障中断后自动补发 continue 继续跑，支持名单模式。',
        'home.card.notify.desc': '回合完成、中断、出错或提问时发声并可弹通知。',
        'home.card.title.desc': '会话标题规则、来源显示与 Agent 命名指引。',
        'home.card.conditional.desc': '满足条件时按需注入一段约定，条件不变时不重复。',
        'home.card.doomLoop.desc': '检测推理中的重复循环，命中时提醒、截断或响铃。',
        'tab.plan': '计划模式',
        'tab.continue': '中断继续',
        'tab.surgery': '上下文自压缩',
        'tab.llm': 'LLM 辅助',
        'tab.llmLoading': '正在加载 LLM 辅助…',
        'tab.llmError': 'LLM 辅助加载失败：{error}',
        'tab.surgeryLoading': '正在加载上下文压缩…',
        'tab.surgeryError': '上下文压缩加载失败：{error}',
        'tab.notify': '提示音',
        'tab.notifyLoading': '正在加载提示音设置…',
        'tab.notifyError': '提示音设置加载失败：{error}',
        'tab.title': '会话标题',
        'tab.titleLoading': '正在加载会话标题设置…',
        'tab.titleError': '会话标题设置加载失败：{error}',
        'tab.conditional': '条件规则',
        'tab.conditionalLoading': '正在加载条件规则设置…',
        'tab.conditionalError': '条件规则设置加载失败：{error}',
        'tab.doomLoop': '推理死循环防护',
        'tab.doomLoopLoading': '正在加载推理死循环防护…',
        'tab.doomLoopError': '推理死循环防护加载失败：{error}',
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
        'feature.turnChanges.title': 'Turn change history',
        'feature.turnChanges.desc': 'After a DSH restart or reopening a session, old turns still list their changed files and line counts. Turning this off hides only these persistent cards; saved records remain.',
        'feature.planAutoEnter.title': 'Auto-enter plan mode',
        'feature.planAutoEnter.desc': 'Lets the model call enter_plan_mode when eligible to enter Plan mode; requires this plugin sub-entry mounted in the personal preset planning group. When off, the tool is not registered.',
        'feature.planAutoEnter.noAutoSidebar': 'Do not auto-open plans in sidebar',
        'feature.planAutoEnter.noAutoSidebarDesc': 'When on, a pending plan no longer opens automatically as a Markdown tab on the right; you can still open it from the plan card or View full plan.',
        'planMode.cardTitle': 'Plan mode',
        'planMode.cardDesc': 'Controls when to enter Plan mode automatically (short conservative triggers by default), the prompt, and whether the plan opens automatically in the sidebar.',
        'planMode.prompt': 'Plan mode prompt',
        'planMode.promptChars': '{count} / {max} chars',
        'planMode.promptHint': 'By default this only contains conservative entry triggers (when to call enter_plan_mode); add exploration, asking, and plan-writing guidance if needed. Saved on blur and takes effect on the next model request without restarting DSH. Leave blank or click Restore to use the built-in default.',
        'planMode.promptReset': 'Restore default prompt',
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
        'feature.workspaceOrder.pauseOnHover': 'Pause while hovering',
        'feature.workspaceOrder.pauseOnHoverDesc': 'Keep the sidebar still while the pointer is over the workspace or session list; reorder 2 seconds after it leaves.',
        'feature.workspaceOrder.turnEndOnly': 'Sort at turn end only',
        'feature.workspaceOrder.turnEndOnlyDesc': 'Off: both your message and the turn end trigger a reorder. On: only the end of a reply does.',
        'feature.continue.title': 'Continue on interrupt',
        'feature.continue.desc': 'When a turn stops on a temporary failure (timeout, rate limit, server error, network error, empty response, or stream closed), send continue automatically; quota or balance exhaustion is not continued by default.',
        'feature.continue.maxRetries': 'Consecutive limit',
        'feature.continue.maxRetriesHint': 'Stop continuing after this many consecutive failures; a successful turn or your own message resets the count.',
        'feature.continue.maxRetriesValue': '{value}',
        'feature.continue.mode': 'List mode',
        'feature.continue.mode.whitelist': 'Whitelist',
        'feature.continue.mode.blacklist': 'Blacklist',
        'feature.continue.modeWhitelistDesc': 'Continue only the errors listed below; an empty list continues nothing.',
        'feature.continue.modeBlacklistDesc': 'Continue every error not listed below (unrecoverable errors are always excluded).',
        'feature.continue.whitelist': 'Whitelist codes / scenarios',
        'feature.continue.whitelistHint': 'Comma or newline separated; matched against error code (including the cause chain) or error text. Common DSH codes: TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED, QUOTA, ACCOUNT_QUOTA; output truncation (max-tokens) has its own switch.',
        'feature.continue.whitelistPlaceholder': 'e.g. TIMEOUT, RATE_LIMIT',
        'feature.continue.blacklist': 'Blacklist codes / scenarios',
        'feature.continue.blacklistHint': 'Comma or newline separated; matching errors are not continued. Unrecoverable errors (AUTH, invalid or missing credentials, context window exceeded, invalid request, aborted, etc.) are never continued in either mode.',
        'feature.continue.blacklistPlaceholder': 'e.g. QUOTA, ACCOUNT_QUOTA',
        'feature.continue.maxTokens': 'Continue on output truncation',
        'feature.continue.maxTokensDesc': 'Also send continue when a turn stops at the length limit; off handles errors only.',
        'feature.continue.last': 'Last continue: {time} · attempt {count}/{max} · {result}',
        'feature.continue.lastNone': 'Last continue: none',
        'feature.continue.lastSent': 'sent ({code})',
        'feature.continue.lastSkipped': 'skipped ({code})',
        'feature.continue.lastFailed': 'send failed ({code})',
        'feature.continue.current': 'Highest consecutive failures: {count}/{max}',
        saved: 'Saved',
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
        'turnChanges.title': 'Edited {count} files',
        'turnChanges.singleTitle': 'Edited {name}',
        'turnChanges.added': '+{count}',
        'turnChanges.deleted': '-{count}',
        'turnChanges.binary': 'binary',
        'turnChanges.oversized': 'too large',
        'turnChanges.openReview': 'Review this turn’s changes in the sidebar',
        'turnChanges.all': 'All {count} files',
        'turnChanges.expandAria': 'Show all {count} changed files',
        'turnChanges.collapse': 'Collapse',
        'turnChanges.collapseAria': 'Collapse changed files',
        'turnChanges.preview': 'Preview in sidebar',
        'turnChanges.viewFile': 'View changes to {name}',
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
        'home.nav': 'All features',
        'home.group.rules': 'Rules & injection',
        'home.group.context': 'LLM & context',
        'home.group.turn': 'Conversation & turns',
        'home.group.ui': 'Interface & interaction',
        'home.back': 'Back to home',
        'home.enter': 'Open',
        'home.open': 'Open {title}',
        'home.statusOn': 'Enabled',
        'home.statusOff': 'Disabled',
        'home.count': '{on} / {total} enabled',
        'home.card.suggest.title': 'Suggested follow-ups',
        'home.card.optimize.title': 'Optimize prompt draft',
        'home.card.openNative.desc': 'Deliverable and turn-end change cards: right-click opens the original file in the system default app.',
        'home.card.turnChanges.desc': 'After a restart or reopening a session, old turns keep their changed-file cards.',
        'home.card.rewind.desc': 'Withdraw a user message and everything after; the text returns to the composer.',
        'home.card.workspaceOrder.desc': 'Orders workspaces by recent activity; pin to opt out.',
        'home.card.suggest.desc': 'Suggests three follow-up prompts above the composer after a turn.',
        'home.card.optimize.desc': 'Rewrites the composer draft into a clearer prompt, undoable.',
        'home.card.surgery.desc': 'Gives the agent tools to list, preview, search, and compact old context ranges.',
        'home.card.planMode.desc': 'Prompt, entry triggers, and sidebar behavior for automatic Plan mode.',
        'home.card.continue.desc': 'Sends continue automatically after transient failures, with allow/deny lists.',
        'home.card.notify.desc': 'Chimes and can toast when a turn finishes, is interrupted, fails, or asks a question.',
        'home.card.title.desc': 'Session title rules, origin display, and agent naming guidance.',
        'home.card.conditional.desc': 'Injects a block when conditions match; unchanged text is not re-injected.',
        'home.card.doomLoop.desc': 'Detects repetitive reasoning loops and nudges, cuts, or chimes on a hit.',
        'tab.plan': 'Plan mode',
        'tab.continue': 'Auto-continue',
        'tab.surgery': 'Context compaction',
        'tab.llm': 'LLM assist',
        'tab.llmLoading': 'Loading LLM assist…',
        'tab.llmError': 'Failed to load LLM assist: {error}',
        'tab.surgeryLoading': 'Loading context compaction…',
        'tab.surgeryError': 'Failed to load context compaction: {error}',
        'tab.notify': 'Notify',
        'tab.notifyLoading': 'Loading notification settings…',
        'tab.notifyError': 'Failed to load notification settings: {error}',
        'tab.title': 'Session title',
        'tab.titleLoading': 'Loading session title settings…',
        'tab.titleError': 'Failed to load session title settings: {error}',
        'tab.conditional': 'Conditional rules',
        'tab.conditionalLoading': 'Loading conditional rule settings…',
        'tab.conditionalError': 'Failed to load conditional rule settings: {error}',
        'tab.doomLoop': 'Doom loop guard',
        'tab.doomLoopLoading': 'Loading doom loop guard…',
        'tab.doomLoopError': 'Failed to load doom loop guard: {error}',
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
    /** 最近一次 apply 的客户端上下文，懒加载的设置页 chunk 挂载时复用。 */
    let pluginCtx = null
    let extraPanelsDisposed = false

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
        turnChangesEnabled: true,
        planAutoEnterEnabled: true,
        planAutoEnterPrompt: '',
        planSuppressSidebarOpen: false,
        rewindEnabled: true,
        rewindConfirm: true,
        rewindRestoreFiles: false,
        rewindMaxFileMB: 16,
        autoOrderWorkspaces: true,
        autoOrderTurnEndOnly: false,
        autoOrderPauseOnHover: true,
        continueEnabled: true,
        continueMaxRetries: 20,
        continueFilterMode: 'whitelist',
        continueWhitelist: 'TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED',
        continueBlacklist: 'QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR',
        continueMaxTokens: true,
        continueMessage: 'continue',
      },
      features: {
        'open-native': true,
        'turn-changes': true,
        'plan-auto-enter': true,
        rewind: true,
        'rewind-restore': false,
        'workspace-order': true,
        'interrupt-continue': true,
      },
      /** 并入模块（notify / title / conditional）的启停摘要，由 /state 返回。 */
      modules: {},
      continue: { enabled: true, retryCount: 0, maxRetries: 20, pending: false, last: null },
      /** 置顶的工作区 id，按置顶先后；右键菜单据此显示“置顶 / 取消置顶”。 */
      pinnedWorkspaces: [],
      settingsPath: '',
      planPrompt: null,
    }
    const listeners = new Set()
    const emit = () => { for (const fn of listeners) fn(state) }
    /** 供独立 chunk 订阅状态变化（如历史轮改动卡的显示开关）。 */
    function subscribeState (listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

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
          modules: j.modules || state.modules || {},
          pinnedWorkspaces: Array.isArray(j.pinnedWorkspaces) ? j.pinnedWorkspaces : state.pinnedWorkspaces,
          settingsPath: j.settingsPath || state.settingsPath,
          continue: j.continue || state.continue,
          planPrompt: j.planPrompt || state.planPrompt,
        }
      } catch (e) {
        state = { ...state, loading: false, error: (e && e.message) || '无法连接宿主路由' }
      }
      emit()
      workspaceHoverHold?.sync()
      syncWorkspacePinMarks()
    }

    /**
     * 设置写入串行化：模式切换会先因 textarea 失焦提交旧名单，再提交新模式（两个 /set），
     * 并发写入的响应乱序会用旧整份 settings 覆盖新状态，界面短暂回滚到改前值。
     */
    let saveQueue = Promise.resolve()
    async function save (patch) {
      const run = async () => {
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
          modules: j.modules || state.modules || {},
          settingsPath: j.settingsPath || state.settingsPath,
          continue: j.continue || state.continue,
          planPrompt: j.planPrompt || state.planPrompt,
          error: null,
        }
        emit()
        workspaceHoverHold?.sync()
        return j
      }
      const result = saveQueue.then(run, run)
      saveQueue = result.catch(() => {})
      return result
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

    /** 侧栏悬停控制器：设置变化时用于立即释放挂起。 */
    let workspaceHoverHold = null

    /**
     * 侧栏悬停挂起：鼠标位于 `[data-sidebar-list-area]` 时让 Host 暂停自动排序。
     * 进入发 held:true（TTL 15s），停留期间每 5s 续期；离开 / 页面隐藏 / 卸载时 held:false。
     * 只在总开关、工作区排序与“悬停时暂停”都开启时发送。
     */
    function installWorkspaceHoverHold () {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function'
        || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return { sync: () => {}, dispose: () => {} }
      }
      const LIST_AREA = '[data-sidebar-list-area]'
      const TTL_MS = 15000
      const HEARTBEAT_MS = 5000
      let held = false
      let heartbeat = null
      const post = (body) => {
        try {
          void fetch(`${API}/workspace/hold`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }).catch(() => {})
        } catch {
          /* fetch 不可用时静默跳过（测试 / 非浏览器环境） */
        }
      }
      const allowed = () => featureOn('workspace-order') && setting('autoOrderPauseOnHover', true) !== false
      const inList = (node) => node != null && typeof node.closest === 'function' && node.closest(LIST_AREA) !== null
      const sendHold = () => post({ held: true, ttlMs: TTL_MS })
      const start = () => {
        if (held) return
        held = true
        sendHold()
        heartbeat = setInterval(sendHold, HEARTBEAT_MS)
      }
      const stop = () => {
        if (!held) return
        held = false
        if (heartbeat !== null) {
          clearInterval(heartbeat)
          heartbeat = null
        }
        post({ held: false })
      }
      const onOver = (event) => {
        if (allowed() && inList(event.target)) start()
      }
      const onOut = (event) => {
        if (!held) return
        if (inList(event.target) && !inList(event.relatedTarget)) stop()
      }
      const onVisibility = () => { if (document.hidden) stop() }
      const onPageHide = () => stop()
      document.addEventListener('pointerover', onOver, true)
      document.addEventListener('pointerout', onOut, true)
      document.addEventListener('visibilitychange', onVisibility)
      window.addEventListener('pagehide', onPageHide)
      return {
        sync: () => { if (!allowed()) stop() },
        dispose: () => {
          document.removeEventListener('pointerover', onOver, true)
          document.removeEventListener('pointerout', onOut, true)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('pagehide', onPageHide)
          stop()
        },
      }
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

    /** LLM 体验优化面板 chunk 的加载状态：单设置页里作为“LLM 辅助”详情页的内容。 */
    let llmPanelComponent = null
    let llmPanelError = null
    const llmPanelListeners = new Set()
    const llmPanelSnapshot = () => ({ Component: llmPanelComponent, error: llmPanelError })
    function setLlmPanel (Component, error) {
      llmPanelComponent = typeof Component === 'function' ? Component : null
      llmPanelError = typeof error === 'string' && error !== '' ? error : null
      const snap = llmPanelSnapshot()
      for (const fn of [...llmPanelListeners]) fn(snap)
    }
    function useLlmPanel () {
      const [snap, setSnap] = useState(llmPanelSnapshot)
      useEffect(() => {
        llmPanelListeners.add(setSnap)
        setSnap(llmPanelSnapshot())
        return () => { llmPanelListeners.delete(setSnap) }
      }, [])
      return snap
    }

    // ── 并入原独立插件的设置面板（提示音 / 会话标题 / 条件规则 / 推理死循环防护）：按详情页首次激活时懒加载 chunk ──
    const EXTRA_PANEL_DEFS = {
      notify: { chunk: './client.notify.js' },
      title: { chunk: './client.title.js' },
      conditional: { chunk: './client.conditional.js' },
      doomLoop: { chunk: './client.doom-loop.js' },
    }
    const extraPanels = {}
    for (const id of Object.keys(EXTRA_PANEL_DEFS)) {
      extraPanels[id] = { Component: null, error: null, loading: false, listeners: new Set() }
    }
    function extraPanelSnapshot (id) {
      const panel = extraPanels[id]
      return { Component: panel.Component, error: panel.error }
    }
    function setExtraPanel (id, Component, error) {
      const panel = extraPanels[id]
      if (!panel) return
      panel.Component = typeof Component === 'function' ? Component : null
      panel.error = typeof error === 'string' && error !== '' ? error : null
      const snap = extraPanelSnapshot(id)
      for (const fn of [...panel.listeners]) fn(snap)
    }
    function useExtraPanel (id) {
      const [snap, setSnap] = useState(() => extraPanelSnapshot(id))
      useEffect(() => {
        const panel = extraPanels[id]
        panel.listeners.add(setSnap)
        setSnap(extraPanelSnapshot(id))
        return () => { panel.listeners.delete(setSnap) }
      }, [id])
      return snap
    }
    function ensureExtraPanel (id) {
      const def = EXTRA_PANEL_DEFS[id]
      const panel = extraPanels[id]
      if (!def || !panel || panel.loading || panel.Component || extraPanelsDisposed) return
      if (typeof require !== 'function' || typeof require.async !== 'function') {
        setExtraPanel(id, null, 'require.async unavailable')
        return
      }
      panel.loading = true
      require.async(def.chunk)
        .then((mod) => {
          panel.loading = false
          if (extraPanelsDisposed) return
          if (!mod || typeof mod.SettingsPanel !== 'function') throw new Error('SettingsPanel missing')
          if (typeof mod.mount === 'function' && pluginCtx) mod.mount(pluginCtx)
          setExtraPanel(id, mod.SettingsPanel, null)
        })
        .catch((error) => {
          panel.loading = false
          if (!extraPanelsDisposed) setExtraPanel(id, null, error && error.message ? error.message : String(error))
        })
    }

    // ═══ 4. 样式（只用主题 token，全部带 fallback）══════════════════════
    // @ui-kit v1.5.0  共享 UI 基座（源：plugins/_shared/ui-kit.js；改源后重新复制本段）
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

    // 用户系统开启“减少动态效果”时，关闭所有过渡；组件样式函数里用 motion(...) 包裹 transition。
    const REDUCED_MOTION = typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const motion = (value) => (REDUCED_MOTION ? 'none' : value)

    // ═════════════════════════ [S_BASE] 通用样式 ═════════════════════════
    // 插件用 `{ ...S_BASE, ...特有键 }` 组装自己的 S，特有键不要回填本文件。
    const S_BASE = {
      card: { border: '1px solid ' + C.border, borderRadius: C.radius, padding: '14px 16px', display: 'grid', gap: '12px', color: C.text, boxSizing: 'border-box' },
      head: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      title: { fontSize: '14px', fontWeight: 600, margin: 0, letterSpacing: '0.01em' },
      badge: { fontSize: '12px', color: C.dim, border: '1px solid ' + C.border, borderRadius: '999px', padding: '2px 8px', fontVariantNumeric: 'tabular-nums' },
      status: { marginLeft: 'auto', fontSize: '12px', color: C.dim },
      desc: { margin: 0, fontSize: '12.5px', lineHeight: 1.65, color: C.dim },
      /* 行布局自适应：空间不够时控件整体换到下一行，而不是把标题挤成一字一列 */
      row: { display: 'flex', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' },
      rowText: { display: 'grid', gap: '3px', flex: '1 1 200px', minWidth: '180px' },
      rowTitle: { fontSize: '13px', fontWeight: 550, lineHeight: 1.5 },
      rowDesc: { fontSize: '12px', color: C.dim, lineHeight: 1.55 },
      field: { display: 'grid', gap: '4px' },
      label: { fontSize: '12px', color: C.dim },
      hint: { fontSize: '12px', color: C.dim, lineHeight: 1.55 },
      inline: { display: 'flex', alignItems: 'center', gap: '8px', flex: '0 1 auto', flexWrap: 'wrap', justifyContent: 'flex-end' },
      toggle: (on) => ({
        width: '40px', height: '24px', padding: 0, boxSizing: 'border-box', borderRadius: '999px',
        border: '1px solid ' + (on ? C.accent : C.border),
        background: on ? C.accent : 'rgba(130,130,140,0.22)', position: 'relative', cursor: 'pointer',
        flex: 'none', marginTop: '1px', transition: motion('background 160ms ease, border-color 160ms ease'),
      }),
      knob: (on) => ({
        position: 'absolute', top: '2px', left: on ? '18px' : '2px', width: '18px', height: '18px',
        borderRadius: '50%', background: '#fff', transition: motion('left 160ms ease'),
      }),
      chip: (on) => ({
        padding: '4px 11px', fontSize: '12px', lineHeight: 1.4, borderRadius: '999px', cursor: 'pointer',
        border: '1px solid ' + (on ? C.accent : C.border),
        background: on ? C.surface : 'transparent',
        color: on ? C.text : C.dim,
        fontWeight: on ? 600 : 400,
        boxShadow: on ? 'inset 0 0 0 1px ' + C.accent : 'none',
        transition: motion('background 120ms ease, border-color 120ms ease, color 120ms ease, box-shadow 120ms ease'),
      }),
      chips: { display: 'flex', gap: '6px', flexWrap: 'wrap', minWidth: 0, alignItems: 'center' },
      panel: { background: C.surface, border: '1px solid ' + C.border, borderRadius: C.radiusSm, padding: '12px 14px', display: 'grid', gap: '10px' },
      input: {
        width: '110px', padding: '6px 8px', fontSize: '13px', textAlign: 'right', boxSizing: 'border-box',
        border: '1px solid ' + C.border, borderRadius: C.radiusSm, background: C.surface, color: C.text,
      },
      textarea: {
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.65, padding: '10px 12px',
        resize: 'vertical', border: '1px solid ' + C.border, borderRadius: C.radiusSm,
        background: C.surface, color: C.text, minHeight: '56px', width: '100%', boxSizing: 'border-box',
      },
      /* 文本输入：与 textarea 同族的全宽、等宽、左对齐；行内需要伸缩时在使用处加 flex */
      textInput: {
        width: '100%', boxSizing: 'border-box',
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.6, padding: '8px 10px',
        border: '1px solid ' + C.border, borderRadius: C.radiusSm,
        background: C.surface, color: C.text,
      },
      btn: (disabled) => ({
        padding: '6px 12px', fontSize: '13px', lineHeight: 1.4, borderRadius: C.radiusSm,
        border: '1px solid ' + C.border, background: 'transparent', color: C.text,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, flex: 'none',
      }),
      link: { fontSize: '13px', lineHeight: 1.4, padding: '6px 12px', borderRadius: C.radiusSm, border: '1px solid ' + C.border, background: 'transparent', color: C.text, cursor: 'pointer' },
      line: {
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.65, wordBreak: 'break-all',
        background: C.surface, border: '1px solid ' + C.border, borderRadius: C.radiusSm, padding: '9px 11px', color: C.text,
      },
      empty: { fontSize: '12.5px', color: C.dim, fontStyle: 'italic' },
      msg: (bad) => ({ fontSize: '12.5px', color: bad ? C.danger : C.dim, lineHeight: 1.55, fontWeight: bad ? 500 : 400 }),
      foot: { fontSize: '12px', color: C.dim, lineHeight: 1.65, margin: 0 },
      mono: { fontFamily: C.mono, wordBreak: 'break-all', fontVariantNumeric: 'tabular-nums' },
      statItem: { display: 'grid', gap: '2px' },
      statValue: { fontSize: '18px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.01em' },
      statKey: { fontSize: '12px', color: C.dim },
      range: { width: '100%', accentColor: C.accent, cursor: 'pointer' },
      sliderHead: { display: 'flex', alignItems: 'baseline', gap: '8px', justifyContent: 'space-between' },
      sliderValue: { fontSize: '13px', fontWeight: 600, fontFamily: C.mono, fontVariantNumeric: 'tabular-nums' },
    }

    // ═════════════════════════ [P] 页面骨架样式 ═════════════════════════
    // 页面骨架（Page / Card / Section / Footer）用 P，不并入插件的 S。
    // 插件无法通过覆盖 S 改变页面层级，各接入插件的设置页因此保持同构。
    const P = {
      page: { display: 'grid', gap: '16px', color: C.text },
      head: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', paddingBottom: '10px', borderBottom: '1px solid ' + C.border },
      title: { fontSize: '18px', fontWeight: 600, margin: 0, lineHeight: 1.3, letterSpacing: '-0.01em' },
      meta: { fontSize: '12px', color: C.dim },
      headRight: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' },
      badge: { fontSize: '12px', color: C.dim, border: '1px solid ' + C.border, borderRadius: '999px', padding: '2px 8px', fontVariantNumeric: 'tabular-nums' },
      card: {
        border: '1px solid ' + C.border, borderRadius: C.radius, padding: '14px 16px',
        display: 'grid', gap: '12px', boxSizing: 'border-box',
      },
      cardHead: { display: 'grid', gap: '4px' },
      cardTitleRow: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      cardTitle: { fontSize: '14px', fontWeight: 600, margin: 0 },
      cardAction: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      cardDesc: { margin: 0, fontSize: '12.5px', lineHeight: 1.65, color: C.dim },
      section: { border: '1px solid ' + C.border, borderRadius: C.radiusSm, background: C.surface, padding: '12px 14px', display: 'grid', gap: '10px' },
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
      ok: { fontSize: '12.5px', color: C.ok, lineHeight: 1.55 },
      bad: { fontSize: '12.5px', color: C.danger, lineHeight: 1.55 },
      note: { fontSize: '12.5px', color: C.dim, lineHeight: 1.55 },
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
          h('span', { style: P.sectionChevron }, open ? 'v' : '>'),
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
      const base = state === 'error' ? P.bad : state === 'saved' ? P.ok : P.note
      const color = state === 'error' ? C.danger : state === 'saved' ? C.ok : C.border
      const style = { ...base, borderLeft: '2px solid ' + color, paddingLeft: '8px' }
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
      padding: '2px 6px', borderRadius: C.radiusSm, fontVariantNumeric: 'tabular-nums',
      border: '1px solid ' + C.border, background: C.surface,
    }
    /** 键帽与文字同一行的容器。 */
    const KEYCAP_ROW = { display: 'inline-flex', alignItems: 'center', gap: '6px' }
    /** 首页两列网格与详情面板切换样式（首页为功能目录，详情页顶部为返回首页导航）。 */
    const PAGE_PANEL = { display: 'grid', gap: '16px' }
    const PAGE_PANEL_HIDDEN = { display: 'none' }
    const S = {
      ...S_BASE,
      pagePanel: PAGE_PANEL,
      pagePanelHidden: PAGE_PANEL_HIDDEN,
      homeView: { display: 'grid', gap: '18px' },
      homeGroup: { display: 'grid', gap: '10px' },
      homeGroupHead: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      homeGroupTitle: { fontSize: '14px', fontWeight: 600, margin: 0, lineHeight: 1.4 },
      homeGroupCount: { marginLeft: 'auto', fontSize: '12px', color: C.dim, fontVariantNumeric: 'tabular-nums' },
      homeGrid: { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' },
      homeCard: {
        ...P.card,
        textAlign: 'left',
        cursor: 'pointer',
        background: 'transparent',
        color: C.text,
        fontFamily: 'inherit',
        width: '100%',
        alignSelf: 'stretch',
        gridTemplateRows: 'auto 1fr auto',
      },
      homeCardTitle: { fontSize: '14px', fontWeight: 600, lineHeight: 1.4 },
      homeCardDesc: { fontSize: '12.5px', lineHeight: 1.6, color: C.dim },
      homeCardFoot: { display: 'flex', alignItems: 'center', gap: '8px' },
      homeCardStatus: { fontSize: '12px', color: C.dim, flex: '1 1 auto' },
      homeCardEnter: { fontSize: '12px', color: C.text, fontWeight: 500, whiteSpace: 'nowrap' },
      detailNav: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      detailBack: {
        ...S_BASE.link,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '5px 8px',
        lineHeight: 0,
      },
      detailTitle: { fontSize: '14px', fontWeight: 600, margin: 0, lineHeight: 1.4 },
      detailShell: PAGE_PANEL,
      planPrompt: { ...S_BASE.textarea, minHeight: '180px' },
      promptBar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'space-between' },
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

    /** 返回箭头：线条风格与设置页图标一致，描边跟随 currentColor，自动适配亮 / 暗主题。 */
    function BackArrowIcon ({ size }) {
      const px = Number(size) || 16
      return h('svg', {
        width: px, height: px, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M19 12H5' }),
        h('path', { d: 'M11 6l-6 6 6 6' }),
      )
    }

    /** 详情页返回栏：返回箭头按钮 + 当前页标题；十二个详情页共用这一份，模块内部不各自实现返回入口。 */
    function DetailNav ({ title, onBack }) {
      return h('div', { style: S.detailNav, 'data-comfort-detail-nav': '' },
        h('button', {
          type: 'button',
          style: S.detailBack,
          'aria-label': t('home.back'),
          title: t('home.back'),
          'data-comfort-home-back': '',
          onClick: onBack,
        }, h(BackArrowIcon, { size: 16 })),
        h('h4', { style: S.detailTitle }, title),
      )
    }

    /**
     * 详情页壳：返回栏固定在内容最上方，页面级保存/错误提示渲染在返回栏之后，
     * 避免提示条出现时把返回按钮往下推；各 chunk 面板内的状态行保持在内容区顶部（返回栏下方）。
     * 面板常驻 DOM 仅用 hidden 切换，保留未提交草稿。
     */
    function DetailShell ({ active, title, onBack, notice, children }) {
      return h('div', {
        key: 'detail-shell',
        hidden: !active,
        style: active ? S.detailShell : S.pagePanelHidden,
      },
        active ? h(DetailNav, { title, onBack }) : null,
        active ? notice || null : null,
        children,
      )
    }

    /**
     * 首页滚动位置：宿主设置页的滚动容器随机型 / 版本而异（祖先中某个 overflow 面板，或文档滚动元素），
     * 不能按类名写死。沿祖先链找第一个“正在滚动”的纵向容器；没有就取可滚动的那个，再不行取文档滚动元素。
     * @returns {{ el: Element, top: number } | null}
     */
    function captureScrollState (node) {
      if (typeof document === 'undefined') return null
      let el = node ? node.parentElement : null
      let scrollable = null
      while (el) {
        let overflowY = ''
        try {
          overflowY = typeof getComputedStyle === 'function' ? getComputedStyle(el).overflowY : ''
        } catch { /* 取不到样式就跳过这一层 */ }
        const canScroll = (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
          el.scrollHeight > el.clientHeight
        if (canScroll) {
          if (el.scrollTop > 0) return { el, top: el.scrollTop }
          if (scrollable === null) scrollable = el
        }
        el = el.parentElement
      }
      const doc = document.scrollingElement || document.documentElement || null
      if (doc && doc.scrollTop > 0) return { el: doc, top: doc.scrollTop }
      if (scrollable !== null) return { el: scrollable, top: 0 }
      return doc ? { el: doc, top: 0 } : null
    }

    /** 从详情页返回首页时，刚点过的卡片边框闪烁 2 秒（keyframes 一次性注入，插件卸载时移除）。 */
    const CARD_FLASH_STYLE_ID = 'dsh-comfort-card-flash-style'
    function ensureCardFlashStyle () {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
      if (typeof document.head === 'undefined' || typeof document.createElement !== 'function') return
      if (document.getElementById(CARD_FLASH_STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = CARD_FLASH_STYLE_ID
      style.textContent = [
        '@keyframes dsh-comfort-card-flash {',
        '  0%, 20%, 40%, 60%, 80%, 100% { border-color: var(--dsw-alias-border-subtle, rgba(130,130,140,0.28)); box-shadow: 0 0 0 0 transparent; }',
        '  10%, 30%, 50%, 70%, 90% { border-color: var(--dsw-alias-accent, #4f7cff); box-shadow: 0 0 0 2px var(--dsw-alias-accent, #4f7cff); }',
        '}',
      ].join('\n')
      document.head.appendChild(style)
    }

    function SettingsCard () {
      const s = useStore()
      const [view, setView] = useState('home')
      const viewTopRef = useRef(null)
      /** 首页卡片菜单的滚动位置 / 刚点过的卡片：从详情页返回时恢复滚动并闪烁它的边框。 */
      const homeRef = useRef(null)
      const savedHomeScroll = useRef(null)
      const lastCardRef = useRef(null)
      const [flashCard, setFlashCard] = useState(null)
      const flashCardTimer = useRef(null)
      const llmPanel = useLlmPanel()
      const notifyPanel = useExtraPanel('notify')
      const titlePanel = useExtraPanel('title')
      const conditionalPanel = useExtraPanel('conditional')
      const doomLoopPanel = useExtraPanel('doomLoop')
      useEffect(() => {
        if (Object.prototype.hasOwnProperty.call(EXTRA_PANEL_DEFS, view)) ensureExtraPanel(view)
      }, [view])
      // 视图切换：进详情页滚到顶部；从详情页回首页恢复离开前的滚动位置（不滚回顶部）。
      useEffect(() => {
        if (view === 'home' && savedHomeScroll.current !== null) {
          const saved = savedHomeScroll.current
          savedHomeScroll.current = null
          if (saved.el) saved.el.scrollTop = saved.top
          return
        }
        const node = viewTopRef.current
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' })
      }, [view])
      const [msg, setMsg] = useState(null)
      /** 滑条拖动中的本地值（按配置键）：轮询回来之前以它为准，避免拖到一半被旧值弹回。 */
      const [preview, setPreview] = useState({})
      /** 当前模式名单文本框的草稿：{ mode, text }；失焦才保存，避免轮询盖掉正在输入的内容。 */
      const [listDraft, setListDraft] = useState(null)
      /** 计划模式提示词草稿：失焦保存；轮询回来时以草稿优先，避免输入被覆盖。 */
      const [planPromptDraft, setPlanPromptDraft] = useState(null)
      /** 同一草稿的 ref：卸载清理时用来补一次保存（cleanup 闭包读不到最新 state）。 */
      const listDraftRef = useRef(null)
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
          if (seq !== saveSeq.current) return false
          if (okText) flash(okText, false)
          return true
        } catch (e) {
          if (seq !== saveSeq.current) return false
          flash(t('saveFailed', { error: (e && e.message) || t('stillRunning') }), true)
          return false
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
        if (flashCardTimer.current) clearTimeout(flashCardTimer.current)
        if (saveTimer.current) {
          clearTimeout(saveTimer.current)
          saveTimer.current = null
          const patch = pendingSaves.current
          pendingSaves.current = {}
          if (Object.keys(patch).length > 0) void persist(patch)
        }
        // 名单草稿未失焦就切走页面：补一次保存（persist 会 flash，已卸载，直接用 save）
        if (listDraftRef.current !== null) {
          const draft = listDraftRef.current
          listDraftRef.current = null
          const key = draft.mode === 'blacklist' ? 'continueBlacklist' : 'continueWhitelist'
          if (draft.text !== String(state.settings[key] || '')) {
            void save({ [key]: draft.text }).catch(() => {})
          }
        }
      }, [persist])

      const cont = s.continue || {}
      const lastContinue = cont.last
      const formatCode = (last) => {
        if (!last) return ''
        const code = String(last.code || '')
        const label = typeof last.codeLabel === 'string' ? last.codeLabel : ''
        return label ? `${label}（${code}）` : code
      }
      const lastContinueText = lastContinue
        ? t('feature.continue.last', {
          time: new Date(lastContinue.at).toLocaleTimeString(),
          count: lastContinue.attempt,
          max: lastContinue.maxRetries,
          result: t(
            lastContinue.result === 'sent'
              ? 'feature.continue.lastSent'
              : lastContinue.result === 'skipped' ? 'feature.continue.lastSkipped' : 'feature.continue.lastFailed',
            { code: formatCode(lastContinue) },
          ),
        })
        : t('feature.continue.lastNone')
      const activeMode = s.settings.continueFilterMode === 'blacklist' ? 'blacklist' : 'whitelist'
      const activeListKey = activeMode === 'blacklist' ? 'continueBlacklist' : 'continueWhitelist'
      const listValue = listDraft !== null && listDraft.mode === activeMode
        ? listDraft.text
        : String(s.settings[activeListKey] || '')
      const takeDraft = (mode) => {
        const pending = listDraftRef.current
        if (!pending || pending.mode !== mode) return null
        listDraftRef.current = null
        setListDraft(null)
        return pending
      }
      const commitList = (mode) => {
        const pending = takeDraft(mode)
        if (pending === null) return
        const key = mode === 'blacklist' ? 'continueBlacklist' : 'continueWhitelist'
        if (pending.text === String(s.settings[key] || '')) return
        void persist({ [key]: pending.text }, t('saved'))
      }
      const changeMode = (mode) => {
        if (mode === activeMode) return
        const pending = takeDraft(activeMode)
        const patch = { continueFilterMode: mode }
        if (pending !== null) {
          const key = activeMode === 'blacklist' ? 'continueBlacklist' : 'continueWhitelist'
          if (pending.text !== String(s.settings[key] || '')) patch[key] = pending.text
        }
        void persist(patch, t('saved'))
      }

      const enabled = Boolean(s.settings.enabled)
      const features = s.features || {}
      const moduleStates = s.modules || {}
      const activeCount = Object.values(features).filter(Boolean).length + Object.values(moduleStates).filter(Boolean).length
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

      const planPromptInfo = s.planPrompt || {}
      const planPromptDefault = typeof planPromptInfo.default === 'string' ? planPromptInfo.default : ''
      const planPromptEffective = typeof planPromptInfo.effective === 'string' ? planPromptInfo.effective : planPromptDefault
      const planPromptMax = Number.isInteger(planPromptInfo.maxChars) ? planPromptInfo.maxChars : 8000
      const planPromptValue = planPromptDraft !== null ? planPromptDraft : planPromptEffective
      const resetPlanPromptDisabled = !planPromptInfo.customized && planPromptDraft === null
      const savePlanPromptDraft = () => {
        if (planPromptDraft === null) return
        const draft = planPromptDraft
        const trimmed = draft.trim()
        const value = trimmed === '' || trimmed === planPromptDefault.trim() ? '' : draft
        const current = typeof s.settings.planAutoEnterPrompt === 'string' ? s.settings.planAutoEnterPrompt : ''
        if (value === current) {
          setPlanPromptDraft(null)
          return
        }
        void persist({ planAutoEnterPrompt: value }, t('saved')).then((ok) => {
          if (ok) setPlanPromptDraft((cur) => (cur === draft ? null : cur))
        })
      }
      const resetPlanPrompt = () => {
        void persist({ planAutoEnterPrompt: '' }, t('saved')).then((ok) => {
          if (ok) setPlanPromptDraft(null)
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

      const pageLabel = (id) => {
        const item = SETTINGS_PAGES.find(([pageId]) => pageId === id)
        return item ? t(item[1]) : ''
      }
      const cardActive = (card) => card.source === 'module'
        ? Boolean(moduleStates[card.stateKey])
        : Boolean(features[card.stateKey])
      const cardStatusText = (card) => s.loading
        ? t('statusLoading')
        : cardActive(card) ? t('home.statusOn') : t('home.statusOff')
      const stopCardFlash = () => {
        if (flashCardTimer.current) {
          clearTimeout(flashCardTimer.current)
          flashCardTimer.current = null
        }
        setFlashCard(null)
      }
      /** 点开卡片：先记下首页滚动位置与卡片 id；返回首页时恢复滚动并闪烁该卡片边框 2 秒。 */
      const openCard = (card) => {
        savedHomeScroll.current = captureScrollState(homeRef.current)
        lastCardRef.current = card.id
        stopCardFlash()
        setView(card.page)
      }
      const backToHome = () => {
        setView('home')
        const id = lastCardRef.current
        if (id === null) return
        stopCardFlash()
        setFlashCard(id)
        flashCardTimer.current = window.setTimeout(() => {
          flashCardTimer.current = null
          setFlashCard(null)
        }, 2000)
      }
      const homeCard = (card) => {
        const title = t(card.titleKey)
        const flashing = flashCard === card.id
        // 动效降级：减少动态效果时不做闪烁，改为静态描边 2 秒（同样会退出，不靠颜色单独传意——状态文字仍在）
        const flashStyle = !flashing
          ? S.homeCard
          : REDUCED_MOTION
            ? { ...S.homeCard, border: '1px solid ' + C.accent, boxShadow: '0 0 0 2px ' + C.accent }
            : { ...S.homeCard, animation: 'dsh-comfort-card-flash 2s ease-out' }
        return h('button', {
          key: card.id,
          type: 'button',
          style: flashStyle,
          'data-comfort-home-card': card.id,
          'data-comfort-page': card.page,
          'data-comfort-card-flash': flashing ? 'true' : undefined,
          'aria-label': t('home.open', { title }),
          onClick: () => openCard(card),
        },
          h('span', { style: S.homeCardTitle }, title),
          h('span', { style: S.homeCardDesc }, t(card.descKey)),
          h('span', { style: S.homeCardFoot },
            h('span', { style: S.homeCardStatus }, cardStatusText(card)),
            h('span', { style: S.homeCardEnter }, t('home.enter') + ' >'),
          ),
        )
      }
      const groupCount = (group) => {
        if (s.loading) return ''
        const on = group.cards.filter(cardActive).length
        return t('home.count', { on: String(on), total: String(group.cards.length) })
      }
      const homePanel = h('div', {
        key: 'panel-home',
        id: 'dsh-comfort-panel-home',
        ref: homeRef,
        role: 'region',
        'aria-label': t('home.nav'),
        hidden: view !== 'home',
        style: view === 'home' ? S.homeView : S.pagePanelHidden,
      }, HOME_GROUPS.map((group) => {
        const count = groupCount(group)
        return h('section', { key: group.id, style: S.homeGroup },
          h('div', { style: S.homeGroupHead },
            h('h4', { style: S.homeGroupTitle }, t(group.titleKey)),
            count ? h('span', { style: S.homeGroupCount }, count) : null,
          ),
          h('div', { style: S.homeGrid }, group.cards.map(homeCard)),
        )
      }))
      /** 详情面板常驻 DOM、只切显示：保留未提交草稿，并让渲染测试覆盖全部分支。 */
      const pagePanel = (id, children) => h('div', {
        key: 'panel-' + id,
        id: 'dsh-comfort-panel-' + id,
        role: 'region',
        'aria-label': pageLabel(id),
        hidden: view !== id,
        style: view === id ? S.pagePanel : S.pagePanelHidden,
      }, children)
      const extraPanelNode = (id, snap) => snap.Component
        ? h(snap.Component, { globalEnabled: enabled })
        : h('p', { style: S.hint, role: snap.error ? 'alert' : undefined },
            snap.error ? t('tab.' + id + 'Error', { error: snap.error }) : t('tab.' + id + 'Loading'))
      const noticeNode = msg
        ? h(StatusLine, { key: 'view-notice', state: msg.bad ? 'error' : 'saved', text: msg.text })
        : null

      return h(Page, {
        title: t('title'),
        version: s.version,
        status: statusText,
        desc: t('desc'),
        toggle: h(Inline, { gap: '8px' },
          h('span', { style: S.hint }, t('masterTitle')),
          h(Toggle, {
            on: enabled,
            label: t('masterTitle'),
            onChange: (v) => persist({ enabled: v }, v ? t('savedOn') : t('savedOff')),
          }),
        ),
        footer: t('footer', { path: s.settingsPath || '~/.dsh/dsh-comfort.json' }),
        children: [
          h('div', { key: 'view-top', ref: viewTopRef, 'aria-hidden': 'true' }),
          view === 'home' ? noticeNode : null,
          homePanel,
          h(DetailShell, {
            active: view !== 'home',
            title: pageLabel(view),
            onBack: backToHome,
            notice: noticeNode,
          }, [
          pagePanel('conditional', extraPanelNode('conditional', conditionalPanel)),
          pagePanel('title', extraPanelNode('title', titlePanel)),
          pagePanel('plan-mode', h(Card, {
            key: 'plan-mode',
            title: t('planMode.cardTitle'),
            desc: t('planMode.cardDesc'),
            children: h(Stack, { gap: '12px' },
              h(Row, {
                title: t('feature.planAutoEnter.title'),
                desc: t('feature.planAutoEnter.desc'),
                control: featureToggle('planAutoEnterEnabled', 'feature.planAutoEnter.title'),
              }),
              h(Row, {
                title: t('feature.planAutoEnter.noAutoSidebar'),
                desc: t('feature.planAutoEnter.noAutoSidebarDesc'),
                control: featureToggle('planSuppressSidebarOpen', 'feature.planAutoEnter.noAutoSidebar'),
              }),
              h('div', { style: S.field },
                h('div', { style: S.sliderHead },
                  h('span', { style: S.rowTitle }, t('planMode.prompt')),
                  h('span', { style: S.hint }, t('planMode.promptChars', {
                    count: String(planPromptValue.length),
                    max: String(planPromptMax),
                  })),
                ),
                h('textarea', {
                  rows: 10,
                  style: S.planPrompt,
                  value: planPromptValue,
                  maxLength: planPromptMax,
                  spellCheck: false,
                  'aria-label': t('planMode.prompt'),
                  'data-comfort-plan-prompt': '',
                  onChange: (e) => setPlanPromptDraft(e.target.value),
                  onBlur: savePlanPromptDraft,
                }),
                h('span', { style: S.hint }, t('planMode.promptHint')),
                h('div', { style: S.promptBar },
                  h('button', {
                    type: 'button',
                    style: S.btn(resetPlanPromptDisabled),
                    disabled: resetPlanPromptDisabled,
                    'data-comfort-plan-prompt-reset': '',
                    onMouseDown: (e) => {
                      if (e && typeof e.preventDefault === 'function') e.preventDefault()
                    },
                    onClick: resetPlanPrompt,
                  }, t('planMode.promptReset')),
                ),
              ),
            ),
          })),
          pagePanel('surgery', llmPanel.Component
            ? h(llmPanel.Component, { view: 'surgery' })
            : h('p', { style: S.hint, role: llmPanel.error ? 'alert' : undefined },
                llmPanel.error ? t('tab.surgeryError', { error: llmPanel.error }) : t('tab.surgeryLoading'))),
          pagePanel('llm', llmPanel.Component
            ? h(llmPanel.Component, { view: 'llm' })
            : h('p', { style: S.hint, role: llmPanel.error ? 'alert' : undefined },
                llmPanel.error ? t('tab.llmError', { error: llmPanel.error }) : t('tab.llmLoading'))),
          pagePanel('rewind', featureCard('rewind', h(Stack, { gap: '12px' },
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
          ))),
          pagePanel('doomLoop', extraPanelNode('doomLoop', doomLoopPanel)),
          pagePanel('interrupt-continue', featureCard('interrupt-continue', h(Stack, { gap: '12px' },
            numberSlider(
              'continueMaxRetries', 'feature.continue.maxRetries', 'feature.continue.maxRetriesHint',
              1, 100, 20, 'feature.continue.maxRetriesValue', !Boolean(s.settings.continueEnabled),
            ),
            h('div', { style: S.field },
              h('span', { style: S.rowTitle }, t('feature.continue.mode')),
              h(ChipGroup, {
                value: activeMode,
                options: [
                  ['whitelist', t('feature.continue.mode.whitelist')],
                  ['blacklist', t('feature.continue.mode.blacklist')],
                ],
                disabled: !Boolean(s.settings.continueEnabled),
                onChange: changeMode,
              }),
              h('span', { style: S.hint }, t(activeMode === 'blacklist'
                ? 'feature.continue.modeBlacklistDesc'
                : 'feature.continue.modeWhitelistDesc')),
            ),
            h('div', { style: S.field },
              h('span', { style: S.rowTitle }, t(
                activeMode === 'blacklist' ? 'feature.continue.blacklist' : 'feature.continue.whitelist',
              )),
              h('textarea', {
                rows: 3,
                style: S.textarea,
                value: listValue,
                maxLength: MAX_CONTINUE_LIST_CHARS,
                placeholder: t(
                  activeMode === 'blacklist' ? 'feature.continue.blacklistPlaceholder' : 'feature.continue.whitelistPlaceholder',
                ),
                'aria-label': t(
                  activeMode === 'blacklist' ? 'feature.continue.blacklist' : 'feature.continue.whitelist',
                ),
                disabled: !Boolean(s.settings.continueEnabled),
                onChange: (e) => {
                  const next = { mode: activeMode, text: e.target.value }
                  listDraftRef.current = next
                  setListDraft(next)
                },
                onBlur: () => commitList(activeMode),
              }),
              h('span', { style: S.hint }, t(
                activeMode === 'blacklist' ? 'feature.continue.blacklistHint' : 'feature.continue.whitelistHint',
              )),
            ),
            h(Row, {
              title: t('feature.continue.maxTokens'),
              desc: t('feature.continue.maxTokensDesc'),
              control: featureToggle('continueMaxTokens', 'feature.continue.maxTokens'),
            }),
            h('span', { style: S.hint }, t('feature.continue.current', {
              count: Number(cont.retryCount) || 0,
              max: Number(cont.maxRetries) || 20,
            })),
            h('span', { style: S.hint }, lastContinueText),
          ))),
          pagePanel('notify', extraPanelNode('notify', notifyPanel)),
          pagePanel('turn-changes', featureCard('turn-changes')),
          pagePanel('workspace-order', featureCard('workspace-order', h(Stack, { gap: '12px' },
            h(Row, {
              title: t('feature.workspaceOrder.pauseOnHover'),
              desc: t('feature.workspaceOrder.pauseOnHoverDesc'),
              control: featureToggle('autoOrderPauseOnHover', 'feature.workspaceOrder.pauseOnHover'),
            }),
            h(Row, {
              title: t('feature.workspaceOrder.turnEndOnly'),
              desc: t('feature.workspaceOrder.turnEndOnlyDesc'),
              control: featureToggle('autoOrderTurnEndOnly', 'feature.workspaceOrder.turnEndOnly'),
            }),
          ))),
          pagePanel('open-native', featureCard('open-native', null, h('span', { style: KEYCAP_ROW },
            h(Keycap, null, t('key.rightClick')),
            h('span', null, t('feature.openNative.titleShort')),
          ))),
          ]),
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

    /**
     * Cordis 0.4 起关联服务键名从 remote.<name> 改为 remote:<name>，旧点号键仅在 0.4 兼容层保留。
     * 同时订阅两种键，谁先就绪触发一次回调，兼容 0.3 与 0.4。两个子 fiber 挂在调用方 fiber 上，
     * 随插件卸载自动清理（ctx.inject 返回的是 Fiber 对象，不能当 disposer 调用）。
     * 回调返回的清理函数在依赖失效时由 Cordis 执行：复位“已触发”闩锁并释放回调资源，
     * 使服务重新提供（fiber epoch 变化）后还能再次注入，否则清理后再也置不回句柄。
     */
    function injectRemoteNamespace (ctx, name, callback) {
      if (typeof ctx.inject !== 'function') return
      let fired = false
      const run = (child) => {
        if (fired) return undefined
        fired = true
        const dispose = callback(child)
        return () => {
          fired = false
          if (typeof dispose === 'function') dispose()
        }
      }
      for (const key of [`remote:${name}`, `remote.${name}`]) {
        try {
          ctx.inject(['remote', key], run)
        } catch { /* 某宿主不认该键时由另一路兜底 */ }
      }
    }

    const inject = ['slots', 'locale', 'remote', 'contextMenus']

    /** 交给宿主用系统默认程序打开。返回是否已受理（调用本身是异步的）。 */
    function openWithDefaultApp (path) {
      let pending
      if (desktopFiles !== null && typeof desktopFiles.open === 'function') {
        pending = desktopFiles.open({ path })
      } else {
        const session = sessionRemote
        if (!session || typeof session.openWorkspacePath !== 'function') {
          console.warn(LOG, '宿主缺少 remote.desktopFiles.open 与 remote.session.openWorkspacePath，已跳过接管')
          return false
        }
        pending = session.openWorkspacePath({ path })
      }
      Promise.resolve(pending).then((result) => {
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
    function installCardHooks () {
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
            if (!openWithDefaultApp(path)) return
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
          if (!openWithDefaultApp(path)) return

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
      pluginCtx = ctx
      extraPanelsDisposed = false
      ctx.effect(() => () => { extraPanelsDisposed = true }, 'dsh-comfort-extra-panels')
      // 界面文案接入宿主 locale；缺服务时退回内置中文，不让整块 UI 崩掉。
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'dsh-comfort-dicts')
        t = ctx.locale.bind(NS)
      } else {
        console.warn(LOG, t('localeFallback'))
      }

      // 首页卡片闪烁的 keyframes：返回首页时用，一次性注入，插件卸载时移除
      ctx.effect(() => {
        ensureCardFlashStyle()
        return () => {
          if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
            document.getElementById(CARD_FLASH_STYLE_ID)?.remove()
          }
        }
      }, 'dsh-comfort-card-flash-style')

      // 原生打开：0.3.0 用 remote.desktopFiles；旧宿主没有该命名空间，回调不执行，走旧通道兜底
      desktopFiles = null
      if (typeof ctx.inject === 'function') {
        ctx.effect(() => injectRemoteNamespace(ctx, 'desktopFiles', (child) => {
          desktopFiles = child && child.remote ? child.remote.desktopFiles : null
          return () => { desktopFiles = null }
        }), 'dsh-comfort-desktop-files')
      }

      // 会话 Remote 命名空间（撤回图片附件回填用）：0.3 是 remote.session，0.4 是 remote:session
      sessionRemote = null
      if (typeof ctx.inject === 'function') {
        ctx.effect(() => injectRemoteNamespace(ctx, 'session', (child) => {
          sessionRemote = child && child.remote ? child.remote.session ?? null : null
          return () => { sessionRemote = null }
        }), 'dsh-comfort-remote-session')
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
      ctx.effect(() => installCardHooks(), 'dsh-comfort-card-hooks')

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

      // 侧栏悬停挂起：鼠标在列表区时不自动排序（可在设置页关闭）
      ctx.effect(() => {
        const controller = installWorkspaceHoverHold()
        workspaceHoverHold = controller
        return () => {
          controller.dispose()
          if (workspaceHoverHold === controller) workspaceHoverHold = null
        }
      }, 'dsh-comfort-workspace-hover-hold')

      // 菜单图标：两个 key 注册到 contextMenu.icon
      if (ctx.slots && typeof ctx.slots.inject === 'function') {
        ctx.effect(() => ctx.slots.inject('contextMenu.icon', function * () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'comfort.workspace.pin' }, PinIcon)
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'comfort.workspace.unpin' }, PinFilledIcon)
        }), 'dsh-comfort-workspace-pin-icons')
      }

      // 功能四：会话撤回（独立 chunk；加载失败只影响撤回）
      if (featureOn('rewind') && typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeRewind = null
          require.async('./client.rewind.js')
            .then((mod) => {
              if (disposed) return
              disposeRewind = mod.mount(ctx, { t, featureOn, setting, remoteSession: () => sessionRemote })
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
              disposeTail = mod.mount(ctx, { t, featureOn, subscribe: subscribeState })
            })
            .catch((error) => console.warn(LOG, '历史改动卡加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposeTail === 'function') disposeTail()
          }
        }, 'dsh-comfort-turn-changes')
      }

      // 计划侧栏自动打开守卫（独立 chunk）：默认关闭 = 不改宿主逻辑；开启后拦截自动打开
      if (typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposePlanSidebar = null
          require.async('./client.plan-sidebar.js')
            .then((mod) => {
              if (disposed) return
              if (mod && typeof mod.mount === 'function') {
                disposePlanSidebar = mod.mount(ctx, { setting })
              }
            })
            .catch((error) => console.warn(LOG, '计划侧栏守卫加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposePlanSidebar === 'function') disposePlanSidebar()
          }
        }, 'dsh-comfort-plan-sidebar')
      }

      // LLM 体验优化（独立 chunk）：总是加载——输入区推荐条 / 优化按钮与设置页的 LLM 辅助详情页都靠它。
      if (typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeLlm = null
          require.async('./client.llm.js')
            .then((mod) => {
              if (disposed) return
              if (mod && typeof mod.mount === 'function') {
                const dispose = mod.mount(ctx)
                if (typeof dispose === 'function') disposeLlm = dispose
              }
              const panel = mod && typeof mod.SettingsPanel === 'function' ? mod.SettingsPanel : null
              if (panel === null) setLlmPanel(null, 'SettingsPanel missing')
              else setLlmPanel(panel, null)
            })
            .catch((error) => {
              console.warn(LOG, 'LLM 体验优化加载失败：', error)
              setLlmPanel(null, error && error.message ? error.message : String(error))
            })
          return () => {
            disposed = true
            if (typeof disposeLlm === 'function') disposeLlm()
            setLlmPanel(null, null)
          }
        }, 'dsh-comfort-llm')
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
