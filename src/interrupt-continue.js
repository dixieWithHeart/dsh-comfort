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

import {
  collectErrorCodes,
  evaluateError,
  failureCodeLabel,
  formatFailureCode,
  retryDelayMs,
} from './interrupt-policy.js'

/** 注入消息的来源标识；手动消息据此与自动 continue 区分。 */
export const CONTINUE_SOURCE_KIND = 'plugin:dsh-comfort'

/** 回合结束原因里除 error 之外可直接续跑的一类（输出被截断）。 */
const RETRYABLE_TURN_REASONS = new Set(['max-tokens'])

export const DEFAULT_MAX_RETRIES = 20
export const MIN_MAX_RETRIES = 1
export const MAX_MAX_RETRIES = 100

/** 最近一次记录里展示的错误标签。 */
function errorLabel (error, kind) {
  const codes = [...collectErrorCodes(error)]
  if (codes.length > 0) return String(codes[0])
  if (error && typeof error.name === 'string' && error.name !== '') return error.name
  return kind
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
