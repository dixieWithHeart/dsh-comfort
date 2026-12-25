/**
 * 跨会话上下文手术服务。
 *
 * 工具与 HTTP 路由共用这一层，负责：
 *   · 把可选 sessionId 解析为当前会话或当前 DSH 进程里的另一个活会话；
 *   · 跨会话写入前拒绝忙碌目标（运行中的 Agent 或未闭合 turn）；
 *   · 列出活会话、可选读取候选分段正文（fullyRead 仅作覆盖提示）、回读压缩原文与检索；
 *   · 按会话隔离的幂等缓存（callId 与已替换范围都不会跨会话相撞）；
 *   · apply 不要求先读取全文（0.9.0 起移除 range-not-read 门槛）。
 *
 * 纯手术算法与回查逻辑在 surgery.js / surgery-recall.js；这里不重复范围校验或保护规则。
 */

import {
  MAX_SESSION_ID_CHARS,
  MAX_SURGERY_CALL_ID_CHARS,
  MAX_RECENT_SURGERY_CALLS,
  MAX_TRACKED_SURGERY_READS,
} from './constants.js'
import { isRecord } from './surface.js'
import {
  listSurgeryCandidates,
  applySurgery,
  readSurgeryRange,
  sessionOpenTurn,
  surgeryScopeOf,
} from './surgery.js'
import {
  readOriginalRange,
  searchCompressedContent,
} from './surgery-recall.js'

function fail (reason, error, extra = {}) {
  return { ok: false, reason, error, ...extra }
}

export function createSurgeryService ({ getSettings, getSessions, getAgents, getSessionQuery, log } = {}) {
  const warn = (message, error) => {
    try {
      if (log && typeof log.warn === 'function') {
        log.warn(`${message}: ${error && error.message ? error.message : error}`)
      }
    } catch { /* 日志失败不影响主流程 */ }
  }

  const safeCall = (fn, label) => {
    try { return typeof fn === 'function' ? fn() : undefined } catch (error) {
      warn(label, error)
      return undefined
    }
  }

  const settings = () => {
    const value = safeCall(getSettings, 'surgery settings read failed')
    return isRecord(value) ? value : {}
  }

  const sessionsService = () => {
    const value = safeCall(getSessions, 'surgery sessions service read failed')
    return isRecord(value) && typeof value.get === 'function' ? value : null
  }

  const agentOf = (sessionId) => {
    const agents = safeCall(getAgents, 'surgery agents service read failed')
    if (!isRecord(agents) || typeof agents.get !== 'function') return undefined
    try { return agents.get(sessionId) } catch (error) {
      warn('surgery agent lookup failed', error)
      return undefined
    }
  }

  const isAgentRunning = (sessionId) => {
    const agent = agentOf(sessionId)
    if (agent === undefined || agent === null) return false
    if (isRecord(agent) && typeof agent.status === 'string' && agent.status === 'idle') return false
    return true
  }

  const sessionBusy = (session) => {
    const id = isRecord(session) && typeof session.id === 'string' ? session.id : ''
    if (id !== '' && isAgentRunning(id)) return true
    try { return sessionOpenTurn(session) !== null } catch { return false }
  }

  const recent = new Map()
  const originalSet = recent.set.bind(recent)
  recent.set = (key, value) => {
    if (recent.size >= MAX_RECENT_SURGERY_CALLS && !recent.has(key)) {
      const first = recent.keys().next().value
      if (first !== undefined) recent.delete(first)
    }
    return originalSet(key, value)
  }

  // 读取覆盖进度（fullyRead）仅作可选预览提示，不参与 apply 校验；仍按读取方 + 目标会话 + 分段范围记录。
  const reads = new Map()
  const readKey = (scope, startSeq, endSeq) => `${scope}:${startSeq}:${endSeq}`
  const rememberRead = (key, value) => {
    if (!reads.has(key) && reads.size >= MAX_TRACKED_SURGERY_READS) {
      const first = reads.keys().next().value
      if (first !== undefined) reads.delete(first)
    }
    reads.set(key, value)
  }
  const readerScopeOf = (callerSession) => {
    const id = isRecord(callerSession) && typeof callerSession.id === 'string' && callerSession.id !== ''
      ? callerSession.id
      : ''
    return id === '' ? 'external' : `session:${id}`
  }
  const trackScopeOf = (callerSession, targetSession) => (
    `${readerScopeOf(callerSession)}->${surgeryScopeOf(targetSession)}`
  )
  const mergeSpan = (spans, from, to) => {
    const next = []
    let start = from
    let end = to
    for (const [a, b] of spans) {
      if (b < start) {
        next.push([a, b])
      } else if (end < a) {
        next.push([start, end])
        start = a
        end = b
      } else {
        start = Math.min(start, a)
        end = Math.max(end, b)
      }
    }
    next.push([start, end])
    return next
  }
  const readTracker = {
    record ({ scope, startSeq, endSeq, offset, length, totalChars }) {
      if (!Number.isSafeInteger(startSeq) || !Number.isSafeInteger(endSeq)) return
      const key = readKey(scope, startSeq, endSeq)
      const existing = reads.get(key)
      let entry = existing && existing.totalChars === totalChars ? existing : null
      if (!entry) {
        entry = {
          totalChars: Number.isSafeInteger(totalChars) && totalChars >= 0 ? totalChars : 0,
          spans: [],
        }
      }
      const from = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
      const to = Math.min(entry.totalChars, from + (Number.isSafeInteger(length) && length > 0 ? length : 0))
      if (to > from) entry.spans = mergeSpan(entry.spans, from, to)
      rememberRead(key, entry)
    },
    isComplete (scope, startSeq, endSeq) {
      const entry = reads.get(readKey(scope, startSeq, endSeq))
      if (!entry) return false
      if (entry.totalChars === 0) return true
      return entry.spans.length === 1
        && entry.spans[0][0] === 0
        && entry.spans[0][1] >= entry.totalChars
    },
    forget (scope, startSeq, endSeq) {
      reads.delete(readKey(scope, startSeq, endSeq))
    },
    clear () { reads.clear() },
  }

  function resolveTarget (rawSessionId, callerSession) {
    const caller = isRecord(callerSession) && typeof callerSession.id === 'string' && callerSession.id !== ''
      ? callerSession
      : null
    if (rawSessionId === undefined || rawSessionId === null) {
      if (caller === null) return fail('missing-session', '缺少 sessionId：跨会话操作必须指定目标活会话')
      return { ok: true, session: caller, sessionId: caller.id, external: false }
    }
    if (typeof rawSessionId !== 'string') {
      return fail('bad-session-id', 'sessionId 必须是非空字符串')
    }
    const sessionId = rawSessionId.trim()
    if (sessionId === '' || sessionId.length > MAX_SESSION_ID_CHARS) {
      return fail('bad-session-id', `sessionId 必须为 1..${MAX_SESSION_ID_CHARS} 个字符的非空字符串`)
    }
    const service = sessionsService()
    if (service === null) {
      return fail('session-service-unavailable', '宿主 sessions 服务不可用，无法定位目标会话')
    }
    let session
    try {
      session = service.get(sessionId)
    } catch (error) {
      warn('surgery session lookup failed', error)
      return fail('session-lookup-failed', '读取目标会话时失败，详见 DSH 日志')
    }
    let live = false
    try {
      live = isRecord(session) && Array.isArray(session.surface?.nodes)
    } catch { live = false }
    if (!live) {
      return fail('session-not-live', `目标会话不在当前 DSH 进程的活会话中：${sessionId}（请先在界面打开该会话）`)
    }
    return {
      ok: true,
      session,
      sessionId,
      external: caller === null || caller.id !== sessionId,
    }
  }

  async function readTitles (ids) {
    const out = new Map()
    const query = safeCall(getSessionQuery, 'surgery sessionQuery service read failed')
    if (!isRecord(query) || typeof query.readTitleSnapshots !== 'function' || ids.length === 0) return out
    let results
    try {
      results = await query.readTitleSnapshots(ids)
    } catch (error) {
      warn('surgery title lookup failed', error)
      return out
    }
    for (const item of Array.isArray(results) ? results : []) {
      if (!isRecord(item)) continue
      const id = typeof item.sessionId === 'string' ? item.sessionId : (typeof item.id === 'string' ? item.id : '')
      if (id === '') continue
      let title = ''
      if (typeof item.title === 'string') title = item.title
      else if (isRecord(item.value)) {
        if (typeof item.value.title === 'string') title = item.value.title
        else if (isRecord(item.value.title) && typeof item.value.title.title === 'string') title = item.value.title.title
      } else if (isRecord(item.title) && typeof item.title.title === 'string') {
        title = item.title.title
      }
      title = title.trim()
      if (title !== '') out.set(id, title)
    }
    return out
  }

  /** 列出当前 DSH 进程的活会话，供跨会话操作定位目标。 */
  async function sessions ({ callerSession } = {}) {
    const service = safeCall(getSessions, 'surgery sessions service read failed')
    if (!isRecord(service) || typeof service.list !== 'function') {
      return fail('session-service-unavailable', '宿主 sessions 服务不可用，无法列出活会话')
    }
    let list
    try {
      list = service.list()
    } catch (error) {
      warn('surgery sessions list failed', error)
      return fail('session-list-failed', '列出活会话失败，详见 DSH 日志')
    }
    const live = (Array.isArray(list) ? list : [])
      .filter((session) => isRecord(session) && typeof session.id === 'string' && session.id !== '')
    const titles = await readTitles(live.map((session) => session.id))
    const callerId = isRecord(callerSession) && typeof callerSession.id === 'string' ? callerSession.id : ''
    const rows = live.map((session) => {
      const header = isRecord(session.header) ? session.header : {}
      const cwd = typeof header.cwd === 'string'
        ? header.cwd
        : (typeof session.cwd === 'string' ? session.cwd : null)
      let openTurn = null
      try { openTurn = sessionOpenTurn(session) } catch { openTurn = null }
      const busy = isAgentRunning(session.id) || openTurn !== null
      return {
        sessionId: session.id,
        title: titles.get(session.id) ?? null,
        cwd,
        current: callerId !== '' && session.id === callerId,
        busy,
        openTurn,
        surfaceNodes: Array.isArray(session.surface?.nodes) ? session.surface.nodes.length : 0,
      }
    })
    return { ok: true, count: rows.length, sessions: rows }
  }

  /** 列出目标会话的可压缩分段；省略 sessionId 表示当前会话。 */
  async function list ({ sessionId, callerSession } = {}) {
    const target = resolveTarget(sessionId, callerSession)
    if (!target.ok) return target
    const result = listSurgeryCandidates({ session: target.session, settings: settings() })
    return {
      ...result,
      sessionId: target.sessionId,
      external: target.external,
      busy: sessionBusy(target.session),
    }
  }

  /** 读取目标会话一个候选分段的正文（分页，可选预览）；fullyRead 仅反映读取覆盖进度，apply 不要求先读。 */
  async function read ({ sessionId, callerSession, startSeq, endSeq, offset, maxChars } = {}) {
    const target = resolveTarget(sessionId, callerSession)
    if (!target.ok) return target
    const result = readSurgeryRange({
      session: target.session,
      startSeq,
      endSeq,
      settings: settings(),
      offset,
      maxChars,
    })
    let fullyRead
    if (result.ok) {
      const scope = trackScopeOf(callerSession, target.session)
      readTracker.record({
        scope,
        startSeq: result.startSeq,
        endSeq: result.endSeq,
        offset: result.offset,
        length: result.text.length,
        totalChars: result.totalChars,
      })
      fullyRead = readTracker.isComplete(scope, result.startSeq, result.endSeq)
    }
    return {
      ...result,
      sessionId: target.sessionId,
      external: target.external,
      busy: sessionBusy(target.session),
      ...(result.ok ? { fullyRead } : {}),
    }
  }

  /** 回读目标会话已压缩替换的原文（分页）；startSeq / endSeq 来自压缩摘要或检索命中的 record。 */
  async function original ({ sessionId, callerSession, startSeq, endSeq, offset, maxChars } = {}) {
    const target = resolveTarget(sessionId, callerSession)
    if (!target.ok) return target
    const result = readOriginalRange({
      session: target.session,
      startSeq,
      endSeq,
      settings: settings(),
      offset,
      maxChars,
    })
    return {
      ...result,
      sessionId: target.sessionId,
      external: target.external,
      busy: sessionBusy(target.session),
    }
  }

  /** 在目标会话已被压缩的原文中检索字面子串（不区分大小写）。 */
  async function search ({ sessionId, callerSession, query, limit } = {}) {
    const target = resolveTarget(sessionId, callerSession)
    if (!target.ok) return target
    const result = searchCompressedContent({
      session: target.session,
      query,
      limit,
      settings: settings(),
    })
    return {
      ...result,
      sessionId: target.sessionId,
      external: target.external,
      busy: sessionBusy(target.session),
    }
  }

  /** 对目标会话执行批量替换；跨会话写入要求目标空闲。 */
  async function apply ({
    sessionId,
    callerSession,
    segments,
    startSeq,
    endSeq,
    summary,
    confirm,
    impact,
    callId,
  } = {}) {
    const target = resolveTarget(sessionId, callerSession)
    if (!target.ok) return target
    let normalizedCallId = ''
    if (callId !== undefined && callId !== null) {
      if (typeof callId !== 'string' || callId.length > MAX_SURGERY_CALL_ID_CHARS) {
        return fail('bad-call-id', `callId 必须是不超过 ${MAX_SURGERY_CALL_ID_CHARS} 字符的字符串`, {
          sessionId: target.sessionId,
        })
      }
      normalizedCallId = callId.trim()
    }
    if (target.external && sessionBusy(target.session)) {
      return fail('target-busy', '目标会话正在运行或存在未结束回合，不能执行跨会话写入；请等它空闲后再试', {
        sessionId: target.sessionId,
      })
    }
    const result = applySurgery({
      session: target.session,
      callId: normalizedCallId,
      segments,
      startSeq,
      endSeq,
      summary,
      confirm,
      impact,
      settings: settings(),
      recent,
    })
    return { ...result, sessionId: target.sessionId, external: target.external }
  }

  function close () {
    recent.clear()
    readTracker.clear()
  }

  return { sessions, list, read, original, search, apply, close }
}
