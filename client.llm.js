/* global fetch, clearTimeout */
// dsh-comfort 的 LLM 体验优化面板 chunk（原 dsh-comfort-by-llm 客户端）
//
// 由 dsh-comfort 主模块 `require.async('./client.llm.js')` 加载，由主设置页按 `view`
// 拆成两个标签：`llm`（推荐继续提示词、优化输入提示词）与 `surgery`（上下文自压缩）。
// 提示词助手的输入框上方推荐条 / 优化按钮在 client.llm-assist.js chunk；由本文件 require.async 加载。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.llm.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // ═══ 1. 常量 ═══════════════════════════════════════════════════════
    const API = '/api/dsh-comfort'
    const POLL_MS = 5000
    const LOG = '[dsh-comfort:llm]'
    const NS = 'comfortLlm'

    /** 0.3.0 起模型目录走 remote.models.catalog()；旧宿主没有时保持 null。 */
    let modelsRemote = null

    /** 与 src/constants.js 的 FEATURES 保持一致（id 集合由 smoke-test 守住）。 */
    const FEATURES = [
      { id: 'suggest', settingsKey: 'suggestEnabled' },
      { id: 'optimize', settingsKey: 'optimizeEnabled' },
      { id: 'surgery', settingsKey: 'surgeryEnabled' },
    ]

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
        'feature.rewind.desc': '点消息旁的撤回按钮撤回该消息及之后内容，原文回到输入框。',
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
        'feature.continue.desc': '回合因限流、配额耗尽、空响应等原因中断后，自动补发 continue 继续跑；限流 / 配额会逐步退避等待。',
        'feature.continue.maxRetries': '最大连续次数',
        'feature.continue.maxRetriesHint': '同一会话连续失败达到该次数后停止续跑；下一回合成功或你手动发消息后重置。',
        'feature.continue.maxRetriesValue': '{value} 次',
        'feature.continue.errorCodes': '额外错误码',
        'feature.continue.errorCodesHint': '可选，逗号或换行分隔；匹配错误对象里的 code 或消息文本。内置错误码：RATE_LIMIT、QUOTA、ACCOUNT_QUOTA、EMPTY_RESPONSE；输出截断（max-tokens）另有开关。',
        'feature.continue.errorCodesPlaceholder': '例如 invalid_request_error',
        'feature.continue.maxTokens': '输出截断时续跑',
        'feature.continue.maxTokensDesc': '回合因输出达到长度上限结束时也补发 continue；关掉只处理错误。',
        'feature.continue.last': '最近一次续跑：{time} · 第 {count}/{max} 次 · {result}',
        'feature.continue.lastNone': '最近一次续跑：暂无',
        'feature.continue.lastSent': '已发送（{code}）',
        'feature.continue.lastSkipped': '已取消（{code}）',
        'feature.continue.lastFailed': '发送失败（{code}）',
        'feature.continue.current': '当前最高连续失败：{count}/{max}',
        'feature.suggest.title': '推荐继续提示词',
        'feature.suggest.desc': '回合结束后用当前会话的完整对话前缀发起辅助请求（不进入上下文），在输入框上方推荐 3 条接下来可能想发的提示词；点一条填入输入框。长度上限可在下方调整，模型固定跟随当前会话。',
        'feature.suggest.auto': '回合结束后自动生成',
        'feature.suggest.autoDesc': '关闭后只在输入框上方点“推荐下一步”时生成；复用当前会话完整对话前缀并跟随最近一次回答的模型路由，不单独配置模型。',
        'feature.suggest.maxChars': '建议字数上限',
        'feature.suggest.maxCharsValue': '{value} 字',
        'feature.suggest.maxCharsDesc': '每条推荐提示词的大致字数上限（8–64，默认 32）。默认提示词会按该值要求模型，解析结果仍按该值截断；自定义提示词请自行写明长度要求。',
        'feature.optimize.title': '优化输入提示词',
      'feature.optimize.modelTitle': '模型配置',
        'feature.optimize.desc': '输入框旁的“优化”按钮把草稿改写成更清晰的提示词并替换草稿（可撤销）；使用下方“模型配置”选定的模型（默认跟随当前会话）。',
        'assist.suggest.label': '推荐继续提示词',
        'assist.suggest.manual': '推荐下一步',
        'assist.suggest.loading': '正在生成建议…',
        'assist.suggest.refresh': '换一批',
        'assist.suggest.retry': '重试',
        'assist.suggest.failed': '建议生成失败：{reason}',
        'assist.suggest.empty': '模型没有返回可用建议',
        'assist.suggest.disabled': '推荐功能已关闭',
        'assist.suggest.notLive': '当前会话未激活，无法生成推荐',
        'assist.suggest.fillFailed': '填入输入框失败',
        'assist.optimize.button': '优化',
        'assist.optimize.busy': '优化中…',
        'assist.optimize.done': '已优化草稿',
        'assist.optimize.undo': '撤销优化',
        'assist.optimize.undoDone': '已恢复原文',
        'assist.optimize.undoChanged': '草稿已修改，无法撤销',
        'assist.optimize.changed': '草稿已变化，未替换',
        'assist.optimize.failed': '优化失败：{reason}',
        'assist.optimize.disabled': '优化功能已关闭',
        'assist.optimize.empty': '先输入草稿再优化',
        'assist.optimize.hasRefs': '草稿含 @ 引用，暂不优化',
        'assist.optimize.notReady': '输入框正在提交，稍后再优化',
        'assist.optimize.noInput': '输入框不可用，无法替换草稿',
        'assist.optimize.noSession': '当前没有打开会话',
        'assist.optimize.tooLong': '草稿太长，无法优化',
        'assist.optimize.unavailable': '模型服务不可用',
        'assist.optimize.timeout': '模型响应超时',
        'assist.optimize.fillFailed': '替换草稿失败',
        'assist.optimize.unknown': '未知错误',
        'assist.modelUnavailable': '所选 LLM 模型不可用：请到设置页“优化输入提示词”卡片的“模型配置”中重新选择模型。',
        'assist.llm.sourceTitle': '模型来源',
        'assist.llm.sourceSession': '跟随当前会话',
        'assist.llm.sourceSessionDesc': '使用当前会话所选的模型；拿不到时使用 DSH 默认模型。',
        'assist.llm.sourceConfigured': '指定已配置模型',
        'assist.llm.sourceConfiguredDesc': '该功能固定使用下方选定的模型，不受当前会话切换影响。',
        'assist.llm.provider': '模型提供方',
        'assist.llm.model': '模型',
        'assist.llm.effort': '推理强度',
        'assist.llm.effortDefault': '模型默认（不指定）',
        'assist.llm.providerPlaceholder': '请选择提供方',
        'assist.llm.modelPlaceholder': '请选择模型',
        'assist.llm.refresh': '刷新模型列表',
        'assist.llm.refreshing': '读取中…',
        'assist.llm.loading': '正在读取 DSH 模型列表…',
        'assist.llm.catalogUnavailable': '当前宿主不提供模型列表，只能跟随当前会话。',
        'assist.llm.catalogError': '读取模型列表失败：{error}',
        'assist.llm.selectionInvalid': '当前所选模型不在 DSH 模型列表中，请重新选择。',
        'assist.llm.partialFailure': '部分模型提供方读取失败：{providers}',
        'assist.llm.catalogHint': '列表来自 DSH 的模型配置；要新增或修改模型，请到 DSH 设置 → 模型。',
        'assist.llm.sourceConfiguredBlocked': '模型列表尚未加载或为空，暂时无法指定模型。',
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
        'turnChanges.title': '已编辑 {count} 个文件',
        'turnChanges.singleTitle': '已编辑 {name}',
        'turnChanges.added': '+{count}',
        'turnChanges.deleted': '-{count}',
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
        'feature.rewind.desc': 'Click the rewind button next to a message to withdraw it and everything after; the text returns to the composer.',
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
        'feature.continue.desc': 'When a turn stops on a rate limit, quota, or empty response, send continue automatically; rate limits and quota back off progressively.',
        'feature.continue.maxRetries': 'Consecutive limit',
        'feature.continue.maxRetriesHint': 'Stop continuing after this many consecutive failures; a successful turn or your own message resets the count.',
        'feature.continue.maxRetriesValue': '{value}',
        'feature.continue.errorCodes': 'Extra error codes',
        'feature.continue.errorCodesHint': 'Optional, comma or newline separated; matched against codes and message text. Built-in codes: RATE_LIMIT, QUOTA, ACCOUNT_QUOTA, EMPTY_RESPONSE; output truncation (max-tokens) has its own switch.',
        'feature.continue.errorCodesPlaceholder': 'e.g. invalid_request_error',
        'feature.continue.maxTokens': 'Continue on output truncation',
        'feature.continue.maxTokensDesc': 'Also send continue when a turn stops at the length limit; off handles errors only.',
        'feature.continue.last': 'Last continue: {time} · attempt {count}/{max} · {result}',
        'feature.continue.lastNone': 'Last continue: none',
        'feature.continue.lastSent': 'sent ({code})',
        'feature.continue.lastSkipped': 'skipped ({code})',
        'feature.continue.lastFailed': 'send failed ({code})',
        'feature.continue.current': 'Highest consecutive failures: {count}/{max}',
        'feature.suggest.title': 'Suggested follow-ups',
        'feature.suggest.desc': 'After a turn ends, an auxiliary request reusing the full conversation prefix (not added to context) suggests 3 follow-up prompts above the composer; click one to fill the draft. Adjust the length limit below; the model always follows the current conversation.',
        'feature.suggest.auto': 'Generate automatically at turn end',
        'feature.suggest.autoDesc': 'When off, generate only after clicking "Suggest next" above the composer. Reuses the full conversation prefix and the model route that last answered; there is no separate model setting.',
        'feature.suggest.maxChars': 'Suggestion length limit',
        'feature.suggest.maxCharsValue': '{value} chars',
        'feature.suggest.maxCharsDesc': 'Approximate character limit per suggestion (8–64, default 32). The default prompt asks the model for this length and parsed results are truncated to it; a custom prompt should state its own length requirement.',
        'feature.optimize.title': 'Optimize prompt draft',
      'feature.optimize.modelTitle': 'Model configuration',
        'feature.optimize.desc': 'The "Optimize" button next to the composer rewrites the draft into a clearer prompt and replaces it (undoable). Uses the model configured below (follows the current conversation by default).',
        'assist.suggest.label': 'Suggested follow-ups',
        'assist.suggest.manual': 'Suggest next',
        'assist.suggest.loading': 'Generating suggestions…',
        'assist.suggest.refresh': 'Regenerate',
        'assist.suggest.retry': 'Retry',
        'assist.suggest.failed': 'Suggestion failed: {reason}',
        'assist.suggest.empty': 'The model returned no usable suggestions',
        'assist.suggest.disabled': 'Suggestions are turned off',
        'assist.suggest.notLive': 'The current conversation is not active; suggestions cannot be generated',
        'assist.suggest.fillFailed': 'Could not fill the composer',
        'assist.optimize.button': 'Optimize',
        'assist.optimize.busy': 'Optimizing…',
        'assist.optimize.done': 'Draft optimized',
        'assist.optimize.undo': 'Undo optimize',
        'assist.optimize.undoDone': 'Original restored',
        'assist.optimize.undoChanged': 'Draft changed; undo is unavailable',
        'assist.optimize.changed': 'Draft changed; result was not applied',
        'assist.optimize.failed': 'Optimize failed: {reason}',
        'assist.optimize.disabled': 'Optimize is turned off',
        'assist.optimize.empty': 'Type a draft before optimizing',
        'assist.optimize.hasRefs': 'Drafts with @ references are not optimized yet',
        'assist.optimize.notReady': 'The composer is submitting; try again shortly',
        'assist.optimize.noInput': 'The composer cannot be edited right now',
        'assist.optimize.noSession': 'No conversation is open',
        'assist.optimize.tooLong': 'Draft is too long to optimize',
        'assist.optimize.unavailable': 'Model service unavailable',
        'assist.optimize.timeout': 'Model request timed out',
        'assist.optimize.fillFailed': 'Could not replace the draft',
        'assist.optimize.unknown': 'unknown error',
        'assist.modelUnavailable': 'The selected LLM model is unavailable. Choose another model in the Model configuration section of the Prompt optimization card in settings.',
        'assist.llm.sourceTitle': 'Model source',
        'assist.llm.sourceSession': 'Follow current conversation',
        'assist.llm.sourceSessionDesc': 'Use the model selected by the current conversation; fall back to the DSH default model when unavailable.',
        'assist.llm.sourceConfigured': 'Use a configured model',
        'assist.llm.sourceConfiguredDesc': 'This feature always uses the model selected below, regardless of the conversation model.',
        'assist.llm.provider': 'Provider',
        'assist.llm.model': 'Model',
        'assist.llm.effort': 'Reasoning effort',
        'assist.llm.effortDefault': 'Model default (unspecified)',
        'assist.llm.providerPlaceholder': 'Select a provider',
        'assist.llm.modelPlaceholder': 'Select a model',
        'assist.llm.refresh': 'Refresh model list',
        'assist.llm.refreshing': 'Loading…',
        'assist.llm.loading': 'Loading the DSH model list…',
        'assist.llm.catalogUnavailable': 'This host does not expose a model list; following the current conversation only.',
        'assist.llm.catalogError': 'Could not load the model list: {error}',
        'assist.llm.selectionInvalid': 'The selected model is not in the DSH model list; choose another one.',
        'assist.llm.partialFailure': 'Some providers failed to report models: {providers}',
        'assist.llm.catalogHint': 'The list comes from DSH model configuration; add or change models in DSH Settings → Models.',
        'assist.llm.sourceConfiguredBlocked': 'The model list is not loaded or empty; a specific model cannot be chosen yet.',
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
        'turnChanges.title': 'Edited {count} files',
        'turnChanges.singleTitle': 'Edited {name}',
        'turnChanges.added': '+{count}',
        'turnChanges.deleted': '-{count}',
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
        localeFallback: 'locale service unavailable: UI text stays in Chinese',
      },
    }

    // 覆盖并补充本插件自己的文案（assist.* 词典沿用 dsh-comfort 拆过来的完整集合）。
    DICTS.zh = {
      ...DICTS.zh,
      nav: 'LLM 体验优化',
      title: 'LLM 体验优化',
      desc: '推荐继续提示词与优化输入提示词；上下文自压缩已拆到独立标签。每个功能独立开关；关掉总开关只停这两个功能。',
      footer: '设置保存在 {path}；改动即时生效。',
      'feature.suggest.title': '推荐继续提示词',
      'feature.suggest.desc': '回合结束后用当前会话的完整对话前缀发起辅助请求（不进入上下文），在输入框上方推荐 3 条接下来可能想发的提示词；点一条填入输入框。长度上限可在下方调整，模型固定跟随当前会话。',
      'feature.suggest.auto': '回合结束后自动生成',
      'feature.suggest.autoDesc': '关闭后只在输入框上方点“推荐下一步”时生成；复用当前会话完整对话前缀并跟随最近一次回答的模型路由，不单独配置模型。',
      'feature.suggest.maxChars': '建议字数上限',
      'feature.suggest.maxCharsValue': '{value} 字',
      'feature.suggest.maxCharsDesc': '每条推荐提示词的大致字数上限（8–64，默认 32）。默认提示词会按该值要求模型，解析结果仍按该值截断；自定义提示词请自行写明长度要求。',
      'feature.optimize.title': '优化输入提示词',
      'feature.optimize.modelTitle': '模型配置',
      'feature.optimize.desc': '输入框旁的“优化”按钮把草稿改写成更清晰的提示词并替换草稿（可撤销）；使用下方“模型配置”选定的模型（默认跟随当前会话）。',
      'feature.surgery.title': '上下文自压缩（Agent 主动压缩）',
      'feature.surgery.desc': '给 Agent 六个工具：列出活会话与可压缩分段、可选预览分段正文、检索并回读被压缩的原文，再用它亲自写的摘要替换旧范围。摘要基于当前会话上下文理解，每段明确确认删减影响（不要求先读全文）；可选其他活会话（须用户明确指派；只改模型可见表层，日志不删；与官方自动压缩并存）。',
      'feature.surgery.toggle': '启用上下文自压缩',
      'feature.surgery.trigger': '触发方式',
      'feature.surgery.triggerDesc': '仅用户点名：只有你明确要求时 Agent 才能调用；允许主动：Agent 判断历史过长时可自行查询并压缩。',
      'feature.surgery.modeUser': '仅用户点名',
      'feature.surgery.modeProactive': '允许 Agent 主动',
      'feature.surgery.hint': '工具：context_compact_sessions / context_compact_list / context_compact_read / context_compact_search / context_compact_original / context_compact_apply。当前模式：{mode}。',
      'feature.surgery.modelHint': '模型：跟随当前会话 Agent，不单独配置。',
      'surgery.mode.user': '仅用户点名',
      'surgery.mode.proactive': '允许 Agent 主动',
      'prompt.sectionTitle': '提示词',
      'prompt.default': '使用默认',
      'prompt.customized': '已自定义',
      'prompt.reset': '使用默认提示词',
      'prompt.saved': '提示词已保存',
      'prompt.resetSaved': '已恢复默认提示词',
      'prompt.chars': '{count} / {max} 字符',
      'prompt.suggestLabel': '推荐继续提示词的追加指令',
      'prompt.hintSuggest': '作为最后一条 request-only 用户指令追加在完整对话前缀之后（不写入会话、不进入上下文）；默认提示词会带上建议字数上限。自定义提示词请自行写明只输出 JSON、不要调用工具等要求（解析仍按该上限截断）。留空或点“使用默认提示词”将回到内置默认。',
      'prompt.optimizeLabel': '优化输入提示词的系统提示词',
      'prompt.hintOptimize': '作为 system 提示词发给模型；草稿原文由插件自动附在 user 消息里。留空或点“使用默认提示词”将回到内置默认。',
      'prompt.surgeryLabel': '上下文自压缩提示词',
      'prompt.hintSurgery': '用于 context_compact_apply 的工具说明与主动模式提示；工具名、模式说明与只读工具说明固定不变，自动拼接。留空或点“使用默认提示词”将回到内置默认。',
    }
    DICTS.en = {
      ...DICTS.en,
      nav: 'Comfort by LLM',
      title: 'Comfort by LLM',
      desc: 'LLM follow-up suggestions and prompt optimization; context compaction now has its own tab. Each feature has its own switch; the master switch only stops these two.',
      footer: 'Settings live in {path}; changes apply immediately.',
      'feature.suggest.title': 'Suggested follow-ups',
      'feature.suggest.desc': 'After a turn ends, an auxiliary request reusing the full conversation prefix (not added to context) suggests 3 follow-up prompts above the composer; click one to fill the draft. Adjust the length limit below; the model always follows the current conversation.',
      'feature.suggest.auto': 'Generate automatically at turn end',
      'feature.suggest.autoDesc': 'When off, generate only after clicking "Suggest next" above the composer. Reuses the full conversation prefix and the model route that last answered; there is no separate model setting.',
      'feature.suggest.maxChars': 'Suggestion length limit',
      'feature.suggest.maxCharsValue': '{value} chars',
      'feature.suggest.maxCharsDesc': 'Approximate character limit per suggestion (8–64, default 32). The default prompt asks the model for this length and parsed results are truncated to it; a custom prompt should state its own length requirement.',
      'feature.optimize.title': 'Optimize prompt draft',
      'feature.optimize.modelTitle': 'Model configuration',
      'feature.optimize.desc': 'The "Optimize" button next to the composer rewrites the draft into a clearer prompt and replaces it (undoable). Uses the model configured below (follows the current conversation by default).',
      'feature.surgery.title': 'Context compaction by the agent',
      'feature.surgery.desc': 'Gives the agent six tools: list live sessions and compactable ranges, optionally preview a range, search and recall compressed originals, and replace an old range with a summary it writes. Summaries are based on the conversation context and each segment requires an explicit removal-impact confirmation (no full re-read required); another live session can be targeted only when the user explicitly assigns it. Only the model-visible surface changes; the log is kept and official auto-compaction still acts as a fallback.',
      'feature.surgery.toggle': 'Enable context compaction',
      'feature.surgery.trigger': 'Trigger mode',
      'feature.surgery.triggerDesc': 'User request only: the agent may call the tools only when you explicitly ask. Proactive: the agent may also inspect and compact when it judges history is long.',
      'feature.surgery.modeUser': 'User request only',
      'feature.surgery.modeProactive': 'Allow agent to act proactively',
      'feature.surgery.hint': 'Tools: context_compact_sessions / context_compact_list / context_compact_read / context_compact_search / context_compact_original / context_compact_apply. Current mode: {mode}.',
      'feature.surgery.modelHint': 'Model: follows the current conversation agent; not configured separately.',
      'surgery.mode.user': 'User request only',
      'surgery.mode.proactive': 'Allow agent to act proactively',
      'prompt.sectionTitle': 'Prompt',
      'prompt.default': 'Default',
      'prompt.customized': 'Customized',
      'prompt.reset': 'Use default prompt',
      'prompt.saved': 'Prompt saved',
      'prompt.resetSaved': 'Default prompt restored',
      'prompt.chars': '{count} / {max} chars',
      'prompt.suggestLabel': 'Instruction appended for suggested follow-ups',
      'prompt.hintSuggest': 'Appended as the final request-only user message after the full conversation prefix (not written to the session or context). The default prompt includes the suggestion length limit; a custom prompt should state its own requirements such as JSON-only output and no tool calls (results are still truncated to the limit). Clear it or click "Use default prompt" to restore the built-in default.',
      'prompt.optimizeLabel': 'System prompt for prompt optimization',
      'prompt.hintOptimize': 'Sent to the model as the system prompt; the draft is attached as the user message. Clear it or click "Use default prompt" to restore the built-in default.',
      'prompt.surgeryLabel': 'Context compaction prompt',
      'prompt.hintSurgery': 'Used in the context_compact_apply tool description and proactive-mode guidance; tool names, mode lines, and the fixed read-only listing description are always prepended. Clear it or click "Use default prompt" to restore the built-in default.',
    }

    /** 占位符替换，语义与宿主 locale 的 translate 一致（`{name}` → params.name）。 */
    function fill (template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m))
    }

    let t = (key, params) => fill(DICTS.zh[key] === undefined ? key : DICTS.zh[key], params)

    // ═══ 3. store：轮询与状态 ══════════════════════════════════════════
    let state = {
      loading: true,
      error: null,
      version: '',
      settings: {
        enabled: true,
        llmEnabled: true,
        suggestEnabled: true,
        suggestAuto: true,
        suggestMaxChars: 32,
        optimizeEnabled: true,
        optimizeModelSource: 'session',
        optimizeProvider: '',
        optimizeModel: '',
        optimizeReasoningEffort: '',
        surgeryEnabled: true,
        surgeryTrigger: 'user-only',
      },
      features: { suggest: true, optimize: true, surgery: true },
      settingsPath: '',
      prompts: null,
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
          prompts: j.prompts !== undefined ? j.prompts : state.prompts,
          features: j.features || state.features,
          settingsPath: j.settingsPath || state.settingsPath,
        }
      } catch (e) {
        state = { ...state, loading: false, error: (e && e.message) || '无法连接宿主路由' }
      }
      emit()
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

    function featureOn (id) {
      if (state.settings.enabled === false || state.settings.llmEnabled === false) return false
      const feature = FEATURES.find((item) => item.id === id)
      return feature ? Boolean(state.settings[feature.settingsKey]) : false
    }

    function setting (key, fallback) {
      const value = state.settings[key]
      return value === undefined ? fallback : value
    }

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

    /**
     * 自绘下拉选择器（原生 select 在深色主题下弹出层白底浅字）。
     * options 为 `[{ value, label, title }]`；支持点击外部与 Esc 关闭。
     */
    function Dropdown ({ value, options, placeholder, disabled, ariaLabel, dataAttr, onChange }) {
      const [open, setOpen] = useState(false)
      const [hovered, setHovered] = useState(-1)
      const rootRef = useRef(null)
      const list = Array.isArray(options) ? options.filter(Boolean) : []
      const blocked = Boolean(disabled) || list.length === 0
      const selected = blocked ? null : (list.find((item) => item.value === value) || null)
      const label = selected ? (selected.label || selected.value) : (placeholder || '')
      useEffect(() => {
        if (!open) return undefined
        const doc = typeof document !== 'undefined' ? document : null
        if (doc === null || typeof doc.addEventListener !== 'function') return undefined
        const onDown = (event) => {
          const root = rootRef.current
          if (root && typeof root.contains === 'function' && root.contains(event.target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event && event.key === 'Escape') setOpen(false)
        }
        doc.addEventListener('pointerdown', onDown, true)
        doc.addEventListener('keydown', onKey, true)
        return () => {
          doc.removeEventListener('pointerdown', onDown, true)
          doc.removeEventListener('keydown', onKey, true)
        }
      }, [open])
      const toggle = () => {
        if (blocked) return
        setOpen((prev) => !prev)
        setHovered(-1)
      }
      const choose = (item) => {
        setOpen(false)
        setHovered(-1)
        if (item && item.value !== value && typeof onChange === 'function') onChange(item.value)
      }
      return h('div', { ref: rootRef, style: open ? S.dropdownOpen : S.dropdownRoot },
        h('button', {
          type: 'button',
          style: S.dropdownButton(blocked, open),
          disabled: blocked,
          'aria-label': ariaLabel,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          ...(dataAttr ? { [dataAttr]: '' } : {}),
          onClick: toggle,
          onKeyDown: (event) => {
            if (event && event.key === 'ArrowDown' && !blocked) {
              event.preventDefault()
              setOpen(true)
            }
          },
        },
          h('span', { style: S.dropdownLabel }, label),
          h('span', { style: S.dropdownChevron(open), 'aria-hidden': 'true' },
            h('svg', {
              width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
              stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
            }, h('path', { d: 'M3.5 6l4.5 4.5L12.5 6' })),
          ),
        ),
        open && !blocked
          ? h('div', {
              style: S.dropdownMenu,
              role: 'listbox',
              'aria-label': ariaLabel,
              'data-comfort-llm-dropdown-menu': '',
            },
              list.map((item, index) => {
                const active = item.value === value
                const highlighted = active || hovered === index
                return h('button', {
                  key: String(item.value) + ':' + index,
                  type: 'button',
                  role: 'option',
                  'aria-selected': active ? 'true' : 'false',
                  style: S.dropdownOption(highlighted),
                  title: item.title || undefined,
                  onMouseEnter: () => setHovered(index),
                  onMouseLeave: () => setHovered((prev) => (prev === index ? -1 : prev)),
                  onFocus: () => setHovered(index),
                  onClick: () => choose(item),
                },
                  h('span', { style: S.dropdownOptionLabel }, item.label || item.value),
                  active
                    ? h('svg', {
                        style: S.dropdownCheck,
                        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
                        'aria-hidden': 'true',
                      }, h('path', {
                        d: 'M3.5 8.5l3 3 6-6',
                        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
                      }))
                    : null,
                )
              }),
            )
          : null,
      )
    }

    // 模板优先：通用键全部来自 S_BASE，这里只放本插件特有的结构样式。
    const S = {
      ...S_BASE,
      selectField: { display: 'grid', gap: '5px', minWidth: '0' },
      selectRow: { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', alignItems: 'end' },
      dropdownRoot: { position: 'relative', minWidth: '0' },
      dropdownOpen: { position: 'relative', minWidth: '0', zIndex: 30 },
      dropdownButton: (disabled, open) => ({
        boxSizing: 'border-box', width: '100%', minWidth: '0', height: '36px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
        padding: '0 10px', fontSize: '13px', textAlign: 'left',
        border: '1px solid ' + (open ? C.accent : C.border), borderRadius: C.radiusSm,
        background: open ? C.surface : 'transparent', color: C.text, lineHeight: 1.4,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1,
        transition: motion('border-color 120ms ease, background 120ms ease'),
      }),
      dropdownLabel: { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      dropdownChevron: (open) => ({
        flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: open ? C.accent : C.dim,
        transform: open ? 'rotate(180deg)' : 'none', transition: motion('transform 120ms ease, color 120ms ease'),
      }),
      dropdownMenu: {
        position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 40,
        boxSizing: 'border-box', display: 'grid', gap: '2px', padding: '6px',
        maxHeight: '260px', overflowY: 'auto',
        border: '1px solid var(--dsw-alias-border-l2, rgba(130,130,140,0.35))',
        borderRadius: C.radiusSm,
        background: 'var(--dsw-alias-bg-overlay, light-dark(#ffffff, #232324))',
        color: 'var(--dsw-alias-label-primary, inherit)',
        boxShadow: 'var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.32))',
      },
      dropdownOption: (highlighted) => ({
        boxSizing: 'border-box', width: '100%', display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', gap: '8px',
        padding: '8px 10px', fontSize: '13px', lineHeight: '20px', textAlign: 'left',
        border: 'none', borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: highlighted ? 'var(--dsw-alias-interactive-bg-hover, rgba(130,130,140,0.16))' : 'transparent',
        color: 'inherit', cursor: 'pointer',
      }),
      dropdownOptionLabel: { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      dropdownCheck: { flex: 'none', color: C.accent, fontSize: '12px', lineHeight: 1 },
      promptTextarea: { ...S_BASE.textarea, minHeight: '150px' },
      promptBar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'space-between' },
      modelSectionTitle: { fontSize: '13px', fontWeight: 600, lineHeight: 1.5, color: C.text },
    }

    // ═══ 5. LLM 体验优化面板（嵌入主设置页的“LLM 体验优化”标签）════════════
    function SettingsCard (props) {
      const view = props && (props.view === 'llm' || props.view === 'surgery') ? props.view : 'all'
      const showLLM = view !== 'surgery'
      const showSurgery = view !== 'llm'
      const s = useStore()
      const [msg, setMsg] = useState(null)
      const [promptDrafts, setPromptDrafts] = useState({})
      const [openPrompts, setOpenPrompts] = useState({})
      const [maxCharsDraft, setMaxCharsDraft] = useState(null)
      const maxCharsTimer = useRef(null)
      const pendingMaxChars = useRef(null)
      const flashTimer = useRef(null)
      const flash = (text, bad) => {
        setMsg({ text, bad })
        if (flashTimer.current) clearTimeout(flashTimer.current)
        flashTimer.current = window.setTimeout(() => {
          flashTimer.current = null
          setMsg(null)
        }, 2600)
      }
      useEffect(() => () => {
        if (flashTimer.current) clearTimeout(flashTimer.current)
        if (maxCharsTimer.current) {
          clearTimeout(maxCharsTimer.current)
          maxCharsTimer.current = null
          const pending = pendingMaxChars.current
          pendingMaxChars.current = null
          if (pending !== null) void save({ suggestMaxChars: pending })
        }
      }, [])

      // 保存序号：连续改两处时，先回的响应不能盖掉后一次的结果。
      const saveSeq = useRef(0)
      const apply = useCallback(async (patch, okText) => {
        const seq = ++saveSeq.current
        try {
          const j = await save(patch)
          if (seq !== saveSeq.current) return false
          state = {
            ...state,
            settings: { ...state.settings, ...(j.settings || {}) },
            prompts: j.prompts !== undefined ? j.prompts : state.prompts,
            features: j.features || state.features,
            settingsPath: j.settingsPath || state.settingsPath,
            error: null,
          }
          emit()
          if (okText) flash(okText, false)
          return true
        } catch (e) {
          if (seq !== saveSeq.current) return false
          flash(t('saveFailed', { error: (e && e.message) || t('stillRunning') }), true)
          return false
        }
      }, [])

      // ── 提示词编辑：失焦保存；空白或恢复默认写空串（服务端回退内置默认）──
      const promptInfo = s.prompts || {}
      const promptDefaults = promptInfo.defaults || {}
      const promptEffective = promptInfo.effective || {}
      const promptCustomized = promptInfo.customized || {}
      const promptMaxChars = Number.isInteger(promptInfo.maxChars) ? promptInfo.maxChars : 8000

      const promptValue = (key) => {
        if (Object.prototype.hasOwnProperty.call(promptDrafts, key)) return promptDrafts[key]
        if (typeof promptEffective[key] === 'string') return promptEffective[key]
        return typeof s.settings[key] === 'string' ? s.settings[key] : ''
      }
      const clearPromptDraft = (key, expected) => {
        setPromptDrafts((prev) => {
          if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev
          if (expected !== undefined && prev[key] !== expected) return prev
          const next = { ...prev }
          delete next[key]
          return next
        })
      }
      const savePromptDraft = (key) => {
        if (!Object.prototype.hasOwnProperty.call(promptDrafts, key)) return
        const draft = promptDrafts[key]
        const fallback = typeof promptDefaults[key] === 'string' ? promptDefaults[key] : ''
        const trimmed = typeof draft === 'string' ? draft.trim() : ''
        const value = trimmed === '' || trimmed === fallback.trim() ? '' : draft
        void apply({ [key]: value }, t('prompt.saved')).then((ok) => {
          if (!ok) return
          clearPromptDraft(key, draft)
        })
      }
      const resetPrompt = (key) => {
        const draftBefore = Object.prototype.hasOwnProperty.call(promptDrafts, key) ? promptDrafts[key] : undefined
        void apply({ [key]: '' }, t('prompt.resetSaved')).then((ok) => {
          if (!ok) return
          clearPromptDraft(key, draftBefore)
        })
      }
      const togglePrompt = (key) => {
        setOpenPrompts((prev) => ({ ...prev, [key]: !prev[key] }))
      }
      const promptEditor = (key, labelKey, hintKey) => {
        const value = promptValue(key)
        const customized = Boolean(promptCustomized[key])
        const draftExists = Object.prototype.hasOwnProperty.call(promptDrafts, key)
        const resetDisabled = !customized && !draftExists
        return h(Section, {
          key: 'prompt-' + key,
          title: t('prompt.sectionTitle'),
          hint: customized ? t('prompt.customized') : t('prompt.default'),
          open: Boolean(openPrompts[key]),
          onToggle: () => togglePrompt(key),
        },
          h('span', { style: S.hint }, t(hintKey)),
          h('textarea', {
            style: S.promptTextarea,
            value,
            maxLength: promptMaxChars,
            spellCheck: false,
            'aria-label': t(labelKey),
            'data-comfort-prompt': key,
            onChange: (e) => setPromptDrafts((prev) => ({ ...prev, [key]: e.target.value })),
            onBlur: () => savePromptDraft(key),
          }),
          h('div', { style: S.promptBar },
            h('span', { style: S.hint }, t('prompt.chars', { count: String(value).length, max: promptMaxChars })),
            h('button', {
              type: 'button',
              style: S.btn(resetDisabled),
              disabled: resetDisabled,
              'data-comfort-prompt-reset': key,
              onMouseDown: (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault() },
              onClick: () => resetPrompt(key),
            }, t('prompt.reset')),
          ),
        )
      }

      const featureToggle = (key, labelKey) => h(Toggle, {
        on: Boolean(s.settings[key]),
        label: t(labelKey),
        onChange: (v) => apply({ [key]: v }, t(v ? 'savedFeatureOn' : 'savedFeatureOff')),
      })

      // 建议字数上限：拖动中只改本地预览值，停手 350ms 才写盘（拖动中逐次保存会刷爆日志与提示条）。
      const rawMaxChars = Number(s.settings.suggestMaxChars)
      const storedMaxChars = Number.isInteger(rawMaxChars) ? Math.min(64, Math.max(8, rawMaxChars)) : 32
      const maxCharsValue = maxCharsDraft === null ? storedMaxChars : maxCharsDraft
      const queueMaxChars = (value) => {
        setMaxCharsDraft(value)
        pendingMaxChars.current = value
        if (maxCharsTimer.current) clearTimeout(maxCharsTimer.current)
        maxCharsTimer.current = window.setTimeout(() => {
          maxCharsTimer.current = null
          const pending = pendingMaxChars.current
          pendingMaxChars.current = null
          if (pending === null) return
          void apply({ suggestMaxChars: pending }, t('saved')).then((ok) => {
            if (ok) setMaxCharsDraft((current) => (current === pending ? null : current))
          })
        }, 350)
      }

      const globalOn = s.settings.enabled !== false
      const enabled = s.settings.llmEnabled !== false
      const activeCount = FEATURES.filter((item) => {
        if (item.id === 'surgery') return false
        if (s.features && typeof s.features[item.id] === 'boolean') return s.features[item.id]
        return globalOn && enabled && Boolean(s.settings[item.settingsKey])
      }).length
      const statusText = s.error
        ? t('statusError', { error: s.error })
        : s.loading
          ? t('statusLoading')
          : !globalOn || !enabled
            ? t('statusOff')
            : t('statusActive', { count: activeCount })

      // ── LLM 模型目录（remote.models.catalog）────────────────────────────
      const remoteAvailable = Boolean(modelsRemote && typeof modelsRemote.catalog === 'function')
      const [catalog, setCatalog] = useState(null)
      const [catalogStatus, setCatalogStatus] = useState('idle')
      const [catalogError, setCatalogError] = useState(null)
      const catalogSeq = useRef(0)
      const loadCatalog = useCallback(() => {
        const remote = modelsRemote
        if (!remote || typeof remote.catalog !== 'function') {
          setCatalog(null)
          setCatalogStatus('unavailable')
          setCatalogError(null)
          return
        }
        const seq = ++catalogSeq.current
        setCatalogStatus('loading')
        setCatalogError(null)
        let pending
        try {
          pending = remote.catalog()
        } catch (error) {
          setCatalog(null)
          setCatalogStatus('error')
          setCatalogError((error && error.message) || String(error))
          return
        }
        Promise.resolve(pending).then((response) => {
          if (seq !== catalogSeq.current) return
          if (!response || response.ok !== true) {
            const failure = response && response.error
            const message = failure && typeof failure === 'object'
              ? [failure.code, failure.message].filter(Boolean).join(': ')
              : 'unavailable'
            throw new Error(message || 'unavailable')
          }
          setCatalog(response.value || null)
          setCatalogStatus('ready')
        }).catch((error) => {
          if (seq !== catalogSeq.current) return
          setCatalog(null)
          setCatalogStatus('error')
          setCatalogError((error && error.message) || String(error))
        })
      }, [])
      useEffect(() => {
        loadCatalog()
        return () => { catalogSeq.current += 1 }
      }, [loadCatalog, remoteAvailable])

      const modelGroups = catalog && Array.isArray(catalog.groups)
        ? catalog.groups.filter((group) => group && Array.isArray(group.models) && group.models.length > 0)
        : []
      const catalogReady = catalogStatus === 'ready'
      const hasCatalog = modelGroups.length > 0
      const failedProviders = catalog && Array.isArray(catalog.failures)
        ? catalog.failures.filter((item) => item && typeof item.name === 'string').map((item) => item.name)
        : []
      const providerOptions = modelGroups.map((group) => ({
        value: group.id,
        label: group.name && group.name !== group.id ? group.name : group.id,
        title: group.id,
      }))

      // 0.10.0 起推荐与上下文自压缩固定跟随当前会话；只有优化保留独立模型配置，放在优化卡片内。
      const OPTIMIZE_MODEL_KEYS = {
        source: 'optimizeModelSource',
        provider: 'optimizeProvider',
        model: 'optimizeModel',
        effort: 'optimizeReasoningEffort',
      }

      const readModelConfig = (keys) => {
        const source = s.settings[keys.source] === 'configured' ? 'configured' : 'session'
        const provider = String(s.settings[keys.provider] || '').trim()
        const model = String(s.settings[keys.model] || '').trim()
        const effort = String(s.settings[keys.effort] || '').trim()
        const providerGroup = modelGroups.find((group) => group.id === provider) || null
        const modelEntry = providerGroup
          ? providerGroup.models.find((entry) => entry.id === model) || null
          : null
        const effortOptions = modelEntry && modelEntry.reasoning && Array.isArray(modelEntry.reasoning.efforts)
          ? modelEntry.reasoning.efforts.filter((option) => option && typeof option.id === 'string')
          : []
        const effortValid = effort === '' || effortOptions.some((option) => option.id === effort)
        const invalid = source === 'configured' && catalogReady
          && (providerGroup === null || modelEntry === null || !effortValid)
        return { source, provider, model, effort, providerGroup, modelEntry, effortOptions, effortValid, invalid }
      }

      const changeModelSource = (keys, cfg, next) => {
        if (next === cfg.source) return
        if (next === 'session') {
          void apply({ [keys.source]: 'session' }, t('saved'))
          return
        }
        if (!hasCatalog) return
        if (cfg.providerGroup !== null && cfg.modelEntry !== null && cfg.effortValid) {
          void apply({ [keys.source]: 'configured' }, t('saved'))
          return
        }
        const preferred = catalog && catalog.default ? catalog.default : null
        const group = (preferred && modelGroups.find((item) => item.id === preferred.provider)) || modelGroups[0]
        if (!group || group.models.length === 0) return
        const model = (preferred && group.models.find((item) => item.id === preferred.model)) || group.models[0]
        void apply({
          [keys.source]: 'configured',
          [keys.provider]: group.id,
          [keys.model]: model.id,
          [keys.effort]: '',
        }, t('saved'))
      }
      const changeProvider = (keys, nextProvider) => {
        const group = modelGroups.find((item) => item.id === nextProvider)
        if (!group || group.models.length === 0) return
        void apply({ [keys.provider]: group.id, [keys.model]: group.models[0].id, [keys.effort]: '' }, t('saved'))
      }
      const changeModelId = (keys, providerGroup, nextModel) => {
        if (!providerGroup || !providerGroup.models.some((item) => item.id === nextModel)) return
        void apply({ [keys.model]: nextModel, [keys.effort]: '' }, t('saved'))
      }
      const changeEffort = (keys, nextEffort) => {
        void apply({ [keys.effort]: nextEffort }, t('saved'))
      }

      const modelOptionsFor = (providerGroup) => (providerGroup ? providerGroup.models : []).map((model) => ({
        value: model.id,
        label: model.name || model.id,
        title: model.id,
      }))

      let catalogStatusLine = null
      if (catalogStatus === 'loading' && !hasCatalog) {
        catalogStatusLine = h('span', { style: S.hint, role: 'status' }, t('assist.llm.loading'))
      } else if (catalogStatus === 'error') {
        catalogStatusLine = h('span', { style: S.msg(true), role: 'alert' }, t('assist.llm.catalogError', { error: catalogError || '' }))
      } else if (catalogStatus === 'unavailable') {
        catalogStatusLine = h('span', { style: S.hint }, t('assist.llm.catalogUnavailable'))
      } else if (catalogReady && failedProviders.length > 0) {
        catalogStatusLine = h('span', { style: S.hint }, t('assist.llm.partialFailure', { providers: failedProviders.join(', ') }))
      }

      const refreshCatalogButton = remoteAvailable
        ? h('button', {
            type: 'button',
            style: S.link,
            disabled: catalogStatus === 'loading',
            title: t('assist.llm.refresh'),
            onClick: () => loadCatalog(),
          }, catalogStatus === 'loading' ? t('assist.llm.refreshing') : t('assist.llm.refresh'))
        : null

      const optimizeModelSection = (() => {
        const cfg = readModelConfig(OPTIMIZE_MODEL_KEYS)
        const sourceChips = h('div', { style: S.chips },
          [['session', t('assist.llm.sourceSession')], ['configured', t('assist.llm.sourceConfigured')]].map(([value, label]) => {
            const active = cfg.source === value
            const blocked = value === 'configured' && !hasCatalog
            const chipStyle = blocked ? { ...S.chip(active), opacity: 0.5, cursor: 'default' } : S.chip(active)
            return h('button', {
              key: value,
              type: 'button',
              style: chipStyle,
              'aria-pressed': active ? 'true' : 'false',
              disabled: blocked,
              title: blocked ? t('assist.llm.sourceConfiguredBlocked') : undefined,
              onClick: () => changeModelSource(OPTIMIZE_MODEL_KEYS, cfg, value),
            }, label)
          }),
        )
        const modelOptions = modelOptionsFor(cfg.providerGroup)
        const effortChoices = [{ value: '', label: t('assist.llm.effortDefault'), title: t('assist.llm.effortDefault') }]
          .concat(cfg.effortOptions.map((effort) => ({
            value: effort.id,
            label: effort.name || effort.id,
            title: effort.id,
          })))
        const configuredFields = cfg.source === 'configured' && hasCatalog
          ? h('div', { style: S.selectRow },
              h('div', { style: S.selectField },
                h('span', { style: S.label }, t('assist.llm.provider')),
                h(Dropdown, {
                  value: cfg.providerGroup ? cfg.provider : '',
                  options: providerOptions,
                  placeholder: t('assist.llm.providerPlaceholder'),
                  ariaLabel: t('assist.llm.provider'),
                  dataAttr: 'data-comfort-model-provider-optimize',
                  onChange: (nextProvider) => changeProvider(OPTIMIZE_MODEL_KEYS, nextProvider),
                }),
              ),
              h('div', { style: S.selectField },
                h('span', { style: S.label }, t('assist.llm.model')),
                h(Dropdown, {
                  value: cfg.modelEntry ? cfg.model : '',
                  options: modelOptions,
                  placeholder: t('assist.llm.modelPlaceholder'),
                  disabled: cfg.providerGroup === null,
                  ariaLabel: t('assist.llm.model'),
                  dataAttr: 'data-comfort-model-id-optimize',
                  onChange: (nextModel) => changeModelId(OPTIMIZE_MODEL_KEYS, cfg.providerGroup, nextModel),
                }),
              ),
              h('div', { style: S.selectField },
                h('span', { style: S.label }, t('assist.llm.effort')),
                h(Dropdown, {
                  value: cfg.effortValid ? cfg.effort : '',
                  options: effortChoices,
                  placeholder: t('assist.llm.effortDefault'),
                  disabled: cfg.modelEntry === null,
                  ariaLabel: t('assist.llm.effort'),
                  dataAttr: 'data-comfort-model-effort-optimize',
                  onChange: (nextEffort) => changeEffort(OPTIMIZE_MODEL_KEYS, nextEffort),
                }),
              ),
            )
          : null
        return h('div', {
          key: 'optimize-model',
          style: P.section,
          'data-comfort-model-group': 'optimize',
        },
          h('div', { style: S.modelSectionTitle }, t('feature.optimize.modelTitle')),
          h(Row, {
            title: t('assist.llm.sourceTitle'),
            desc: cfg.source === 'session' ? t('assist.llm.sourceSessionDesc') : t('assist.llm.sourceConfiguredDesc'),
            control: sourceChips,
          }),
          configuredFields,
          cfg.invalid
            ? h('span', { style: S.msg(true), role: 'alert', 'data-comfort-model-invalid': '' }, t('assist.llm.selectionInvalid'))
            : null,
          catalogStatusLine,
          (catalogReady && hasCatalog) || refreshCatalogButton !== null
            ? h('div', { style: S.row },
                catalogReady && hasCatalog ? h('span', { style: S.hint }, t('assist.llm.catalogHint')) : null,
                refreshCatalogButton,
              )
            : null,
        )
      })()

      const mode = s.settings.surgeryTrigger === 'proactive' ? 'proactive' : 'user-only'
      const modeLabel = t(mode === 'proactive' ? 'surgery.mode.proactive' : 'surgery.mode.user')
      const surgeryCard = h(Card, {
        key: 'surgery',
        title: t('feature.surgery.title'),
        desc: t('feature.surgery.desc'),
        children: h(Stack, { gap: '12px' },
          h(Row, {
            title: t('feature.surgery.toggle'),
            control: featureToggle('surgeryEnabled', 'feature.surgery.toggle'),
          }),
          h(Row, {
            title: t('feature.surgery.trigger'),
            desc: t('feature.surgery.triggerDesc'),
            control: h(ChipGroup, {
              value: mode,
              options: [
                ['user-only', t('feature.surgery.modeUser')],
                ['proactive', t('feature.surgery.modeProactive')],
              ],
              onChange: (key) => apply({ surgeryTrigger: key }, t('saved')),
            }),
          }),
          h('span', { style: S.hint }, t('feature.surgery.hint', { mode: modeLabel })),
          h('span', { style: S.hint }, t('feature.surgery.modelHint')),
          promptEditor('surgeryPrompt', 'prompt.surgeryLabel', 'prompt.hintSurgery'),
        ),
      })

      const llmCards = showLLM ? [
        h(Card, {
          key: 'llm-master',
          title: t('title'),
          desc: t('desc'),
          action: h(Inline, { gap: '8px' },
            h('span', { style: S.hint }, statusText),
            h(Toggle, {
              on: enabled,
              label: t('toggleAll'),
              onChange: (v) => apply({ llmEnabled: v }, t(v ? 'savedOn' : 'savedOff')),
            }),
          ),
        }),
        h(Card, {
            key: 'suggest',
            title: t('feature.suggest.title'),
            desc: t('feature.suggest.desc'),
            children: h(Stack, { gap: '12px' },
              h(Row, {
                title: t('feature.suggest.title'),
                control: featureToggle('suggestEnabled', 'feature.suggest.title'),
              }),
              h(Row, {
                title: t('feature.suggest.auto'),
                desc: t('feature.suggest.autoDesc'),
                control: featureToggle('suggestAuto', 'feature.suggest.auto'),
              }),
              h(Slider, {
                label: t('feature.suggest.maxChars'),
                value: maxCharsValue,
                min: 8,
                max: 64,
                step: 4,
                valueText: t('feature.suggest.maxCharsValue', { value: String(maxCharsValue) }),
                hint: t('feature.suggest.maxCharsDesc'),
                disabled: !s.settings.suggestEnabled,
                onChange: queueMaxChars,
              }),
              promptEditor('suggestPrompt', 'prompt.suggestLabel', 'prompt.hintSuggest'),
            ),
          }),
          h(Card, {
            key: 'optimize',
            title: t('feature.optimize.title'),
            desc: t('feature.optimize.desc'),
            children: h(Stack, { gap: '12px' },
              h(Row, {
                title: t('feature.optimize.title'),
                control: featureToggle('optimizeEnabled', 'feature.optimize.title'),
              }),
              optimizeModelSection,
              promptEditor('optimizePrompt', 'prompt.optimizeLabel', 'prompt.hintOptimize'),
            ),
          }),
      ] : []
      const surgeryCards = showSurgery ? [surgeryCard] : []
      return h('div', { style: { display: 'grid', gap: '16px' } },
        msg ? h(StatusLine, { state: msg.bad ? 'error' : 'saved', text: msg.text }) : null,
        ...llmCards,
        ...surgeryCards,
      )
    }

    // ═══ 6. 挂载（由 dsh-comfort 主客户端在 apply 中调用）═══════════════════
    function mount (ctx) {
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'dsh-comfort-llm-dicts')
        t = ctx.locale.bind(NS)
      } else {
        console.warn(LOG, t('localeFallback'))
      }

      // 模型目录：设置页优化卡片的模型下拉读取它（与 DSH 自带模型选择器同源）。
      modelsRemote = null
      if (typeof ctx.inject === 'function') {
        ctx.inject(['remote', 'remote.models'], (child) => {
          modelsRemote = child.remote.models
          return () => { modelsRemote = null }
        })
      }

      // 轮询：只在前台刷新，页面隐藏时停手。
      ctx.effect(() => {
        refresh()
        const timer = setInterval(() => { if (!document.hidden) refresh() }, POLL_MS)
        const onVisible = () => { if (!document.hidden) refresh() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, 'dsh-comfort-llm-poll')

      // 提示词助手（推荐条 + 优化按钮）独立 chunk；总是加载，开关在组件内现读。
      if (typeof require.async === 'function') {
        ctx.effect(() => {
          let disposed = false
          let disposeAssist = null
          require.async('./client.llm-assist.js')
            .then((mod) => {
              if (disposed) return
              disposeAssist = mod.mount(ctx, { t, featureOn, setting })
            })
            .catch((error) => console.warn(LOG, '提示词助手加载失败：', error))
          return () => {
            disposed = true
            if (typeof disposeAssist === 'function') disposeAssist()
          }
        }, 'dsh-comfort-llm-assist')
      }
    }

    return { mount, SettingsPanel: SettingsCard }
  },
})
