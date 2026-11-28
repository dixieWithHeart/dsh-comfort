/**
 * 执行一次原地撤回（含可选的回合文件恢复）。
 *
 * 顺序固定，来自宿主与参考实现的共同约束：
 *   1. 正在生成的回合必须先停（surface 不能在流式输出中裁剪）；
 *   2. 丢弃「下一步」的排队消息（它们属于将被回滚的未来）；
 *   3. 等空闲后重新计算计划（等待期间 surface 可能已经变化）；
 *   4. 只追加上一条带 replace 的 marker。
 *
 * 所有失败都带 `status`，路由层据此回 4xx/5xx，不改写日志。
 */

import { randomUUID } from 'node:crypto'

import {
  hiddenFromSeq,
  listCandidates,
  markerPayload,
  planInPlace,
  withdrawnTurns,
} from './surface.js'
import { promptAttachmentsOf } from './prompt-attachments.js'

/** 等待被取消的回合进入空闲的上限。 */
export const IDLE_TIMEOUT_MS = 20_000

/**
 * 文件附件回读的默认上限（16 MiB）。
 * 路由会按用户设置传入 `rewindMaxFileMB`，这里只兜底「调用方没传」的情况。
 */
export const DEFAULT_MAX_RESTORE_BYTES = 16 * 1024 * 1024

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const QUESTION_TOOLS = new Set(['ask_user_question', 'request_user_input'])

function toolNameOf (event) {
  const name = event?.data?.name ?? event?.data?.tool
  return typeof name === 'string' ? name : ''
}

function argsOf (event) {
  const raw = event?.data?.arguments ?? event?.data?.input
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return isRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return isRecord(raw) ? raw : null
}

/** 从提问调用的参数里取出第一个问题的文本与选项（拿不到就返回 null）。 */
function questionOf (event) {
  const args = argsOf(event)
  if (args === null) return null
  const list = Array.isArray(args.questions) ? args.questions : []
  const first = isRecord(list[0]) ? list[0] : null
  if (first === null) return null
  const text = typeof first.question === 'string'
    ? first.question
    : typeof first.prompt === 'string' ? first.prompt : ''
  const options = Array.isArray(first.options)
    ? first.options
      .map((option) => {
        if (!isRecord(option)) return null
        const label = typeof option.label === 'string' ? option.label : (typeof option.text === 'string' ? option.text : '')
        return label === '' ? null : { label }
      })
      .filter(Boolean)
    : []
  return { question: text, options }
}

/**
 * 目标消息所在回合的起始 seq；撤回覆盖从该回合到日志末尾。
 * 用回合起点而不是 surface 起点，才不会漏掉回合后半段的 `tool/call`。
 */
export function turnStartOf (events, seq) {
  let start = null
  for (const event of Array.isArray(events) ? events : []) {
    if (typeof event?.seq !== 'number' || event.seq > seq) break
    if (event.type === 'turn/start') start = event.seq
  }
  return start ?? seq
}

/**
 * 被撤回区间里最后一个提问调用。
 * 撤回后模型看不到它，所以要把问题原文带回给客户端，由客户端让 Agent 重问。
 */
export function lastQuestionCall (events, fromSeq, toSeq) {
  let found = null
  for (const event of Array.isArray(events) ? events : []) {
    if (typeof event?.seq !== 'number' || event.seq < fromSeq || event.seq > toSeq) continue
    if (event.type !== 'tool/call') continue
    if (!QUESTION_TOOLS.has(toolNameOf(event))) continue
    found = event
  }
  return found
}

/**
 * @param {object} deps
 * @param {() => object | undefined} deps.getAgents - 返回 agents 服务（可能缺席）
 * @param {() => object | undefined} deps.getSessions - 返回 sessions 服务（可能缺席）
 * @param {() => object | undefined} deps.getSessionQuery - 返回 sessionQuery 服务（可能缺席）
 * @param {() => object | undefined} deps.getAttachments - 返回 attachments 服务（可能缺席）
 * @param {object} deps.log - 插件 logger
 */
export function createRewind ({ getAgents, getSessions, getSessionQuery, getAttachments, log }) {
  /** 读 agents 服务；服务缺席时返回 undefined，不抛错。 */
  function agents () {
    try {
      const value = typeof getAgents === 'function' ? getAgents() : undefined
      return isRecord(value) ? value : undefined
    } catch {
      return undefined
    }
  }

  /** 附件服务：只用于撤回后读回文件字节；图片由客户端的 remote 通道读取。 */
  function attachments () {
    try {
      const value = typeof getAttachments === 'function' ? getAttachments() : undefined
      return isRecord(value) ? value : undefined
    } catch {
      return undefined
    }
  }

  /** 当前会话的 live agent；不存在时为 undefined。 */
  function liveAgentOf (sessionId) {
    const service = agents()
    if (service === undefined || typeof service.get !== 'function') return undefined
    try {
      const agent = service.get(sessionId)
      return isRecord(agent) ? agent : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 取一个可写的会话对象。
   *
   * 优先 `sessions.get(sessionId)`：会话在界面打开期间一直可用，**不随回合结束释放**；
   * `agents.get` 只在回合运行期间有对象，空闲时拿不到。agent 只用于取消正在生成的回合。
   * @returns {{ session: object | undefined, agent: object | undefined }}
   */
  function sessionOf (sessionId) {
    const agent = liveAgentOf(sessionId)
    let sessions
    try {
      sessions = typeof getSessions === 'function' ? getSessions() : undefined
    } catch {
      sessions = undefined
    }
    if (isRecord(sessions) && typeof sessions.get === 'function') {
      try {
        const session = sessions.get(sessionId)
        if (isRecord(session) && typeof session.append === 'function') return { session, agent }
      } catch {
        /* 退到 agent.session */
      }
    }
    if (isRecord(agent?.session) && typeof agent.session.append === 'function') {
      return { session: agent.session, agent }
    }
    return { session: undefined, agent }
  }

  function surfaceOf (session) {
    try {
      return Array.isArray(session?.surface?.nodes) ? session.surface.nodes : []
    } catch {
      return []
    }
  }

  /** 优先读 sessionQuery 的重放校验日志；未持久化的 live 会话退回会话快照。 */
  async function eventsOf (sessionId) {
    const { session } = sessionOf(sessionId)
    let query
    try {
      query = typeof getSessionQuery === 'function' ? getSessionQuery() : undefined
    } catch {
      query = undefined
    }
    if (isRecord(query) && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(sessionId)
        const events = Array.isArray(snapshot) ? snapshot : snapshot?.events
        if (Array.isArray(events)) return events
      } catch (error) {
        log.warn(`rewind: readSession failed: ${error && error.message ? error.message : error}`)
      }
    }
    // 兼容测试替身与「新建但尚未落盘」的会话：宿主已弃用该读取器，仅作兜底
    if (session && typeof session.snapshotEvents === 'function') {
      try {
        const events = session.snapshotEvents()
        if (Array.isArray(events)) return events
      } catch (error) {
        log.warn(`rewind: snapshotEvents failed: ${error && error.message ? error.message : error}`)
      }
    }
    return []
  }

  async function waitForIdle (agent, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (agent?.status === 'idle') return true
      if (Date.now() >= deadline) return false
      if (typeof agent?.whenIdle === 'function') {
        try {
          const settled = await Promise.race([
            Promise.resolve(agent.whenIdle()).then(() => true, () => true),
            new Promise((resolve) => setTimeout(() => resolve(false), Math.max(50, deadline - Date.now()))),
          ])
          if (settled === true && agent?.status === 'idle') return true
          continue
        } catch {
          /* 退到轮询 */
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

  /** 丢弃下一步（steering）排队消息；下一回合的排队消息属于用户，保留。 */
  function dropPendingSteering (agent) {
    try {
      const inbox = agent?.inbox
      if (!isRecord(inbox) || !Array.isArray(inbox.nextStep) || inbox.nextStep.length === 0) return
      for (const message of [...inbox.nextStep]) {
        try {
          inbox.remove?.(message)
        } catch {
          /* 尽力而为 */
        }
      }
    } catch {
      /* 尽力而为 */
    }
  }

  async function describe (sessionId, seq) {
    const { session } = sessionOf(sessionId)
    const events = await eventsOf(sessionId)
    const plan = planInPlace(events, surfaceOf(session), seq)
    return { plan, events }
  }

  return {
    /** 可撤回消息列表（最新在前）；会话未打开时返回空数组。 */
    async candidates (sessionId) {
      const { session } = sessionOf(sessionId)
      if (session === undefined) return { ok: true, live: false, candidates: [] }
      const events = await eventsOf(sessionId)
      return { ok: true, live: true, candidates: listCandidates(events, surfaceOf(session)) }
    },

    /** 已撤回的回合与起始 seq，供客户端刷新后重新隐藏。 */
    async cuts (sessionId) {
      const events = await eventsOf(sessionId)
      return {
        ok: true,
        hiddenFromSeq: hiddenFromSeq(events),
        hiddenTurns: withdrawnTurns(events),
      }
    },

    /**
     * 执行一次撤回。
     * @param {{ sessionId: string, seq: number, restoreTurn?: (turn: number) => Promise<object | undefined>, cancel?: boolean }} input
     */
    async execute ({ sessionId, seq, restoreTurn, cancel = true, timeoutMs = IDLE_TIMEOUT_MS }) {
      const { session, agent } = sessionOf(sessionId)
      if (session === undefined) {
        const error = new Error('this session is not open, so it cannot be rewound')
        error.status = 409
        error.code = 'not-live'
        throw error
      }
      if (typeof session.append !== 'function') {
        const error = new Error('the session log is not writable in this DSH version')
        error.status = 503
        error.code = 'not-writable'
        throw error
      }

      // 只有回合正在生成时才需要取消；空闲会话没有 agent，直接追加
      if (cancel && agent !== undefined && agent.status !== 'idle') {
        try {
          agent.cancel?.({ kind: 'user' }, { keepInbox: true })
        } catch {
          /* 取消是建议性的；以最终空闲为准 */
        }
        const stopped = await waitForIdle(agent, timeoutMs)
        if (!stopped) {
          const error = new Error('the running turn did not stop in time')
          error.status = 409
          error.code = 'turn-not-stopped'
          throw error
        }
      }
      dropPendingSteering(agent)

      // 重新计算：等待期间 surface 可能变化
      let described
      try {
        described = await describe(sessionId, seq)
      } catch (error) {
        const wrapped = new Error(error && error.message ? error.message : String(error))
        wrapped.status = 409
        wrapped.code = typeof error?.code === 'string' ? error.code : 'plan-failed'
        throw wrapped
      }
      const plan = described.plan
      const events = described.events
      const questionEvent = lastQuestionCall(events, turnStartOf(events, seq), Infinity)
      const questionDetail = questionEvent === null ? null : questionOf(questionEvent)

      let event
      try {
        event = session.append('user/message', markerPayload((seed) => `${seed}-${randomUUID()}`), {
          surfaceOp: { op: 'replace', startSeq: plan.surfaceStart, endSeq: plan.surfaceEnd },
          sourceEventSeqs: [...plan.shadowedSeqs],
        })
      } catch (error) {
        const wrapped = new Error(`the rewind marker was rejected: ${error && error.message ? error.message : error}`)
        wrapped.status = 409
        wrapped.code = 'marker-rejected'
        throw wrapped
      }

      let restore
      if (typeof restoreTurn === 'function' && Number.isInteger(plan.turn)) {
        try {
          restore = await restoreTurn(plan.turn)
        } catch (error) {
          // 上下文部分已经成功；文件部分单独报告失败，不回滚撤回
          restore = { failed: true, message: error && error.message ? error.message : String(error) }
        }
      }

      const after = await eventsOf(sessionId)
      const result = {
        ok: true,
        markerSeq: typeof event?.seq === 'number' ? event.seq : -1,
        targetSeq: plan.targetSeq,
        prompt: plan.prompt,
        turn: plan.turn,
        hiddenFromSeq: hiddenFromSeq(after) ?? plan.surfaceStart,
        hiddenTurns: [...withdrawnTurns(after)],
      }
      // 被撤回消息里的附件引用：客户端按引用读回字节后放回输入框
      const promptAttachments = promptAttachmentsOf(events, plan.targetSeq)
      if (promptAttachments.length > 0) result.attachments = promptAttachments
      if (restore !== undefined) result.restore = restore
      if (questionEvent !== null) {
        result.reask = { count: 1, ...(questionDetail ?? {}) }
      }
      return result
    },

    /**
     * 读回一条被撤回消息里的文件附件（图片由客户端的 `remote.session.attachment` 读取）。
     * 只允许读取该消息自身引用的文件：不接受任意 attachmentId，避免把插件路由变成附件读取器。
     * 读取前先按引用上的 `bytes` 与上限比较：超过上限直接拒绝，不把大文件读进内存。
     * @param {{ sessionId: string, seq: number, index: number, maxBytes?: number }} input
     */
    async readFileAttachment ({ sessionId, seq, index, maxBytes }) {
      const events = await eventsOf(sessionId)
      const items = promptAttachmentsOf(events, seq)
      const item = Number.isInteger(index) && index >= 0 ? items[index] : undefined
      if (item === undefined || item.kind !== 'file') {
        const error = new Error('that message has no such file attachment')
        error.status = 404
        error.code = 'attachment-not-found'
        throw error
      }
      const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_RESTORE_BYTES
      const declared = Number(item.attachment.bytes)
      if (Number.isFinite(declared) && declared > limit) {
        const error = new Error('that file is larger than the restore limit')
        error.status = 413
        error.code = 'attachment-too-large'
        error.maxBytes = limit
        throw error
      }
      const service = attachments()
      if (service === undefined || typeof service.readFileStream !== 'function') {
        const error = new Error('this DSH build cannot read stored files')
        error.status = 503
        error.code = 'attachments-unavailable'
        throw error
      }
      const chunks = []
      for await (const chunk of service.readFileStream(item.attachment)) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const data = Buffer.concat(chunks)
      return {
        ok: true,
        name: typeof item.attachment.name === 'string' && item.attachment.name !== ''
          ? item.attachment.name
          : 'attachment',
        bytes: data.length,
        data: data.toString('base64'),
      }
    },
  }
}
