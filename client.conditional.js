// dsh-comfort“条件规则”设置面板 chunk（原 dsh-conditional-rules 浏览器半）
//
// 由主设置页在“条件规则”详情页首次激活时 require.async 加载，挂在主 Page 的详情面板内：
// 规则列表、规则编辑、试算、统计与最近注入。
// 契约：
//   · window.__ModuleLoader__.load({ id, chunk, factory }) —— id 必须等于主包名 dsh-comfort
//   · factory 里的 require 只认白名单模块（react），不能 import 项目内相对路径
//   · 不 require 任何 @deepseek-ai/dsh-client-* 包
//   · 样式只用 --dsw-alias-* 主题 token，且都带 fallback
//   · 通用控件与样式来自共享 UI 基座（`// @ui-kit v…` 段）；改基座后跑
//     `node tools/sync-ui-kit.mjs` 同步，`node tools/check-ui-kit.mjs` 校验

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.conditional.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // ═══ 1. 常量 ═══════════════════════════════════════════════════════
    const API = '/api/dsh-comfort/rules'
    const NS = 'conditionalInject'

    const DICTS = {
      zh: {
        nav: '条件规则',
        title: '条件规则',
        desc: '满足条件时自动把一段话注入对话；条件不变时不会重复注入。',
        'status.connecting': '连接中…',
        'status.unavailable': '不可用',
        'status.on': '已开启',
        'status.globalOff': '页面总开关已关闭：注入已暂停',
        'status.off': '已关闭',
        'count.rules': '{n} 条规则',
        'list.empty': '还没有规则。点“新增规则”开始。',
        'list.add': '新增规则',
        'rule.name': '名称',
        'rule.enabled': '启用',
        'rule.enabledDesc': '关闭后所有规则停止求值，设置仍保留',
        'rule.hits': '命中 {n} 次',
        'rule.stats': '统计',
        'rule.statsSession': '本会话 {n} 次',
        'rule.statsTotal': '累计 {n} 次 / {s} 个会话',
        'rule.statsLast': '最近 {t}',
        'rule.statsNever': '尚未命中',
        'rule.edit': '编辑',
        'rule.done': '收起',
        'rule.remove': '删除',
        'rule.confirmRemove': '确认删除',
        'match.all': '全部满足',
        'match.any': '任一满足',
        'rule.conditions': '条件',
        'rule.always': '始终注入',
        'rule.noConditions': '没有条件：这条规则每次都会命中（内容不变时不会重复注入）',
        'rule.addCondition': '加条件',
        'rule.text': '注入内容',
        'rule.textPlaceholder': '条件满足时要注入的那段话',
        'rule.textHint': '点击下面的占位符插入到光标处',
        'rule.varInsert': '插入 {name}',
        'var.percent': '占用%',
        'var.used': '已用',
        'var.remaining': '剩余',
        'var.turn': '回合',
        'var.step': '步',
        'var.userText': '用户消息',
        'var.tool': '工具名',
        'var.ruleName': '规则名',
        'rule.limits': '触发限制',
        'rule.once': '每会话仅一次',
        'rule.onceDesc': '命中一次后本会话不再触发',
        'rule.cooldown': '冷却回合',
        'rule.cooldownDesc': '命中后 N 个回合内不再触发，0 表示不限',
        'rule.scope': '作用范围',
        'scope.global': '所有会话',
        'scope.project': '指定项目',
        'scope.session': '指定会话',
        'scope.valueProject': '项目目录名或完整路径',
        'scope.valueSession': '会话 id',
        'cond.context': '上下文占用',
        'cond.keyword': '用户关键词',
        'cond.turn': '回合数',
        'cond.tool': '工具调用',
        'cond.remove': '移除',
        'cond.always': '无条件',
        'cond.toAlways': '删掉这条条件，规则变为无条件',
        'op.gte': '≥',
        'op.lte': '≤',
        'op.between': '介于',
        'op.eq': '等于',
        'op.every': '每',
        'val.percent': '%',
        'val.turn': '回合',
        'ph.pattern': '正则，如 部署|上线',
        'ph.flags': '标志，如 i',
        'ph.toolName': '如 bash',
        'phase.before': '调用前',
        'phase.after': '调用后',
        'save': '保存',
        'saved': '已保存',
        'saveFailed': '保存失败',
        'saveIncomplete': '规则“{name}”的条件还没填完（关键词或工具名），填好并移开光标后才会保存',
        'trace.title': '最近注入',
        'trace.desc': '对话里只在快照变化时才出现；这里记录每次命中的规则与原文（重启清空）。',
        'trace.clear': '清空记录',
        'trace.empty': '还没有注入记录',
        'stats.title': '统计看板',
        'stats.desc': '按命中次数排序；点卡片看明细（持久化，重启不丢）',
        'stats.clear': '清空统计',
        'stats.empty': '还没有命中记录',
        'stats.cardHint': '点击查看命中明细',
        'stats.detail': '“{name}”的命中明细',
        'stats.detailMeta': '涉及 {n} 个会话 · 最近 {at}',
        'stats.turn': '回合 {n}',
        'unsaved': '未保存',
        'preview.title': '试算',
        'preview.subtitle': '用假状态看哪些规则会命中，不写进对话',
        'preview.expand': '展开',
        'preview.collapse': '收起',
        'preview.percent': '上下文占用 %',
        'preview.turn': '回合',
        'preview.userText': '用户消息',
        'preview.tool': '工具名',
        'preview.run': '试算',
        'preview.matched': '命中：{names}',
        'preview.none': '没有规则命中',
        'preview.output': '会注入的内容',
        'preview.running': '计算中…',
        'err.host': '无法连接宿主路由',
      },
      en: {
        nav: 'Conditional Rules',
        title: 'Conditional Rules',
        desc: 'Injects a block into the conversation when conditions match; unchanged text is not re-injected.',
        'status.connecting': 'Connecting…',
        'status.unavailable': 'Unavailable',
        'status.on': 'On',
        'status.globalOff': 'Master switch is off: injection is paused',
        'status.off': 'Off',
        'count.rules': '{n} rules',
        'list.empty': 'No rules yet. Click "Add rule" to start.',
        'list.add': 'Add rule',
        'rule.name': 'Name',
        'rule.enabled': 'Enabled',
        'rule.enabledDesc': 'Turning this off stops evaluation; rules are kept',
        'rule.hits': 'Hit {n} times',
        'rule.stats': 'Stats',
        'rule.statsSession': '{n} in this session',
        'rule.statsTotal': '{n} total / {s} sessions',
        'rule.statsLast': 'last {t}',
        'rule.statsNever': 'never',
        'rule.edit': 'Edit',
        'rule.done': 'Collapse',
        'rule.remove': 'Delete',
        'rule.confirmRemove': 'Confirm delete',
        'match.all': 'All must hold',
        'match.any': 'Any holds',
        'rule.conditions': 'Conditions',
        'rule.always': 'Always',
        'rule.noConditions': 'No conditions: this rule fires every time (unchanged text is not re-injected)',
        'rule.addCondition': 'Add condition',
        'rule.text': 'Injected text',
        'rule.textPlaceholder': 'What to inject when the conditions match',
        'rule.textHint': 'Click a placeholder below to insert it at the cursor',
        'rule.varInsert': 'Insert {name}',
        'var.percent': 'usage %',
        'var.used': 'used',
        'var.remaining': 'left',
        'var.turn': 'turn',
        'var.step': 'step',
        'var.userText': 'user text',
        'var.tool': 'tool',
        'var.ruleName': 'rule name',
        'rule.limits': 'Trigger limits',
        'rule.once': 'Once per session',
        'rule.onceDesc': 'After one hit, never fires again in this session',
        'rule.cooldown': 'Cooldown turns',
        'rule.cooldownDesc': 'Do not fire again for N turns after a hit; 0 means no limit',
        'rule.scope': 'Scope',
        'scope.global': 'All sessions',
        'scope.project': 'Project',
        'scope.session': 'Session',
        'scope.valueProject': 'Project folder name or full path',
        'scope.valueSession': 'Session id',
        'cond.context': 'Context usage',
        'cond.keyword': 'User keyword',
        'cond.turn': 'Turn count',
        'cond.tool': 'Tool call',
        'cond.remove': 'Remove',
        'cond.always': 'Unconditional',
        'cond.toAlways': 'Remove this condition; the rule then fires unconditionally',
        'op.gte': '≥',
        'op.lte': '≤',
        'op.between': 'Between',
        'op.eq': '=',
        'op.every': 'Every',
        'val.percent': '%',
        'val.turn': 'turns',
        'ph.pattern': 'Regex, e.g. deploy|release',
        'ph.flags': 'Flags, e.g. i',
        'ph.toolName': 'e.g. bash',
        'phase.before': 'Before call',
        'phase.after': 'After call',
        'save': 'Save',
        'saved': 'Saved',
        'saveFailed': 'Save failed',
        'saveIncomplete': 'Rule "{name}" has an unfinished condition; fill it in and move focus away to save.',
        'trace.title': 'Recent injections',
        'trace.desc': 'Chat shows an injection only when the snapshot changes; this list keeps every hit (cleared on restart).',
        'trace.clear': 'Clear',
        'trace.empty': 'No injections yet',
        'stats.title': 'Hit statistics',
        'stats.desc': 'Sorted by hit count; click a card for details (persisted across restarts)',
        'stats.clear': 'Clear stats',
        'stats.empty': 'No hits recorded yet',
        'stats.cardHint': 'Click to see hit details',
        'stats.detail': 'Hits for "{name}"',
        'stats.detailMeta': '{n} sessions · last {at}',
        'stats.turn': 'turn {n}',
        'unsaved': 'Unsaved',
        'preview.title': 'Dry run',
        'preview.subtitle': 'Test with fake state — nothing is written to the conversation',
        'preview.expand': 'Show',
        'preview.collapse': 'Hide',
        'preview.percent': 'Context usage %',
        'preview.turn': 'Turn',
        'preview.userText': 'User message',
        'preview.tool': 'Tool name',
        'preview.run': 'Run',
        'preview.matched': 'Matched: {names}',
        'preview.none': 'No rule matched',
        'preview.output': 'Text that would be injected',
        'preview.running': 'Calculating…',
        'err.host': 'Cannot reach the host route',
      },
    }

    /** 占位符替换。 */
    function fill (template, params) {
      if (typeof template !== 'string') return template
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m))
    }

    let t = (key, params) => fill(DICTS.zh[key] === undefined ? key : DICTS.zh[key], params)

    const CONDITION_TYPES = ['context', 'keyword', 'turn', 'tool']
    const VARIABLES = ['percent', 'used', 'remaining', 'turn', 'step', 'userText', 'tool', 'ruleName']

    /** 新建一条空规则。 */
    function blankRule (index) {
      return {
        id: 'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        name: t('list.add') + ' ' + (index + 1),
        enabled: true,
        scope: { type: 'global' },
        match: 'all',
        conditions: [{ type: 'context', op: 'gte', value: 80 }],
        action: { text: '', once: false, cooldownTurns: 0 },
      }
    }

    // ═══ 2. store：轮询与写入 ══════════════════════════════════════════
    let state = {
      loading: true,
      error: null,
      version: '',
      settings: { enabled: true, rules: [] },
      sessions: [],
      currentSessionId: '',
      hitsBySession: {},
      hitStats: {},
      trace: [],
      stats: [],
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
          settings: j.settings || state.settings,
          sessions: Array.isArray(j.sessions) ? j.sessions : [],
          currentSessionId: typeof j.currentSessionId === 'string' ? j.currentSessionId : '',
          hitsBySession: j.hitsBySession && typeof j.hitsBySession === 'object' ? j.hitsBySession : {},
          hitStats: j.hitStats && typeof j.hitStats === 'object' ? j.hitStats : {},
          trace: Array.isArray(j.trace) ? j.trace : [],
          stats: Array.isArray(j.stats) ? j.stats : [],
        }
      } catch (e) {
        state = { ...state, loading: false, error: (e && e.message) || t('err.host') }
      }
      emit()
    }

    async function save (rules, enabled) {
      const body = {}
      if (Array.isArray(rules)) body.rules = rules
      if (typeof enabled === 'boolean') body.enabled = enabled
      const r = await fetch(API + '/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let j = null
      try { j = await r.json() } catch { /* 非 JSON 按失败处理 */ }
      if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP ' + r.status))
      state = { ...state, settings: j.settings || state.settings, error: null }
      emit()
      return j
    }

    /** 清空宿主侧“最近注入”记录（只影响内存，不动规则）。 */
    async function clearTrace () {
      await fetch(API + '/trace/clear', { method: 'POST' })
      refresh()
    }

    /** 清空持久化统计（会写文件）。 */
    async function clearStats () {
      await fetch(API + '/stats/clear', { method: 'POST' })
      refresh()
    }

    async function dryRun (payload) {
      const r = await fetch(API + '/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = await r.json()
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

    // ═══ 3. 样式（通用键来自共享基座，本插件只加特有键）═════════════════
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
    const S = {
      ...S_BASE,
      // 区块小标题：比标签重、比正文轻，用来分组而不是靠边框
      groupLabel: { fontSize: '12px', fontWeight: 600, color: C.dim, letterSpacing: '0.01em' },
      // 规则卡片：一条规则一张卡，头部整行可点开编辑
      ruleCard: { border: '1px solid ' + C.border, borderRadius: C.radiusSm, overflow: 'hidden', boxSizing: 'border-box' },
      ruleHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 12px', flexWrap: 'wrap' },
      ruleHeadOpen: { background: C.surface },
      // 头部可点区域：撑满剩余宽度，但不包住开关与删除按钮（避免 button 嵌套）
      ruleHitArea: {
        display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
        flex: '1 1 auto', minWidth: 0, cursor: 'pointer', padding: '2px 0',
      },
      chevron: { fontSize: '11px', color: C.dim, flex: 'none', minWidth: '10px' },
      ruleName: { fontSize: '13.5px', fontWeight: 600, minWidth: 0 },
      ruleMeta: { fontSize: '12px', color: C.dim },
      // 展开区：浅底，内部靠间距分组，不再套第二层边框
      ruleBody: { display: 'grid', gap: '16px', padding: '14px 16px', borderTop: '1px solid ' + C.border },
      // 占位符：蓝色可点，点一下插到光标处
      varList: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
      varItem: { display: 'inline-flex', alignItems: 'baseline', gap: '4px', maxWidth: '100%' },
      varChip: {
        fontFamily: C.mono, fontSize: '12px', fontWeight: 500, padding: '3px 9px', borderRadius: '999px',
        border: '1px solid ' + C.accent, background: 'transparent', color: C.accent,
        cursor: 'pointer', flex: 'none', lineHeight: 1.5,
      },
      varDesc: { fontSize: '11.5px', color: C.dim },
      // 条件：左竖线表示从属，替掉原来的背景块
      condList: { display: 'grid', gap: '12px', paddingLeft: '12px', borderLeft: '2px solid ' + C.border },
      condHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      condParams: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      condIndex: { fontSize: '11.5px', color: C.dim, fontFamily: C.mono, minWidth: '16px' },
      numInput: { ...S_BASE.input, width: '72px' },
      // 按钮三档：主操作 / 次要 / 破坏
      primaryBtn: (disabled) => ({
        padding: '6px 14px', fontSize: '13px', lineHeight: 1.4, fontWeight: 600, borderRadius: C.radiusSm,
        border: '1px solid ' + (disabled ? C.border : C.accent),
        background: disabled ? 'transparent' : C.surface,
        color: disabled ? C.dim : C.text,
        boxShadow: disabled ? 'none' : 'inset 0 0 0 1px ' + C.accent,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1,
        transition: motion('border-color 120ms ease, background 120ms ease'),
      }),
      iconBtn: {
        width: '28px', height: '28px', padding: 0, lineHeight: 1, fontSize: '15px',
        border: '1px solid ' + C.border, borderRadius: C.radiusSm,
        background: 'transparent', color: C.dim, cursor: 'pointer', flex: 'none',
      },
      toolbar: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', paddingTop: '10px' },
      toolbarSpacer: { marginLeft: 'auto' },
      bodyText: {
        fontFamily: C.mono, fontSize: '12.5px', lineHeight: 1.65,
        whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        background: C.surface, border: '1px solid ' + C.border,
        borderRadius: C.radiusSm, padding: '9px 11px',
      },
      previewGrid: { display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' },
      // 追加条件的占位卡片：虚线框 + 居中加号，点整张卡都算点击
      addCondCard: {
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
        width: '100%', padding: '10px 12px',
        border: '1px dashed ' + C.border, borderRadius: C.radiusSm,
        background: 'transparent', color: C.dim, cursor: 'pointer',
        fontFamily: 'inherit', fontSize: '13px', lineHeight: 1.5,
        transition: motion('border-color 120ms ease, color 120ms ease'),
      },
      addCondPlus: { fontSize: '16px', lineHeight: 1, fontWeight: 600, color: C.accent },
      // 最近注入的一条记录：时间/规则名一行，原文一行
      traceRow: { display: 'grid', gap: '4px' },
      // 规则统计：一行几个数字，横排不够就换行
      statsRow: { display: 'flex', gap: '16px', flexWrap: 'wrap' },
      statItem: { fontSize: '12px', color: C.dim },
      // 统计看板：卡片网格 + 展开的明细
      statsGrid: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' },
      statCard: (active) => ({
        display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px',
        padding: '10px 12px', border: '1px solid ' + (active ? C.accent : C.border),
        borderRadius: C.radiusSm, background: active ? C.surface : 'transparent',
        boxShadow: active ? 'inset 0 0 0 1px ' + C.accent : 'none',
        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        transition: motion('border-color 120ms ease, background 120ms ease'),
      }),
      statName: {
        fontSize: '13px', fontWeight: 600, minWidth: 0,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      statCount: { fontSize: '17px', fontWeight: 700, color: C.accent, flex: 'none', fontVariantNumeric: 'tabular-nums' },
      statDetail: { display: 'grid', gap: '6px', marginTop: '10px', paddingLeft: '12px', borderLeft: '2px solid ' + C.border },
      statEvent: { fontSize: '12px' },
    }

    // ═══ 4. 规则编辑 ═══════════════════════════════════════════════════
    /**
     * 一个条件：两段式——第一行选类型，第二行给参数。
     * 挤在一行时类型 chip、操作符、数值、删除按钮会混在一起，看不出层级。
     */
    function ConditionEditor ({ cond, index, onChange, onRemove, only }) {
      // 第二个参数 = “这次改动要立刻落盘”：chip 这类离散切换即时保存，
      // 文本与数字输入等失焦再保存（commit）。界面上已没有保存按钮。
      const set = (patch, save) => onChange({ ...cond, ...patch }, save)
      const commit = () => onChange(cond, true)
      const ops = cond.type === 'turn' ? ['gte', 'lte', 'eq', 'every'] : ['gte', 'lte', 'between']
      const params = []

      if (cond.type === 'context' || cond.type === 'turn') {
        params.push(h(ChipGroup, {
          key: 'op',
          value: cond.op,
          options: ops.map((op) => [op, t('op.' + op)]),
          onChange: (op) => set({ op }, true),
        }))
        params.push(h('input', {
          key: 'v1',
          type: 'number', min: 0, max: cond.type === 'context' ? 100 : undefined, step: 1, style: S.numInput,
          value: cond.value, 'aria-label': t('cond.' + cond.type),
          onChange: (e) => set({ value: Number(e.target.value) }),
          onBlur: commit,
        }))
        if (cond.type === 'context' && cond.op === 'between') {
          params.push(h('span', { key: 'dash', style: S.hint }, '—'))
          params.push(h('input', {
            key: 'v2',
            type: 'number', min: 0, max: 100, style: S.numInput,
            value: cond.value2 === undefined ? 100 : cond.value2, 'aria-label': t('cond.context'),
            onChange: (e) => set({ value2: Number(e.target.value) }),
            onBlur: commit,
          }))
        }
        params.push(h('span', { key: 'unit', style: S.hint },
          cond.type === 'context' ? t('val.percent') : t('val.turn')))
      }

      if (cond.type === 'keyword') {
        params.push(h('input', {
          key: 'pattern',
          type: 'text', style: { ...S.textInput, flex: '1 1 200px', minWidth: '160px' },
          value: cond.pattern, placeholder: t('ph.pattern'), spellCheck: false,
          'aria-label': t('cond.keyword'),
          onChange: (e) => set({ pattern: e.target.value }),
          onBlur: commit,
        }))
        params.push(h('input', {
          key: 'flags',
          type: 'text', style: { ...S.textInput, width: '64px', flex: 'none' },
          value: cond.flags || '', placeholder: t('ph.flags'), spellCheck: false,
          'aria-label': t('ph.flags'),
          onChange: (e) => set({ flags: e.target.value }),
          onBlur: commit,
        }))
      }

      if (cond.type === 'tool') {
        params.push(h('input', {
          key: 'name',
          type: 'text', style: { ...S.textInput, flex: '1 1 160px', minWidth: '140px' },
          value: cond.name, placeholder: t('ph.toolName'), spellCheck: false,
          'aria-label': t('cond.tool'),
          onChange: (e) => set({ name: e.target.value }),
          onBlur: commit,
        }))
        params.push(h(ChipGroup, {
          key: 'phase',
          value: cond.phase,
          options: [['before', t('phase.before')], ['after', t('phase.after')]],
          onChange: (phase) => set({ phase }, true),
        }))
      }

      return h('div', { style: { display: 'grid', gap: '8px' } },
        h('div', { style: S.condHead },
          h('span', { style: S.condIndex }, '#' + (index + 1)),
          h(ChipGroup, {
            value: cond.type,
            options: CONDITION_TYPES.map((type) => [type, t('cond.' + type)]),
            onChange: (type) => {
              // 切类型只是本地编辑：新类型的参数还没填，立刻落盘会被服务端白名单丢掉条件，
              // 规则静默降级成“无条件”（2026-11-15 实测）。等参数填完失焦再保存。
              if (type === 'context') onChange({ type, op: 'gte', value: 80 }, false)
              else if (type === 'keyword') onChange({ type, pattern: '', flags: 'i' }, false)
              else if (type === 'turn') onChange({ type, op: 'gte', value: 1 }, false)
              else onChange({ type, name: '', phase: 'before' }, false)
            },
          }),
          h('span', { style: S.toolbarSpacer }),
          // 只剩一条条件时，删掉它就等于“无条件”——按钮直接写清后果，
          // 比一个 × 更贴近用户此刻的目的（2026-11-15 用户要求）
          h('button', {
            type: 'button', style: only ? S.link : S.iconBtn,
            title: only ? t('cond.toAlways') : t('cond.remove'),
            'aria-label': only ? t('cond.toAlways') : t('cond.remove'),
            onClick: onRemove,
          }, only ? t('cond.always') : '×'),
        ),
        h('div', { style: S.condParams }, ...params),
      )
    }

    /** 一条规则：折叠时是一张卡片的一行摘要，点头部展开编辑。 */
    function RuleEditor ({ rule, onChange, onRemove, hits, stats }) {
      // 新建的空规则默认展开：用户点“新增规则”就是要立刻填内容
      const [open, setOpen] = useState(!rule.action.text)
      const [confirming, setConfirming] = useState(false)
      const textRef = useRef(null)
      // 插入占位符后要把光标落到插入点之后；渲染完成才能设置选区
      const pendingCursor = useRef(null)

      useEffect(() => {
        if (pendingCursor.current === null) return
        const el = textRef.current
        if (!el || typeof el.setSelectionRange !== 'function') {
          pendingCursor.current = null
          return
        }
        el.focus()
        el.setSelectionRange(pendingCursor.current, pendingCursor.current)
        pendingCursor.current = null
      })

      // 同上：save=true 表示这次改动可以立即落盘，文本输入类走失焦提交（commit）
      const set = (patch, save) => onChange({ ...rule, ...patch }, save)
      const setAction = (patch, save) => set({ action: { ...rule.action, ...patch } }, save)
      const commit = () => onChange(rule, true)
      const typeNames = rule.conditions.map((cond) => t('cond.' + cond.type))
      const summary = rule.conditions.length === 0
        ? t('rule.always')
        : typeNames.join(rule.match === 'any' ? ' 或 ' : ' 且 ')

      const toggleOpen = () => setOpen(!open)
      const onHeadKey = (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        toggleOpen()
      }

      /** 在光标处插入占位符；没有光标（未聚焦过）就追加到末尾。 */
      const insertVar = (name) => {
        const token = '{{' + name + '}}'
        const text = rule.action.text || ''
        const el = textRef.current
        const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length
        const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : text.length
        setAction({ text: text.slice(0, start) + token + text.slice(end) })
        pendingCursor.current = start + token.length
      }

      return h('div', { style: S.ruleCard },
        h('div', { style: { ...S.ruleHead, ...(open ? S.ruleHeadOpen : {}) } },
          h(Toggle, {
            on: rule.enabled !== false,
            label: t('rule.enabled'),
            onChange: (v) => set({ enabled: v }, true),
          }),
          // 可点区域：点这里展开/收起。开关与删除在区域外，避免 button 嵌套
          h('div', {
            style: S.ruleHitArea,
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open ? 'true' : 'false',
            title: open ? t('rule.done') : t('rule.edit'),
            onClick: toggleOpen,
            onKeyDown: onHeadKey,
          },
            h('span', { style: S.chevron }, open ? 'v' : '>'),
            h('span', { style: S.ruleName }, rule.name || '—'),
            h('span', { style: S.ruleMeta }, summary || '—'),
            hits > 0 ? h('span', { style: S.badge }, t('rule.hits', { n: hits })) : null,
          ),
          confirming
            ? h('button', {
              type: 'button', style: { ...S.link, color: C.danger, borderColor: C.danger },
              onClick: onRemove,
            }, t('rule.confirmRemove'))
            : h('button', {
              type: 'button', style: S.iconBtn, title: t('rule.remove'), 'aria-label': t('rule.remove'),
              onClick: () => setConfirming(true),
            }, '×'),
        ),

        open
          ? h('div', { style: S.ruleBody },
            h('div', { style: S.field },
              h('span', { style: S.groupLabel }, t('rule.name')),
              h('input', {
                type: 'text', style: S.textInput, value: rule.name, spellCheck: false,
                'aria-label': t('rule.name'),
                onChange: (e) => set({ name: e.target.value }),
                onBlur: commit,
              }),
            ),

            h('div', { style: S.field },
              h('span', { style: S.groupLabel }, t('rule.scope')),
              h('div', { style: S.condParams },
                h(ChipGroup, {
                  value: rule.scope.type,
                  options: [['global', t('scope.global')], ['project', t('scope.project')], ['session', t('scope.session')]],
                  // 切作用域同理：project / session 还没填值时会退回 global，等填完再保存
                  onChange: (type) => set({ scope: type === 'global' ? { type } : { type, value: rule.scope.value || '' } }, false),
                }),
                rule.scope.type !== 'global'
                  ? h('input', {
                    type: 'text', style: { ...S.textInput, flex: '1 1 200px', minWidth: '160px' },
                    value: rule.scope.value || '',
                    placeholder: rule.scope.type === 'project' ? t('scope.valueProject') : t('scope.valueSession'),
                    spellCheck: false,
                    'aria-label': t('rule.scope'),
                    onChange: (e) => set({ scope: { type: rule.scope.type, value: e.target.value } }),
                    onBlur: commit,
                  })
                  : null,
              ),
            ),

            h('div', { style: S.field },
              h('div', { style: S.condParams },
                h('span', { style: S.groupLabel }, t('rule.conditions')),
                rule.conditions.length > 1
                  ? h(ChipGroup, {
                    value: rule.match,
                    options: [['all', t('match.all')], ['any', t('match.any')]],
                    onChange: (match) => set({ match }, true),
                  })
                  : null,
              ),
              h('div', { style: S.condList },
                ...(rule.conditions.length === 0
                  ? [h('div', { key: 'none', style: S.hint }, t('rule.noConditions'))]
                  : rule.conditions.map((cond, i) => h(ConditionEditor, {
                    key: i,
                    cond,
                    index: i,
                    only: rule.conditions.length === 1,
                    onChange: (next, save) => set({ conditions: rule.conditions.map((c, j) => (j === i ? next : c)) }, save),
                    onRemove: () => set({ conditions: rule.conditions.filter((_, j) => j !== i) }, true),
                  }))),
                // 追加条件做成一张占位卡片：虚线框 + 居中加号，接在最后一条条件下方
                h('button', {
                  key: 'add',
                  type: 'button',
                  style: S.addCondCard,
                  title: t('rule.addCondition'),
                  'aria-label': t('rule.addCondition'),
                  onClick: () => set({ conditions: [...rule.conditions, { type: 'context', op: 'gte', value: 80 }] }, true),
                },
                  h('span', { style: S.addCondPlus, 'aria-hidden': 'true' }, '+'),
                  h('span', {}, t('rule.addCondition')),
                ),
              ),
            ),

            h('div', { style: S.field },
              h('div', { style: S.condParams },
                h('span', { style: S.groupLabel }, t('rule.text')),
                h('span', { style: S.toolbarSpacer }),
                h('span', { style: S.hint }, t('rule.textHint')),
              ),
              h('textarea', {
                ref: textRef,
                style: { ...S.textarea, minHeight: '84px' },
                value: rule.action.text,
                placeholder: t('rule.textPlaceholder'),
                'aria-label': t('rule.text'),
                onChange: (e) => setAction({ text: e.target.value }),
                onBlur: commit,
              }),
              // 占位符：点一下就插到光标处，不必手打
              h('div', { style: S.varList },
                ...VARIABLES.map((name) => h('span', { key: name, style: S.varItem },
                  h('button', {
                    type: 'button',
                    style: S.varChip,
                    title: t('rule.varInsert', { name: '{{' + name + '}}' }),
                    onClick: () => insertVar(name),
                  }, '{{' + name + '}}'),
                  h('span', { style: S.varDesc }, t('var.' + name)),
                )),
              ),
            ),

            // 统计样板：本会话次数 / 累计 / 涉及会话数 / 最近命中时间
            h('div', { style: S.field },
              h('span', { style: S.groupLabel }, t('rule.stats')),
              h('div', { style: S.statsRow },
                h('span', { style: S.statItem }, t('rule.statsSession', { n: hits })),
                h('span', { style: S.statItem },
                  t('rule.statsTotal', { n: (stats && stats.total) || 0, s: (stats && stats.sessions) || 0 })),
                h('span', { style: S.statItem },
                  t('rule.statsLast', {
                    t: stats && stats.lastAt ? new Date(stats.lastAt).toLocaleTimeString() : t('rule.statsNever'),
                  })),
              ),
            ),

            h('div', { style: S.field },
              h('span', { style: S.groupLabel }, t('rule.limits')),
              h(Row, {
                title: t('rule.once'),
                desc: t('rule.onceDesc'),
                control: h(Toggle, {
                  on: rule.action.once === true,
                  label: t('rule.once'),
                  onChange: (v) => setAction({ once: v }, true),
                }),
              }),
              h(Row, {
                title: t('rule.cooldown'),
                desc: t('rule.cooldownDesc'),
                control: h('input', {
                  type: 'number', min: 0, step: 1, style: S.numInput,
                  value: rule.action.cooldownTurns || 0, 'aria-label': t('rule.cooldown'),
                  onChange: (e) => setAction({ cooldownTurns: Number(e.target.value) }),
                  onBlur: commit,
                }),
              }),
            ),
          )
          : null,
      )
    }

    // ═══ 5. 试算 ═══════════════════════════════════════════════════════
    /**
     * 统计看板：按命中次数降序的卡片（规则名 + 次数），点开看明细。
     * 数据来自持久化统计（跨会话、跨重启），不是会话内存。
     */
    function StatsBoard ({ stats, onClear }) {
      const [openId, setOpenId] = useState('')
      const open = stats.find((item) => item.id === openId) || null
      const shortSession = (id) => (typeof id === 'string' && id.length > 8 ? '…' + id.slice(-8) : (id || '—'))

      return h(Card, {
        title: t('stats.title'),
        desc: t('stats.desc'),
        action: stats.length > 0
          ? h('button', { type: 'button', style: S.link, onClick: () => onClear() }, t('stats.clear'))
          : null,
        children: [
          stats.length === 0
            ? h('div', { style: S.hint }, t('stats.empty'))
            : h('div', { style: S.statsGrid },
              ...stats.map((item) => h('button', {
                key: item.id,
                type: 'button',
                style: S.statCard(item.id === openId),
                title: t('stats.cardHint'),
                onClick: () => setOpenId(item.id === openId ? '' : item.id),
              },
                h('span', { style: S.statName }, item.name),
                h('span', { style: S.statCount }, String(item.total)),
              )),
            ),
          open
            ? h('div', { style: S.statDetail },
              h('div', { style: S.condParams },
                h('span', { style: S.groupLabel }, t('stats.detail', { name: open.name })),
                h('span', { style: S.hint }, t('stats.detailMeta', {
                  n: open.sessions,
                  at: open.lastAt ? new Date(open.lastAt).toLocaleString() : '—',
                })),
              ),
              ...open.events.map((event, index) => h('div', { key: String(event.at) + '-' + index, style: S.statEvent },
                h('span', { style: S.hint },
                  (event.at ? new Date(event.at).toLocaleString() : '—')
                  + ' · '
                  + shortSession(event.sessionId)
                  + ' · '
                  + t('stats.turn', { n: event.turn })),
              )),
            )
            : null,
        ],
      })
    }

    /** 试算区：默认收起，展开后用一个两列表单，避免最后一个字段孤零零占一行。 */
    function PreviewPanel ({ rules }) {
      const [open, setOpen] = useState(false)
      const [input, setInput] = useState({ percent: 85, turn: 3, userText: '', tool: '' })
      const [result, setResult] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState(null)

      const run = useCallback(async () => {
        setBusy(true)
        setErr(null)
        try {
          const j = await dryRun({ ...input, rules })
          setResult(j)
        } catch (e) {
          setErr((e && e.message) || t('err.host'))
        } finally {
          setBusy(false)
        }
      }, [input, rules])

      const field = (key, label, type, span) => h('div', { style: { ...S.field, gridColumn: span ? '1 / -1' : undefined } },
        h('span', { style: S.label }, label),
        h('input', {
          type: type || 'text',
          style: type === 'number' ? S.numInput : S.textInput,
          value: input[key],
          'aria-label': label,
          onChange: (e) => setInput({ ...input, [key]: type === 'number' ? Number(e.target.value) : e.target.value }),
        }),
      )

      const action = open
        ? h(Inline, { gap: '8px' },
          h('button', { type: 'button', style: S.link, disabled: busy, onClick: run },
            busy ? t('preview.running') : t('preview.run')),
          h('button', { type: 'button', style: S.link, onClick: () => setOpen(false) }, t('preview.collapse')),
        )
        : h('button', { type: 'button', style: S.link, onClick: () => setOpen(true) }, t('preview.expand'))

      return h(Card, {
        title: t('preview.title'),
        desc: t('preview.subtitle'),
        action,
        children: open
          ? [
            h('div', { style: S.previewGrid },
              field('percent', t('preview.percent'), 'number'),
              field('turn', t('preview.turn'), 'number'),
              field('tool', t('preview.tool')),
              field('userText', t('preview.userText'), 'text', true),
            ),
            err ? h(StatusLine, { state: 'error', text: err }) : null,
            result
              ? h('div', { style: S.field },
                h('span', { style: S.label }, t('preview.output')),
                h('span', { style: S.hint },
                  result.matched && result.matched.length > 0
                    ? t('preview.matched', { names: String(result.matched.length) })
                    : t('preview.none')),
                result.text
                  ? h('div', { style: S.bodyText }, result.text)
                  : null,
              )
              : null,
          ]
          : null,
      })
    }

    // ═══ 6. 设置页 ═════════════════════════════════════════════════════
    /** 设置页导航图标：条件汇聚到对话（跟随主题色）。 */
    function _SettingsIcon ({ size }) {
      const px = Number(size) || 18
      return h('svg', {
        width: px, height: px, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M2.5 5h4.5' }),
        h('path', { d: 'M2.5 12h4.5' }),
        h('path', { d: 'M2.5 19h4.5' }),
        h('path', { d: 'M7 5v14', opacity: 0.4 }),
        h('path', { d: 'M9.5 12h6.5' }),
        h('path', { d: 'M13.5 9.2 16.5 12l-3 2.8' }),
        h('rect', { x: 17.2, y: 7.5, width: 4.3, height: 9, rx: 1.4 }),
      )
    }

    function SettingsPage (props) {
      const globalEnabled = !props || props.globalEnabled !== false
      const snap = useStore()
      const [draft, setDraft] = useState(null)
      const [msg, setMsg] = useState(null)
      // 每次保存一个序号：早发起的响应回来时若已有更晚的保存，直接丢弃，
      // 否则前一次的 setDraft(null) 会盖掉后一次正在编辑的内容
      const saveSeq = useRef(0)

      // 服务端值变化时同步本地草稿（用户未编辑时）。加载中 / 读取失败时保持 null，
      // 不能先把初始空数组写进 draft：懒加载 chunk 的 /state 尚未返回时冻结成 []，
      // 服务端 4 条规则回来后会被误判为“用户已编辑”，界面看起来就是没有规则。
      useEffect(() => {
        if (snap.loading || snap.error) return
        if (draft === null) setDraft(snap.settings.rules || [])
      }, [snap.loading, snap.error, snap.settings.rules, draft])

      const rules = draft === null ? (snap.settings.rules || []) : draft
      const trace = Array.isArray(snap.trace) ? snap.trace : []
      // “本会话”由宿主按最近活动给出；命中按会话分组后再取当前会话那一份
      const currentSessionId = snap.currentSessionId || ''
      const sessionCounts = (snap.hitsBySession && snap.hitsBySession[currentSessionId]) || {}
      const sessionHits = (ruleId) => (ruleId && sessionCounts[ruleId]) || 0

      // 没有注入文本的规则不落盘：新建的卡要等用户填完才有意义。
      // 让空草稿进 /set 会被白名单丢弃，随后刷新的界面会把用户正在编辑的卡删掉。
      const isBlank = (rule) => !(rule && rule.action && typeof rule.action.text === 'string' && rule.action.text.trim())

      // 参数还没填完的条件：此刻落盘会被服务端白名单丢掉条件，规则静默降级成“无条件”。
      // 拦住这次保存并说明是哪条规则，等用户填完（失焦）再发。
      const unfinished = (rule) => {
        const pending = rule && Array.isArray(rule.conditions) && rule.conditions.some((cond) => {
          if (!cond || typeof cond !== 'object') return false
          if (cond.type === 'keyword') return !String(cond.pattern || '').trim()
          if (cond.type === 'tool') return !String(cond.name || '').trim()
          return false
        })
        if (pending) return true
        const scope = (rule && rule.scope) || {}
        return Boolean(scope.type && scope.type !== 'global' && !String(scope.value || '').trim())
      }

      /** 自动保存：成功静默（每改一处都保存，弹提示会闪），失败才报错。 */
      const persist = async (nextRules, nextEnabled) => {
        // 首次读取完成前 / 读取失败时拒绝写入：此时只切 enabled 会把初始空规则表整表覆盖到服务端
        if (snap.loading || snap.error) {
          setMsg({ text: snap.loading ? t('status.connecting') : t('status.unavailable'), bad: true })
          return
        }
        // 只改总开关时不传 rules（nextRules=undefined），必须沿用当前规则表，不能拿空数组覆盖
        const list = Array.isArray(nextRules) ? nextRules : rules
        const blocked = list.find((rule) => unfinished(rule))
        if (blocked) {
          setMsg({ text: t('saveIncomplete', { name: blocked.name || '' }), bad: true })
          return
        }
        const seq = ++saveSeq.current
        try {
          await save(list.filter((rule) => !isBlank(rule)), nextEnabled)
          if (seq !== saveSeq.current) return
          setMsg(null)
          refresh()
          // 草稿里没有空白卡时才交还给服务端快照，避免刚新建的卡被刷掉
          if (list.every((rule) => !isBlank(rule))) setDraft(null)
        } catch (e) {
          if (seq !== saveSeq.current) return
          setMsg({ text: (e && e.message) || t('saveFailed'), bad: true })
        }
      }

      const enabled = snap.settings.enabled !== false
      const statusText = snap.loading
        ? t('status.connecting')
        : snap.error ? t('status.unavailable') : !globalEnabled ? t('status.globalOff') : (enabled ? t('status.on') : t('status.off'))

      const statusLine = snap.error
        ? h(StatusLine, { key: 'status', state: 'error', text: statusText + `：${snap.error}` })
        : h('p', { key: 'status', style: S.hint }, `${statusText} · ${t('desc')}`)

      return h(Stack, { gap: '16px', children: [
        statusLine,
        msg ? h(StatusLine, { key: 'msg', state: msg.bad ? 'error' : 'saved', text: msg.text }) : null,

          h(Card, {
            children: [
              // 总开关单独一行：它立即生效，和“保存规则”不是同一件事，不能混在一起
              h(Row, {
                title: t('rule.enabled'),
                desc: t('rule.enabledDesc'),
                control: h(Toggle, {
                  on: enabled,
                  label: t('rule.enabled'),
                  onChange: (v) => persist(undefined, v),
                }),
              }),

              rules.length === 0
                ? h('div', { style: S.hint }, t('list.empty'))
                : rules.map((rule, i) => h(RuleEditor, {
                  key: rule.id || i,
                  rule,
                  hits: sessionHits(rule.id),
                  stats: snap.hitStats && rule.id ? snap.hitStats[rule.id] || null : null,
                  onChange: (next, doSave) => {
                    const nextRules = rules.map((r, j) => (j === i ? next : r))
                    setDraft(nextRules)
                    if (doSave) persist(nextRules)
                  },
                  onRemove: () => {
                    const nextRules = rules.filter((_, j) => j !== i)
                    setDraft(nextRules)
                    persist(nextRules)
                  },
                })),

              // 新增规则：与“加条件”同一款虚线卡片。新建的空白卡不落盘，等填了注入文本再存
              h('button', {
                type: 'button',
                style: S.addCondCard,
                title: t('list.add'),
                'aria-label': t('list.add'),
                onClick: () => setDraft([...rules, blankRule(rules.length)]),
              },
                h('span', { style: S.addCondPlus, 'aria-hidden': 'true' }, '+'),
                h('span', {}, t('list.add')),
              ),
            ],
          }),

          // 统计看板：按命中次数排序，点卡片看明细
          h(StatsBoard, { stats: snap.stats || [], onClear: clearStats }),

          h(PreviewPanel, { rules }),

          // 最近注入：对话里只在快照变化时出现一次，这里补一份完整记录
          h(Card, {
            title: t('trace.title'),
            desc: t('trace.desc'),
            action: trace.length > 0
              ? h('button', { type: 'button', style: S.link, onClick: () => clearTrace() }, t('trace.clear'))
              : null,
            children: trace.length === 0
              ? h('div', { style: S.hint }, t('trace.empty'))
              : h('div', { style: S.condList },
                ...trace.slice(0, 8).map((entry, i) => h('div', { key: String(entry.at) + '-' + i, style: S.traceRow },
                  h('span', { style: S.hint },
                    new Date(entry.at).toLocaleTimeString()
                    + ' · '
                    + ((entry.rules || []).join('、') || '—')
                    + (entry.hits > 1 ? ' ×' + entry.hits : '')),
                  h('div', { style: S.bodyText }, entry.text),
                ))),
          }),
      ] })
    }

    // ═══ 7. 注册 ═══════════════════════════════════════════════════════
    function _contribute (ctx, key, options, Component, what) {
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

    const LOG = '[dsh-comfort:conditional]'
    const _inject = ['slots', 'locale']

    function apply (ctx) {
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'cond-inject-dicts')
        t = ctx.locale.bind(NS)
      } else {
        console.warn(LOG, 'locale 服务不可用：界面文案固定中文')
      }

      ctx.effect(() => {
        refresh()
        const timer = setInterval(() => { if (!document.hidden) refresh() }, 8000)
        const onVisible = () => { if (!document.hidden) refresh() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, 'cond-inject-poll')

    }

    return { SettingsPanel: SettingsPage, mount: apply }
  },
})
