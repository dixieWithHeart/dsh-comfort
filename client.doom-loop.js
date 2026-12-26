// dsh-comfort“推理死循环防护”设置面板 chunk（原 dsh-doom-loop-guard 浏览器半）
//
// 由主设置页在“推理死循环防护”详情页首次激活时 require.async 加载，挂在主 Page 的详情面板内：
//   检测与处置 —— 防护等级、命中处理、生效门槛
//   提醒方式 —— 提示音 / 音色试听、系统通知
//   防护记录 —— 最近 50 次命中、筛选与清空
// 所有写入走宿主路由 /api/dsh-comfort/doom-loop/*，改完立即生效（不需要重启）。
//
// 契约：
//   · window.__ModuleLoader__.load({ id, factory }) —— id 必须是 'dsh-comfort'
//   · chunk 导出 { SettingsPanel, mount }；mount 只做 locale / 轮询，不再注册独立设置页
//   · 不 require 任何 @deepseek-ai/dsh-client-* 包；React 从 browser module table 取
//   · 样式只用 --dsw-alias-* 主题 token，且都带 fallback
//
// 分区：常量 / store / 样式 / 小组件 / 页面 / 挂载。修改时按锚点定位。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.doom-loop.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    // ═══ 1. 常量 ═══════════════════════════════════════════════════════
    const API = '/api/dsh-comfort/doom-loop'
    const POLL_MS = 5000
    const LOG = '[dsh-comfort:doom-loop]'

    // 界面文案：走宿主 locale 服务（ctx.locale），随界面语言切换即时更新。
    // locale/*.json 只放插件清单的 meta，不承载界面文案——界面字典必须内联在 client 里。
    const NS = 'doomLoopGuard'
    const DICTS = {
      zh: {
        nav: '推理死循环防护',
        title: '推理死循环防护',
        desc: '检测推理中的重复循环，命中时提醒、截断或响铃。',
        'group.detect': '检测与处置',
        'group.remind': '提醒方式',
        'status.connecting': '连接中…',
        'status.unavailable': '不可用',
        'status.running': '运行中',
        'status.paused': '已暂停',
        'status.globalOff': '总开关已关闭',
        level: '防护等级',
        'level.relaxed': '宽松',
        'level.standard': '普通',
        'level.sensitive': '敏感',
        'level.hint': '宽松少打扰，敏感更早介入',
        'level.saved': '防护等级：{value}',
        action: '命中处理',
        'action.observe': '只记录',
        'action.nudge': '提醒',
        'action.cut': '截断',
        'action.hint': '提醒会注入提示词禁用循环字符,截断会中止当前输出',
        'action.warn': '（截断模式，如果有自动续跑等插件，可能会导致无限循环）',
        'action.saved': '命中处理：{value}',
        threshold: '生效门槛',
        'threshold.always': '全程生效',
        'threshold.after': '{percent}% 后生效',
        sound: '提示音',
        'sound.hint': '命中时播放',
        'sound.on': '已开启',
        'sound.off': '已关闭',
        'sound.played': '已播放',
        'sound.failed': '播放失败',
        'sound.testFailed': '试听失败',
        soundset: '音色',
        'soundset.pulse': '双脉冲',
        'soundset.triple': '三连',
        'soundset.rise': '急升',
        'soundset.sting': '刺音',
        'soundset.ticks': '滴答',
        'soundset.alarm': '交替',
        'soundset.saved': '音色：{value}',
        notify: '系统通知',
        'notify.hint': '命中时弹一条桌面通知',
        'notify.on': '通知已开启',
        'notify.off': '通知已关闭',
        'events.title': '防护记录',
        'events.hint': '共 {count} 条；重启后仍保留',
        'events.total': '记录条数',
        'events.nudges': '提醒次数',
        'events.clear': '清空记录',
        'events.cleared': '记录已清空',
        'events.clearFailed': '清空失败',
        'events.filter.all': '全部',
        'events.filter.nudge': '提醒',
        'events.filter.cut': '截断',
        'events.filter.observe': '仅记录',
        'events.empty': '还没有命中记录。',
        'events.unknownSession': '未知会话',
        'events.percent': '命中时上下文 {percent}%',
        'events.chars': '已输出 {chars} 字符',
        'events.excerpt': '命中片段',
        'kind.symbol': '符号填充',
        'kind.ngram': '单元重复',
        'kind.phrase': '短句循环',
        'inject.ok': '成功',
        'inject.noAgent': '未找到 agent',
        'inject.error': '失败',
        'inject.none': '未触发',
        saved: '已保存',
        saveFailed: '保存失败',
        'err.host': '无法连接宿主路由',
        sep: '：'
      },
      en: {
        nav: 'Doom Loop Guard',
        title: 'Doom Loop Guard',
        desc: 'Detects repetitive loops in reasoning and nudges, cuts, or chimes on a hit.',
        'group.detect': 'Detection and action',
        'group.remind': 'Reminders',
        'status.connecting': 'Connecting…',
        'status.unavailable': 'Unavailable',
        'status.running': 'Running',
        'status.paused': 'Paused',
        'status.globalOff': 'Master switch is off',
        level: 'Protection level',
        'level.relaxed': 'Relaxed',
        'level.standard': 'Standard',
        'level.sensitive': 'Sensitive',
        'level.hint': 'Relaxed interrupts less; sensitive steps in earlier',
        'level.saved': 'Protection level: {value}',
        action: 'On a hit',
        'action.observe': 'Record only',
        'action.nudge': 'Nudge',
        'action.cut': 'Cut',
        'action.hint': 'A nudge injects a prompt that bans loop characters; cut aborts the current output',
        'action.warn': '(In cut mode, an auto-continue plugin may keep the loop going indefinitely)',
        'action.saved': 'On a hit: {value}',
        threshold: 'Activation threshold',
        'threshold.always': 'Always active',
        'threshold.after': 'Active above {percent}%',
        sound: 'Chime',
        'sound.hint': 'Plays on a hit',
        'sound.on': 'On',
        'sound.off': 'Off',
        'sound.played': 'Played',
        'sound.failed': 'Playback failed',
        'sound.testFailed': 'Preview failed',
        soundset: 'Sound',
        'soundset.pulse': 'Pulse',
        'soundset.triple': 'Triple',
        'soundset.rise': 'Rise',
        'soundset.sting': 'Sting',
        'soundset.ticks': 'Ticks',
        'soundset.alarm': 'Alarm',
        'soundset.saved': 'Sound: {value}',
        notify: 'Desktop notification',
        'notify.hint': 'Shows a desktop notification on a hit',
        'notify.on': 'Notifications on',
        'notify.off': 'Notifications off',
        'events.title': 'Protection log',
        'events.hint': '{count} entries; kept across restarts',
        'events.total': 'Entries',
        'events.nudges': 'Nudges',
        'events.clear': 'Clear log',
        'events.cleared': 'Log cleared',
        'events.clearFailed': 'Clear failed',
        'events.filter.all': 'All',
        'events.filter.nudge': 'Nudge',
        'events.filter.cut': 'Cut',
        'events.filter.observe': 'Record only',
        'events.empty': 'No hits yet.',
        'events.unknownSession': 'Unknown session',
        'events.percent': 'Context at hit: {percent}%',
        'events.chars': '{chars} chars emitted',
        'events.excerpt': 'Excerpt',
        'kind.symbol': 'Symbol padding',
        'kind.ngram': 'Unit repetition',
        'kind.phrase': 'Phrase repeat',
        'inject.ok': 'ok',
        'inject.noAgent': 'no agent',
        'inject.error': 'failed',
        'inject.none': 'not fired',
        saved: 'Saved',
        saveFailed: 'Save failed',
        'err.host': 'Cannot reach the host route',
        sep: ': '
      }
    }

    /** 内置音色（与宿主 src/constants.js 的 SOUNDSETS 保持一致）。 */
    const SOUNDSETS = ['pulse', 'triple', 'rise', 'sting', 'ticks', 'alarm']

    /** 占位符替换，语义与宿主 locale 的 translate 一致（`{name}` → params.name）。 */
    function fill (template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m))
    }

    // apply 前只有兜底值（内置中文）；宿主 locale 可用时替换为 bind(NS)。
    let t = (key, params) => fill(DICTS.zh[key] === undefined ? key : DICTS.zh[key], params)

    const DEFAULTS = {
      enabled: true,
      remindOncePerAttempt: true,
      maxDashRun: 800,
      maxParenRun: 200,
      weakDashRun: 300,
      weakParenRun: 60,
      weakPunctRun: 20,
      shortSentenceRepeat: 15,
      maxRepeatGap: 8,
      shortRepeatRatio: 0.05,
      ngramMinRepeats: 8,
      ngramMinSpan: 160,
      windowChars: 4000,
      warnAbovePercent: 50,
      pressureBoostMax: 0.6,
      intervention: 'nudge',
      autoResume: true,
      maxConsecutiveCuts: 3,
      banList: true,
      soundEnabled: true,
      notifyEnabled: true,
      soundset: 'rise',
      soundCooldownMs: 5000,
      soundPath: ''
    }

    // ═══ 2. store：轮询与写入 ══════════════════════════════════════════
    let state = {
      loading: true,
      error: null,
      version: '',
      settings: { ...DEFAULTS },
      events: []
    }
    const listeners = new Set()
    const emit = () => { for (const fn of listeners) fn(state) }

    async function refreshState () {
      try {
        const r = await fetch(API + '/state', { headers: { accept: 'application/json' } })
        if (!r.ok) throw new Error('HTTP ' + r.status)
        const j = await r.json()
        state = {
          ...state,
          loading: false,
          error: null,
          version: j.version || '',
          settings: { ...DEFAULTS, ...(j.settings || {}) },
          events: Array.isArray(j.events) ? j.events : (j.lastEvent ? [j.lastEvent] : [])
        }
      } catch (e) {
        state = { ...state, loading: false, error: (e && e.message) || t('err.host') }
      }
      emit()
    }

    async function save (patch) {
      const r = await fetch(API + '/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch)
      })
      let j = null
      try { j = await r.json() } catch { /* 非 JSON 按失败处理 */ }
      if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP ' + r.status))
      state = { ...state, settings: { ...DEFAULTS, ...(j.settings || {}) }, error: null }
      emit()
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

    // ═══ 3. 样式（只用主题 token，全部带 fallback）══════════════════════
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
      list: { display: 'grid', gap: '8px', maxHeight: '280px', overflowY: 'auto', paddingRight: '4px' },
      item: {
        display: 'grid',
        gap: '4px',
        minWidth: 0,
        border: '1px solid ' + C.border,
        borderRadius: C.radiusSm,
        padding: '10px 12px'
      },
      itemHead: { display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' },
      itemTitle: { fontSize: '13px', fontWeight: 500, fontFamily: C.mono, wordBreak: 'break-all', minWidth: 0 },
      itemMeta: { fontSize: '12px', color: C.dim, wordBreak: 'break-all' },
      itemDetail: { fontSize: '12px', color: C.dim, lineHeight: 1.5 },
      injectText: {
        margin: 0, padding: '8px 10px', fontSize: '12px', lineHeight: 1.65,
        whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: C.text,
        background: C.surface, border: '1px solid ' + C.border, borderRadius: C.radiusSm
      },
      eventList: {
        border: '1px solid ' + C.border,
        borderRadius: C.radiusSm,
        maxHeight: '320px',
        overflowY: 'auto',
        overflowX: 'hidden'
      },
      eventRow: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        width: '100%',
        minWidth: 0,
        background: 'transparent',
        border: 0,
        borderTop: '1px solid ' + C.border,
        padding: '7px 10px',
        cursor: 'pointer',
        color: C.text,
        textAlign: 'left'
      },
      eventFirst: { borderTop: 0 },
      eventTime: { fontSize: '12px', color: C.dim, fontFamily: C.mono, flex: 'none', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
      eventSession: {
        fontSize: '12px',
        fontFamily: C.mono,
        flex: '0 1 240px',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      },
      eventMeta: { fontSize: '12px', color: C.dim, fontFamily: C.mono, flex: 'none', fontVariantNumeric: 'tabular-nums' },
      eventSummary: {
        fontSize: '12px',
        color: C.dim,
        flex: '1 1 120px',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      },
      eventChevron: { fontSize: '11px', color: C.dim, flex: 'none' },
      eventDetail: { display: 'grid', gap: '6px', padding: '2px 10px 10px' },
      stats: { display: 'flex', gap: '18px', flexWrap: 'wrap' },
    }

    // ═══ 4. 小组件 ═════════════════════════════════════════════════════
    /** 记录时间：本地时区的 YYYY-MM-DD HH:mm:ss（跨天也能分清是哪一次）。 */
    function formatEventDate (at) {
      const d = new Date(at)
      if (Number.isNaN(d.getTime())) return '—'
      const p2 = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
    }

    /** 实时命中列表：会话、类型、处置、命中详情与注入原文。 */
    function EventList ({ events }) {
      const [openKey, setOpenKey] = useState(null)
      if (!Array.isArray(events) || events.length === 0) return h('div', { style: S.empty }, t('events.empty'))
      const modeLabel = {
        observe: t('action.observe'),
        nudge: t('action.nudge'),
        'nudge-cap': t('action.nudge'),
        cut: t('action.cut')
      }
      const kindLabel = (kind) => kind === 'symbol'
        ? t('kind.symbol')
        : kind === 'ngram' ? t('kind.ngram') : t('kind.phrase')
      const shortId = (id) => {
        const value = String(id)
        return value.startsWith('session-') ? value.slice(8, 16) : value.slice(0, 8)
      }
      return h('div', { style: S.eventList },
        events.slice(0, 50).map((e, i) => {
          const key = String(e.at || '') + i
          const sessionName = e.title || (e.sessionId ? shortId(e.sessionId) : t('events.unknownSession'))
          const label = e.project ? `${e.project} / ${sessionName}` : sessionName
          const hover = e.cwd ? `${e.cwd}${e.sessionId ? ' · ' + e.sessionId : ''}` : sessionName
          const open = openKey === key
          return h('div', { key },
            h('button', {
              type: 'button',
              style: i === 0 ? { ...S.eventRow, ...S.eventFirst } : S.eventRow,
              'aria-expanded': open ? 'true' : 'false',
              onClick: () => setOpenKey(open ? null : key)
            },
              h('span', { style: S.eventTime }, formatEventDate(e.at)),
              h('span', { style: S.eventSession, title: hover }, label),
              h('span', { style: S.badge }, kindLabel(e.kind)),
              h('span', { style: S.badge }, modeLabel[e.mode] || e.mode || '—'),
              e.percent !== null && e.percent !== undefined
                ? h('span', { style: S.eventMeta }, `${e.percent}%`)
                : null,
              h('span', { style: S.eventSummary }, e.detail || e.excerpt || ''),
              h('span', { style: S.eventChevron }, open ? 'v' : '>')
            ),
            open ? h('div', { style: S.eventDetail },
              e.detail ? h('div', { style: S.itemDetail }, e.detail) : null,
              e.excerpt ? h('div', { style: S.itemMeta }, t('events.excerpt') + t('sep') + e.excerpt) : null,
              e.text ? h('pre', { style: S.injectText }, e.text) : null
            ) : null
          )
        })
      )
    }

    // ═══ 5. 页面 ═══════════════════════════════════════════════════════
    function SettingsCard (props) {
      const globalEnabled = !props || props.globalEnabled !== false
      const snap = useStore()
      const s = snap.settings
      const [msg, setMsg] = useState(null)
      const [eventFilter, setEventFilter] = useState('all')

      const apply = useCallback(async (patch, text) => {
        setMsg(null)
        try {
          await save(patch)
          setMsg({ text: text || t('saved'), bad: false })
        } catch (e) {
          setMsg({ text: (e && e.message) || t('saveFailed'), bad: true })
        }
      }, [])

      const testSound = useCallback(async (soundset) => {
        try {
          const r = await fetch(API + '/sound', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(soundset ? { soundset } : {})
          })
          const j = await r.json()
          setMsg({ text: j.played ? t('sound.played') : t('sound.failed'), bad: !j.played })
        } catch {
          setMsg({ text: t('sound.testFailed'), bad: true })
        }
      }, [])

      const clearEvents = useCallback(async () => {
        try {
          const r = await fetch(API + '/events/clear', { method: 'POST' })
          const j = await r.json()
          state = { ...state, events: Array.isArray(j.events) ? j.events : [] }
          emit()
          setMsg({ text: j.ok ? t('events.cleared') : t('events.clearFailed'), bad: !j.ok })
        } catch {
          setMsg({ text: t('events.clearFailed'), bad: true })
        }
      }, [])

      const filteredEvents = snap.events.filter((e) => {
        if (eventFilter === 'all') return true
        if (eventFilter === 'nudge') return e.mode === 'nudge' || e.mode === 'nudge-cap'
        return e.mode === eventFilter
      })

      const presetLabel = {
        relaxed: t('level.relaxed'),
        standard: t('level.standard'),
        sensitive: t('level.sensitive')
      }
      const interventionLabel = {
        observe: t('action.observe'),
        nudge: t('action.nudge'),
        cut: t('action.cut')
      }

      const statusText = snap.loading
        ? t('status.connecting')
        : snap.error
          ? t('status.unavailable')
          : !globalEnabled
            ? t('status.globalOff')
            : (s.enabled ? t('status.running') : t('status.paused'))

      return h(Stack, { gap: '16px', children: [
        h('p', { key: 'status', style: S.hint, role: snap.error ? 'alert' : undefined }, statusText),
        msg ? h(StatusLine, { state: msg.bad ? 'error' : 'saved', text: msg.text }) : null,

          h(Card, {
            title: t('group.detect'),
            children: [
              h('div', { style: S.field },
                h('span', { style: S.rowTitle }, t('level')),
                h(ChipGroup, {
                  value: s.preset || 'standard',
                  options: [
                    ['relaxed', presetLabel.relaxed],
                    ['standard', presetLabel.standard],
                    ['sensitive', presetLabel.sensitive]
                  ],
                  onChange: (v, label) => apply({ preset: v }, t('level.saved', { value: label }))
                }),
                h('span', { style: S.hint }, t('level.hint'))
              ),

              h('div', { style: S.field },
                h('span', { style: S.rowTitle }, t('action')),
                h(ChipGroup, {
                  value: s.intervention || 'nudge',
                  options: [
                    ['observe', interventionLabel.observe],
                    ['nudge', interventionLabel.nudge],
                    ['cut', interventionLabel.cut]
                  ],
                  onChange: (v, label) => apply({ intervention: v }, t('action.saved', { value: label }))
                }),
                h('span', { style: S.hint }, t('action.hint')),
                h('span', { style: S.hint }, t('action.warn'))
              ),

              h(Slider, {
                label: t('threshold'),
                value: s.warnAbovePercent || 0,
                valueText: (s.warnAbovePercent || 0) + '%',
                min: 0,
                max: 100,
                step: 5,
                onChange: (v) => apply({ warnAbovePercent: v }, v === 0 ? t('threshold.always') : t('threshold.after', { percent: v }))
              }),
            ],
          }),

          h(Card, {
            title: t('group.remind'),
            children: [
              h(Row, {
                title: t('sound'),
                desc: t('sound.hint'),
                control: h(Toggle, {
                  on: s.soundEnabled !== false,
                  label: t('sound'),
                  onChange: (v) => apply({ soundEnabled: v }, v ? t('sound.on') : t('sound.off'))
                })
              }),

              h('div', { style: S.field },
                h('span', { style: S.rowTitle }, t('soundset')),
                h(ChipGroup, {
                  value: s.soundset || 'rise',
                  options: SOUNDSETS.map((id) => [id, t('soundset.' + id)]),
                  onChange: (value, label) => {
                    apply({ soundset: value }, t('soundset.saved', { value: label }))
                    testSound(value)
                  }
                })
              ),

              h(Row, {
                title: t('notify'),
                desc: t('notify.hint'),
                control: h(Toggle, {
                  on: s.notifyEnabled !== false,
                  label: t('notify'),
                  onChange: (v) => apply({ notifyEnabled: v }, v ? t('notify.on') : t('notify.off'))
                })
              }),
            ],
          }),

          h(Card, {
            title: t('events.title'),
            children: [
              h('div', { style: S.hint }, t('events.hint', { count: snap.events.length })),
              h(Inline, { gap: '18px' },
                h(Stat, { label: t('events.total'), value: String(snap.events.length) }),
                h(Stat, {
                  label: t('events.nudges'),
                  value: String(snap.events.filter((e) => e.mode === 'nudge' || e.mode === 'nudge-cap').length)
                })
              ),
              h(Inline, { gap: '8px' },
                h(ChipGroup, {
                  value: eventFilter,
                  options: [
                    ['all', t('events.filter.all')],
                    ['nudge', t('events.filter.nudge')],
                    ['cut', t('events.filter.cut')],
                    ['observe', t('events.filter.observe')]
                  ],
                  onChange: (value) => setEventFilter(value)
                }),
                h('button', {
                  type: 'button',
                  style: S.link,
                  disabled: snap.events.length === 0,
                  onClick: clearEvents
                }, t('events.clear'))
              ),
              h(EventList, { events: filteredEvents }),
            ],
          }),
        ],
      })
    }

    // ═══ 6. 挂载（由 dsh-comfort 主客户端在 apply 中调用）═══════════════════
    function mount (ctx) {
      // 界面文案接入宿主 locale：注册字典后 t 指向 bind(NS)，切换语言即时生效。
      // 精简组合或测试替身可能没有 locale 服务——判存在后退回内置中文，不让整块 UI 崩掉。
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'dsh-comfort-doom-loop-dicts')
        t = ctx.locale.bind(NS)
      } else {
        console.warn(LOG, 'locale 服务不可用：界面文案固定中文')
      }

      ctx.effect(() => {
        refreshState()
        const timer = setInterval(() => { if (!document.hidden) refreshState() }, POLL_MS)
        const onVisible = () => { if (!document.hidden) refreshState() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, 'dsh-comfort-doom-loop-poll')
    }

    return { SettingsPanel: SettingsCard, mount }
  }
})
