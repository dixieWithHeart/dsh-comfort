/**
 * 中断继续的错误判定与退避策略：错误码表、遮罩判定、标签与延迟计算。
 *
 * 纯函数，不接触续跑状态机；状态机在 `interrupt-continue.js`。
 */

/**
 * 永不续跑的错误码：鉴权、凭据、配置、上下文、请求无效等不可恢复错误。
 * 对应 DSH 0.3.0-rc.4 `@deepseek-ai/dsh-llm` 的 LLM_FAILURE_CODES；
 * 无论白名单/黑名单都不续跑（QUOTA / ACCOUNT_QUOTA 不在其中，可手动加入白名单）。
 */
export const NEVER_CONTINUE_CODES = new Set([
  'ABORTED',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'ACCOUNT_TOKEN_INVALID',
  'AUTH',
  'CLIENT_UPGRADE_REQUIRED',
  'CONTENT_REFUSED',
  'CONTEXT_WINDOW_EXCEEDED',
  'DISCOVERY_FAILED',
  'DISCOVERY_UNSUPPORTED',
  'DUPLICATE_ADAPTER',
  'DUPLICATE_DIRECTORY',
  'DUPLICATE_DISCOVERY',
  'FILES_API',
  'IMAGE_OFFLOAD_REQUIRED',
  'INVALID_ADAPTER',
  'INVALID_CATALOG',
  'INVALID_CONFIG',
  'INVALID_CREDENTIAL',
  'INVALID_DIRECTORY',
  'INVALID_DISCOVERY',
  'INVALID_MODEL_CONTEXT',
  'INVALID_MODEL_INFO',
  'INVALID_MODEL_MAX_TOKENS',
  'INVALID_MODEL_REASONING',
  'INVALID_PREPARED_CALL',
  'INVALID_REPLAY_STATE',
  'INVALID_REQUEST',
  'INVALID_RESPONSE',
  'MISSING_CREDENTIAL',
  'MODEL_SWITCH_COMPACTION_FAILED',
  'MODEL_UNSUPPORTED',
  'NO_ADAPTER',
  'NO_CREDENTIAL_STORE',
  'NO_DISCOVERY',
  'REGISTRATION_DISPOSED',
  'REQUEST_EXTENSION',
  'REQUEST_HEADERS',
  'UNKNOWN_MODEL',
  'UNSTORABLE_PROVIDER_ID',
  'UNSUPPORTED_CONTENT',
  'UNSUPPORTED_OPTION',
  'UNSUPPORTED_REASONING_EFFORT',
])

/** 常见失败码的中文标签：与 DSH 0.3.0-rc.4 界面文案对齐，用于最近记录与日志展示。 */
export const FAILURE_CODE_LABELS = Object.freeze({
  EMPTY_RESPONSE: '空响应',
  INVALID_TOOL_ARGUMENTS: '工具参数无效',
  RATE_LIMIT: '请求限流',
  SERVER: '服务器错误',
  TIMEOUT: '超时',
  TRANSPORT: '网络错误',
  STREAM_CLOSED: '流提前结束',
  MALFORMED_RESPONSE: '响应格式错误',
  QUOTA: '配额已用尽',
  ACCOUNT_QUOTA: '账户余额或配额不足',
  AUTH: 'API 密钥无效',
  ACCOUNT_SIGN_IN_REQUIRED: '请先登录 DeepSeek',
  ACCOUNT_TOKEN_INVALID: '账户凭据无效',
  CONTEXT_WINDOW_EXCEEDED: '上下文超出窗口',
  CONTENT_REFUSED: '内容被拒绝',
  INVALID_REQUEST: '请求无效',
  INVALID_CREDENTIAL: '凭据格式无效',
  MISSING_CREDENTIAL: '缺少凭据',
  NO_ADAPTER: '未注册模型提供方',
  UNKNOWN_MODEL: '未知模型',
  MODEL_UNSUPPORTED: '模型不支持',
  INVALID_CONFIG: '配置无效',
  PI_AI_ERROR: '提供方错误',
  UNKNOWN: '未识别错误',
  ABORTED: '请求已中止',
  'MAX-TOKENS': '输出达到长度上限',
})

/** 指数退避类：限流、配额、超时、服务器、网络与流中断；其余错误走 1-2 秒快速重试。 */
export const SLOW_RETRY_CODES = new Set([
  'RATE_LIMIT',
  'QUOTA',
  'ACCOUNT_QUOTA',
  'TIMEOUT',
  'SERVER',
  'TRANSPORT',
  'STREAM_CLOSED',
])

/** 快速重试：1-2 秒随机（空响应 / 截断 / 自定义错误码）。 */
const FAST_MIN_MS = 1000
const FAST_MAX_MS = 2000
/** 限流 / 配额：2s → 4s → 8s → 16s → 30s 封顶，另加 0-20% 抖动。 */
const SLOW_BASE_MS = 2000
const SLOW_CAP_MS = 30000
const SLOW_JITTER = 0.2

/** 自定义错误码的条数与单项长度上限（与设置页说明一致）。 */
export const MAX_CUSTOM_ERROR_CODES = 50
export const MAX_CODE_LENGTH = 100

/**
 * 自定义错误码规范化：字符串按逗号 / 换行切分（不按空格切，提供商消息常带空格），
 * 去重、转小写、丢弃空项与超长项。
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeErrorCodes (value) {
  const source = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[\n,，]+/) : [])
  return [...new Set(source
    .map((code) => String(code).trim().toLowerCase())
    .filter((code) => code !== '' && code.length <= MAX_CODE_LENGTH))]
    .slice(0, MAX_CUSTOM_ERROR_CODES)
}

/** 递归收集错误对象里的可匹配文本（含 message / name / cause / 各字段）。 */
export function collectErrorStrings (value, out = new Set(), seen = new Set(), depth = 0) {
  if (value == null || depth > 6) return out
  if (typeof value === 'string' || typeof value === 'number') {
    out.add(String(value).toLowerCase())
    return out
  }
  if (typeof value !== 'object' || seen.has(value)) return out
  seen.add(value)
  if (value instanceof Error) {
    if (value.name) out.add(String(value.name).toLowerCase())
    if (value.message) out.add(String(value.message).toLowerCase())
    if (value.cause) collectErrorStrings(value.cause, out, seen, depth + 1)
  }
  for (const key of Object.keys(value)) {
    out.add(String(key).toLowerCase())
    collectErrorStrings(value[key], out, seen, depth + 1)
  }
  return out
}

/**
 * 递归收集错误对象上的 `code` 字段（含 cause 链）：
 * 内置错误码与退避判定都看这里，和自定义码的递归口径一致。
 */
export function collectErrorCodes (value, out = new Set(), seen = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6 || seen.has(value)) return out
  seen.add(value)
  if (typeof value.code === 'string' && value.code !== '') out.add(value.code)
  if (value.cause) collectErrorCodes(value.cause, out, seen, depth + 1)
  return out
}

/**
 * 错误码 / 场景名单匹配：先按 code（含 cause 链）不区分大小写精确匹配，
 * 再对其他条目（如 provider 自定义错误文本）做整棵错误对象的包含匹配。
 * @param {unknown} error
 * @param {unknown} list
 */
export function matchesCodeList (error, list) {
  if (!error) return false
  const configured = normalizeErrorCodes(list)
  if (configured.length === 0) return false
  const errorCodes = new Set([...collectErrorCodes(error)].map((code) => code.toLowerCase()))
  if (configured.some((code) => errorCodes.has(code))) return true
  const haystack = [...collectErrorStrings(error)].join('\n')
  return configured.some((code) => haystack.includes(code))
}

/** 是否命中永不续跑的不可恢复错误（看 code 及其 cause 链）。 */
export function isNeverContinueError (error) {
  if (!error) return false
  for (const code of collectErrorCodes(error)) {
    if (NEVER_CONTINUE_CODES.has(code.toUpperCase())) return true
  }
  return false
}

/**
 * 兼容旧语义的“该错误是否值得续跑”判断：白名单匹配且不属于永不续跑。
 * @param {unknown} error
 * @param {unknown} list
 */
export function isRetryableError (error, list) {
  if (!error || isNeverContinueError(error)) return false
  return matchesCodeList(error, list)
}

/** 是否按慢速指数退避：命中慢速错误码，或命中的自定义条目带 rate/quota/timeout 等关键词。 */
function isSlowRetry (error, mode, settings) {
  if (!error) return false
  for (const code of collectErrorCodes(error)) {
    if (SLOW_RETRY_CODES.has(code.toUpperCase())) return true
  }
  if (mode !== 'whitelist') return false
  const configured = normalizeErrorCodes(settings.continueWhitelist)
  if (configured.length === 0) return false
  const haystack = [...collectErrorStrings(error)].join('\n')
  return configured.some((code) => /rate|quota|timeout|server|transport|stream/.test(code) && haystack.includes(code))
}

/**
 * 按当前设置的名单模式判断错误是否续跑，以及是否走慢速退避。
 * @returns {{ retryable: boolean, slow: boolean, mode: 'whitelist' | 'blacklist' | null }}
 */
export function evaluateError (error, settings = {}) {
  if (!error || isNeverContinueError(error)) {
    return { retryable: false, slow: false, mode: null }
  }
  const mode = settings.continueFilterMode === 'blacklist' ? 'blacklist' : 'whitelist'
  const retryable = mode === 'blacklist'
    ? !matchesCodeList(error, settings.continueBlacklist)
    : matchesCodeList(error, settings.continueWhitelist)
  if (!retryable) return { retryable: false, slow: false, mode }
  return { retryable: true, slow: isSlowRetry(error, mode, settings), mode }
}

/**
 * 本次续跑的等待时间。
 * @param {object} params
 * @param {number} params.retryCount - 第几次连续失败（1-based）
 * @param {boolean} params.slow - 是否限流 / 配额类
 * @param {() => number} [params.random]
 */
export function retryDelayMs ({ retryCount, slow, random = Math.random }) {
  if (!slow) return FAST_MIN_MS + random() * (FAST_MAX_MS - FAST_MIN_MS)
  const attempt = Math.max(1, Math.floor(Number(retryCount) || 1))
  const base = Math.min(SLOW_CAP_MS, SLOW_BASE_MS * 2 ** (attempt - 1))
  const delay = base + base * SLOW_JITTER * random()
  return Math.round(Math.min(SLOW_CAP_MS, delay))
}

/** 失败码的中文标签；未知码返回空串。 */
export function failureCodeLabel (code) {
  const key = String(code ?? '').trim().toUpperCase()
  return Object.prototype.hasOwnProperty.call(FAILURE_CODE_LABELS, key) ? FAILURE_CODE_LABELS[key] : ''
}

/** 中文标签 + 原始码，例如 `超时（TIMEOUT）`；未知码只显示原始码。 */
export function formatFailureCode (code) {
  const label = failureCodeLabel(code)
  const raw = String(code ?? 'error')
  return label ? `${label}（${raw}）` : raw
}
