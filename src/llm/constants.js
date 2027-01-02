/**
 * LLM 体验优化（原 `dsh-comfort-by-llm`）的常量、默认值与功能注册表。
 *
 * 2026-12-24 并入 `dsh-comfort` 后，设置统一落在 `~/.dsh/dsh-comfort.json`；
 * 这里的 `DEFAULTS` 只含 LLM 段键值，由 `../constants.js` 与基础功能默认值合并。
 * 原总开关 `enabled` 改名 `llmEnabled`，避免与 `dsh-comfort` 的总开关 `enabled` 冲突。
 */

/** 合并前的旧 LLM 设置文件（位于 $DSH_HOME 下），仅用于首次迁移时读取。 */
export const LEGACY_LLM_SETTINGS_FILENAME = 'dsh-comfort-by-llm.json'

/** 0.8.0 前推荐与优化共用的模型设置键 → 优化功能的独立键。推荐 0.10.0 起固定跟随当前会话，不再有模型键。 */
export const LEGACY_MODEL_KEY_MAP = {
  assistModelSource: ['optimizeModelSource'],
  assistProvider: ['optimizeProvider'],
  assistModel: ['optimizeModel'],
  assistReasoningEffort: ['optimizeReasoningEffort'],
}

/** 需要独立模型设置的功能键（推荐与上下文自压缩固定跟随当前会话，没有插件模型键）。 */
export const MODEL_SETTING_KEYS = {
  optimize: { source: 'optimizeModelSource', provider: 'optimizeProvider', model: 'optimizeModel', effort: 'optimizeReasoningEffort' },
}

/** POST 请求体上限：需容纳满批 apply（32 段 × 12000 字摘要 + 500 字 impact）与 3 条长提示词。 */
export const MAX_BODY_BYTES = 524288

/** 可编辑提示词的单条长度上限（字符）。 */
export const MAX_PROMPT_CHARS = 8000

/** 推荐继续提示词的默认条数，以及单条建议字数的默认值与允许范围（同时约束提示词与解析结果）。 */
export const SUGGEST_COUNT = 3
export const SUGGEST_MAX_CHARS_MIN = 8
export const SUGGEST_MAX_CHARS_MAX = 64
export const SUGGEST_MAX_CHARS_DEFAULT = 32

/** 把任意输入归一为合法的建议字数上限；非整数回退默认值。 */
export function clampSuggestMaxChars (value) {
  if (!Number.isInteger(value)) return SUGGEST_MAX_CHARS_DEFAULT
  return Math.min(SUGGEST_MAX_CHARS_MAX, Math.max(SUGGEST_MAX_CHARS_MIN, value))
}

/** 推荐显示方式（用户拍板 2027-01-02）：inline = 输入框内占位预测（默认），cards = 输入框上方卡片。 */
export const SUGGEST_MODE_DEFAULT = 'inline'
export const SUGGEST_MODE_CHOICES = ['inline', 'cards']

/** inline 模式把字数上限在设置值基础上放宽 1.5 倍，封顶 96。 */
export const SUGGEST_INLINE_SCALE = 1.5
export const SUGGEST_INLINE_MAX_CHARS_CAP = 96

/** 某模式下的建议条数：inline 只生成一条，cards 维持 SUGGEST_COUNT 条。 */
export function suggestCountForMode (mode) {
  return mode === 'cards' ? SUGGEST_COUNT : 1
}

/** 某模式下的单条建议字数上限：cards 用设置值（8–64），inline 放宽 1.5 倍（默认 32→48，封顶 96）。 */
export function suggestMaxCharsForMode (mode, value) {
  const base = clampSuggestMaxChars(value)
  if (mode === 'cards') return base
  return Math.min(SUGGEST_INLINE_MAX_CHARS_CAP, Math.max(SUGGEST_MAX_CHARS_MIN, Math.round(base * SUGGEST_INLINE_SCALE)))
}

/** 解析与提示词共用的有效字数上限夹取：8..96（覆盖 inline 放宽后的值）。 */
export function clampSuggestLimit (value) {
  if (!Number.isInteger(value)) return SUGGEST_MAX_CHARS_DEFAULT
  return Math.min(SUGGEST_INLINE_MAX_CHARS_CAP, Math.max(SUGGEST_MAX_CHARS_MIN, value))
}

/** 上下文自压缩替换消息的 source.kind（不能是 user）。保留旧值以兼容已写入的会话日志。 */
export const SURGERY_SOURCE_KIND = 'dsh-comfort-by-llm-surgery'

/** 替换摘要的固定头，便于人和界面辨认。 */
export const SURGERY_SUMMARY_HEADER = '【上下文压缩摘要】'

/**
 * apply 成功返回附带的回查提示（用户拍板 2026-12-30）：压缩完成后让 Agent 重新意识到
 * 可以用 context_compact_search / context_compact_original 找回被压缩的原文。
 */
export const SURGERY_RECALL_HINT = '原文未丢失：需要旧细节时先用 context_compact_search 按字面关键词检索被压缩原文；再用 context_compact_original 按摘要头“原范围”的起止 seq（或上面 segments 的 startSeq/endSeq）分页回读原文（含推理块与工具结果）。只读，可随时调用。'

/** 摘要文本长度上限。 */
export const MAX_SURGERY_SUMMARY_CHARS = 12000

/** 每段删减影响确认（impact）的长度上限。 */
export const MAX_SURGERY_IMPACT_CHARS = 500

/** 一次批量压缩最多接受的分段数。 */
export const MAX_SURGERY_SEGMENTS = 32

/** 压缩原文检索的参数范围。 */
export const MAX_SURGERY_SEARCH_QUERY_CHARS = 300
export const DEFAULT_SURGERY_SEARCH_LIMIT = 10
export const MAX_SURGERY_SEARCH_LIMIT = 50
export const SURGERY_SEARCH_SNIPPET_RADIUS = 80

/** 读取进度跟踪最多保留的条目数（按读取方 + 目标会话 + 分段）。 */
export const MAX_TRACKED_SURGERY_READS = 200

/** 读取目标分段正文的分页参数范围（字符）。 */
export const MIN_SURGERY_READ_CHARS = 200
export const DEFAULT_SURGERY_READ_CHARS = 6000
export const MAX_SURGERY_READ_CHARS = 16000

/** 跨会话手术入参长度上限。 */
export const MAX_SESSION_ID_CHARS = 200
export const MAX_SURGERY_CALL_ID_CHARS = 200

/** 幂等缓存最多保留的条目数（按 callId / 已替换范围分键）。 */
export const MAX_RECENT_SURGERY_CALLS = 200

/** 工具名（模型可见）。 */
export const SURGERY_TOOLS = {
  sessions: 'context_compact_sessions',
  list: 'context_compact_list',
  read: 'context_compact_read',
  apply: 'context_compact_apply',
  search: 'context_compact_search',
  original: 'context_compact_original',
}

/** 启动默认值。Host 行（cordis.patch.yml）的 config 会覆盖它。 */
export const DEFAULTS = {
  /** 合并后的 LLM 段总开关（原 `enabled`）；与 dsh-comfort 总开关 `enabled` 是“与”关系。 */
  llmEnabled: true,
  suggestEnabled: true,
  suggestAuto: true,
  /** inline = 输入框内占位预测（默认，Tab / → 填入）；cards = 输入框上方卡片。 */
  suggestMode: SUGGEST_MODE_DEFAULT,
  suggestMaxChars: SUGGEST_MAX_CHARS_DEFAULT,
  optimizeEnabled: true,
  optimizeModelSource: 'session',
  optimizeProvider: '',
  optimizeModel: '',
  optimizeReasoningEffort: '',
  surgeryEnabled: true,
  /** user-only=仅用户点名；proactive=允许 Agent 主动。 */
  surgeryTrigger: 'user-only',
  /** 自定义提示词：空串 = 使用内置默认（设置页一键恢复默认即写空串）。 */
  suggestPrompt: '',
  optimizePrompt: '',
  surgeryPrompt: '',
}

/** 数值型配置的合法范围。 */
export const NUMBER_LIMITS = {
  suggestMaxChars: { min: SUGGEST_MAX_CHARS_MIN, max: SUGGEST_MAX_CHARS_MAX },
}

/** 字符串型配置的长度上限。 */
export const STRING_LIMITS = {
  optimizeModelSource: 32,
  optimizeProvider: 120,
  optimizeModel: 200,
  optimizeReasoningEffort: 80,
  surgeryTrigger: 32,
  suggestMode: 16,
  suggestPrompt: MAX_PROMPT_CHARS,
  optimizePrompt: MAX_PROMPT_CHARS,
  surgeryPrompt: MAX_PROMPT_CHARS,
}

/** 字符串枚举键。 */
export const STRING_CHOICES = {
  optimizeModelSource: ['session', 'configured'],
  surgeryTrigger: ['user-only', 'proactive'],
  suggestMode: SUGGEST_MODE_CHOICES,
}

/** 功能注册表。 */
export const FEATURES = [
  { id: 'suggest', settingsKey: 'suggestEnabled' },
  { id: 'optimize', settingsKey: 'optimizeEnabled' },
  { id: 'surgery', settingsKey: 'surgeryEnabled' },
]

/**
 * 每个功能此刻是否生效：页面总开关是根开关；推荐 / 优化另受 LLM 段总开关控制；
 * 上下文自压缩独立，仅受页面总开关与 surgeryEnabled 控制。
 */
export function featureState (settings) {
  const out = {}
  const pageOn = Boolean(settings) && settings.enabled !== false
  const llmOn = pageOn && settings.llmEnabled !== false
  for (const feature of FEATURES) {
    const masterOn = feature.id === 'surgery' ? pageOn : llmOn
    out[feature.id] = Boolean(masterOn && settings[feature.settingsKey])
  }
  return out
}
