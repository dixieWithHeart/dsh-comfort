/**
 * 中断继续：回合因限流、配额耗尽、空响应等可重试错误结束时，
 * 等一会儿自动补一条 continue，直到回合成功或连续失败达到上限。
 *
 * 逻辑移植自 dsh-auto-continue 0.4.7（MIT，https://github.com/spix18/dsh-auto-continue），
 * 合并进 dsh-comfort 后：设置读本插件设置，注入消息的 source.kind 改为本插件。
 *
 * 两处宿主契约（2026-12-13 踩坑 50 之后）：
 *   · 注入的 user 消息必须带非空 id 与 role: 'user'，否则整份会话重新加载时判损坏；
 *   · source.kind 必须是 producer-owned 的值（plugin:<name>），否则 v4 写入准入直接拒绝。
 */

import { randomUUID } from 'node:crypto'

/** 注入消息的来源标识；手动消息据此与自动 continue 区分。 */
export const CONTINUE_SOURCE_KIND = 'plugin:dsh-comfort'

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

/** 回合结束原因里除 error 之外可直接续跑的一类（输出被截断）。 */
const RETRYABLE_TURN_REASONS = new Set(['max-tokens'])

export const DEFAULT_MAX_RETRIES = 20
export const MIN_MAX_RETRIES = 1
export const MAX_MAX_RETRIES = 100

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

/** 最近一次记录里展示的错误标签。 */
function errorLabel (error, kind) {
  const codes = [...collectErrorCodes(error)]
  if (codes.length > 0) return String(codes[0])
  if (error && typeof error.name === 'string' && error.name !== '') return error.name
  return kind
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

/** 构造一条带身份的 continue 消息（id / role 缺一不可）。 */
function createContinueMessage (text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: CONTINUE_SOURCE_KIND },
  }
}

/**
 * @param {object} deps
 * @param {() => ({ get: (id: string) => any } | undefined)} deps.getAgents
 * @param {() => object} deps.getSettings
 * @param {{ info?: Function, warn?: Function }} [deps.log]
 * @param {string} [deps.continueMessage]
 * @param {typeof setTimeout} [deps.schedule] - 测试注入
 * @param {typeof clearTimeout} [deps.cancel] - 测试注入
 * @param {() => number} [deps.random] - 测试注入
 */
export function createInterruptContinue ({
  getAgents,
  getSettings,
  log = {},
  continueMessage = 'continue',
  schedule = setTimeout,
  cancel = clearTimeout,
  random = Math.random,
}) {
  /** @type {Map<string, { retryCount: number, pendingTimer: any }>} */
  const sessions = new Map()
  let closed = false
  /** 最近一次续跑的结果（调度 → 回调落定后更新），设置页展示。 */
  let last = null

  const info = (message) => { try { if (typeof log.info === 'function') log.info(message) } catch { /* 日志失败不影响主流程 */ } }
  const warn = (message) => { try { if (typeof log.warn === 'function') log.warn(message) } catch { /* 同上 */ } }

  function settingsNow () {
    try {
      const value = getSettings()
      return value && typeof value === 'object' ? value : {}
    } catch {
      return {}
    }
  }

  /** 总开关与功能开关是“与”关系。 */
  function isEnabled () {
    const s = settingsNow()
    return s.enabled !== false && s.continueEnabled !== false
  }

  function maxRetries () {
    const n = Number(settingsNow().continueMaxRetries)
    if (!Number.isInteger(n) || n < MIN_MAX_RETRIES || n > MAX_MAX_RETRIES) return DEFAULT_MAX_RETRIES
    return n
  }

  function stateFor (sessionId) {
    let s = sessions.get(sessionId)
    if (!s) {
      s = { retryCount: 0, pendingTimer: null }
      sessions.set(sessionId, s)
    }
    return s
  }

  function cancelPending (s) {
    if (s && s.pendingTimer !== null) {
      cancel(s.pendingTimer)
      s.pendingTimer = null
    }
  }

  function resetSession (sessionId, cancelTimer = false) {
    const s = sessions.get(sessionId)
    if (!s) return
    s.retryCount = 0
    if (cancelTimer) cancelPending(s)
  }

  function recordLast (attempt, max, code, result) {
    const normalized = String(code || 'error')
    last = {
      at: Date.now(),
      attempt,
      maxRetries: max,
      code: normalized,
      codeLabel: failureCodeLabel(normalized),
      result,
    }
  }

  /** 手动消息：所有会话计数归零，并取消当前会话待发的 continue。 */
  function handleUserMessage (sessionId, event) {
    const src = event?.data?.source || {}
    if (src.kind === CONTINUE_SOURCE_KIND) return
    for (const s of sessions.values()) s.retryCount = 0
    cancelPending(sessions.get(sessionId))
  }

  function handleTurnEnd (sessionId, event) {
    const reason = event?.data?.reason
    // 正常完成、用户中止与其他非错误原因：重置该会话计数并取消待发
    if (!reason || reason.kind === 'aborted' || (reason.kind !== 'error' && !RETRYABLE_TURN_REASONS.has(reason.kind))) {
      resetSession(sessionId, true)
      return
    }

    const settings = settingsNow()
    // 输出截断开关关闭时按正常完成处理
    if (reason.kind === 'max-tokens' && settings.continueMaxTokens === false) {
      resetSession(sessionId, true)
      return
    }

    const retryableTurnReason = RETRYABLE_TURN_REASONS.has(reason.kind)
    let slowRetry = false
    if (!retryableTurnReason) {
      const outcome = evaluateError(reason.error, settings)
      if (!outcome.retryable) {
        // 非续跑错误：取消同一会话上可能残留的待发定时器（计数保持）
        const existing = sessions.get(sessionId)
        if (existing) cancelPending(existing)
        return
      }
      slowRetry = outcome.slow
    }

    if (!isEnabled()) {
      info('中断继续已关闭，跳过本次续跑')
      return
    }

    const s = stateFor(sessionId)
    const max = maxRetries()
    if (s.retryCount >= max) {
      warn(`连续失败已达上限 ${max}，停止自动继续`)
      return
    }

    s.retryCount += 1
    const current = s.retryCount
    const delay = retryDelayMs({ retryCount: current, slow: slowRetry, random })
    const code = errorLabel(reason.error, reason.kind)
    info(`会话 ${sessionId} 第 ${current}/${max} 次失败（${formatFailureCode(code)}），${Math.round(delay)}ms 后发送 continue`)

    // 同一会话已有待发时先取消旧定时器，避免一次失败发两条
    cancelPending(s)
    s.pendingTimer = schedule(() => {
      s.pendingTimer = null
      if (closed) return
      // 延迟窗口内用户可能关掉功能：发送前复查，取消并回退本次计数
      if (!isEnabled()) {
        s.retryCount = Math.max(0, s.retryCount - 1)
        info('中断继续已关闭，取消本次续跑')
        recordLast(current, max, code, 'skipped')
        return
      }
      try {
        const agents = typeof getAgents === 'function' ? getAgents() : undefined
        const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
        if (!agent || typeof agent.followup !== 'function') {
          s.retryCount = Math.max(0, s.retryCount - 1)
          warn(`未找到会话 ${sessionId} 的 agent，跳过续跑`)
          recordLast(current, max, code, 'skipped')
          return
        }
        const text = String(settingsNow().continueMessage || continueMessage || 'continue')
        agent.followup(createContinueMessage(text))
        info(`已向会话 ${sessionId} 发送 continue`)
        recordLast(current, max, code, 'sent')
      } catch (error) {
        s.retryCount = Math.max(0, s.retryCount - 1)
        warn(`发送 continue 失败：${error && error.message ? error.message : error}`)
        recordLast(current, max, code, 'failed')
      }
    }, delay)
    if (s.pendingTimer && typeof s.pendingTimer.unref === 'function') s.pendingTimer.unref()
  }

  function onSessionEvent (session, event) {
    try {
      // 已卸载：即使还有在途事件也不再调度新定时器
      if (closed) return
      const sessionId = session?.id
      if (typeof sessionId !== 'string' || sessionId === '') return
      if (!event || typeof event.type !== 'string') return
      if (event.type === 'user/message') {
        handleUserMessage(sessionId, event)
        return
      }
      if (event.type === 'turn/end') handleTurnEnd(sessionId, event)
    } catch (error) {
      warn(`session/event 处理失败：${error && error.message ? error.message : error}`)
    }
  }

  function wire (ctx) {
    if (!ctx || typeof ctx.on !== 'function') return
    ctx.on('session/event', onSessionEvent)
    ctx.on('session/disposed', (session) => {
      const s = sessions.get(session?.id)
      if (!s) return
      cancelPending(s)
      sessions.delete(session.id)
    })
  }

  /** 设置页展示用：当前最高的连续失败计数、是否有待发的 continue、最近一次续跑结果。 */
  function state () {
    let retryCount = 0
    let pending = false
    for (const s of sessions.values()) {
      if (s.retryCount > retryCount) retryCount = s.retryCount
      if (s.pendingTimer !== null) pending = true
    }
    return { enabled: isEnabled(), retryCount, maxRetries: maxRetries(), pending, last }
  }

  function close () {
    closed = true
    for (const s of sessions.values()) cancelPending(s)
    sessions.clear()
  }

  return { wire, state, close, onSessionEvent }
}
