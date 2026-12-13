/**
 * 撤回的纯逻辑：把“已提交事件 + surface 序列”换算成一次 replace 计划。
 *
 * DSH 的会话日志只追加。模型看到的上下文是日志的有序子集（surface）：
 * 一条 `user/message` 带上 `surfaceOp: { op: 'replace', startSeq, endSeq }`，
 * 就把目标消息及其之后的所有 surface 节点替换掉，下一轮请求从目标之前重建。
 * 日志本身不改写，被撤回的内容仍能在轨迹里查到。
 *
 * 这里只放同步纯函数，方便在没有会话的情况下单测（tools/test-rewind.mjs）。
 */

/** 本插件追加的 marker 的来源标识；宿主只按字符串匹配，不需要注册。 */
export const MARKER_SOURCE_KIND = 'dsh-comfort-rewind'

/**
 * marker 正文必须非空：严格的 OpenAI 兼容网关会拒绝空的 user 消息（HTTP 400），
 * 而 surface 末端又需要它派生为自身。
 */
export const MARKER_TEXT = '(dsh-comfort: rewind)'

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 真正由人写的消息。运行上下文、指令文件与投影笔记也是 `user/message`，
 * 但 `source.kind` 不同，不能作为撤回目标。
 *
 * `user-question-reply` 是宿主对 `ask_user_question` 回答的标记：它同样是
 * 人写的输入，只是由提问卡片提交，所以也算可撤回。
 * @param {object} event
 * @returns {boolean}
 */
export function isHumanUserMessage (event) {
  if (!isRecord(event) || event.type !== 'user/message') return false
  if (!isRecord(event.data) || !isRecord(event.data.source)) return false
  const source = event.data.source
  if (source.kind === 'user') return true
  return source.kind === 'user-question-reply' && source.outcome === 'answered'
}

/** 回答提问的消息指向的 callId；不是这类消息时返回 null。 */
function replyCallIdOf (event) {
  const source = event?.data?.source
  if (!isRecord(source) || source.kind !== 'user-question-reply') return null
  return typeof source.callId === 'string' && source.callId !== '' ? source.callId : null
}

/** 一条 assistant 消息是否携带指定 callId 的 tool-call 块。 */
function carriesToolCall (event, callId) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return false
  return content.some((block) => isRecord(block)
    && (block.type === 'tool-call' || block.type === 'tool_call')
    && (block.toolCallId === callId || block.callId === callId))
}

/**
 * 回答消息对应的提问锚点：携带该 tool call 的 assistant 消息的 seq。
 * 撤回回答时从助手提问开始替换，才不会留下“有 call、没有 result”的残缺历史。
 * @returns {number | null}
 */
function questionAnchorSeq (events, callId) {
  let callSeq = null
  for (const event of events) {
    if (event?.type === 'tool/call' && event.data?.callId === callId) {
      callSeq = typeof event.seq === 'number' ? event.seq : null
      break
    }
  }
  if (callSeq === null) return null
  let anchor = null
  for (const event of events) {
    if (typeof event?.seq !== 'number' || event.seq > callSeq) break
    if (event.type === 'assistant/message' && carriesToolCall(event, callId)) anchor = event.seq
  }
  return anchor
}

/** 把一条消息的文本块拼起来，用于回填输入框与预览。 */
export function textOf (content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type !== undefined && block.type !== 'text') continue
    if (typeof block.text === 'string' && block.text !== '') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/**
 * 仍在 surface 上的真人消息，最新在前。
 * `turn` 让客户端能把 DOM 上的 `data-chat-turn` 映射到消息 seq。
 * @param {readonly object[]} events
 * @param {readonly number[]} surface
 * @param {number} [limit]
 * @returns {Array<{ seq: number, turn: number | null, time: number, preview: string, index: number }>}
 */
export function listCandidates (events, surface, limit = 100) {
  const onSurface = new Set(Array.isArray(surface) ? surface : [])
  const list = Array.isArray(events) ? events : []
  // 单遍扫描：向前遍历时维护“当前回合”，不再为每条候选重扫日志（原实现 O(n²)）
  const ordered = []
  let currentTurn = null
  for (const event of list) {
    if (!isRecord(event)) continue
    if (event.type === 'turn/start' && Number.isInteger(event.data?.turn)) {
      currentTurn = event.data.turn
      continue
    }
    if (!isHumanUserMessage(event)) continue
    if (typeof event.seq !== 'number' || !onSurface.has(event.seq)) continue
    ordered.push({ event, turn: currentTurn })
  }
  const result = []
  for (let index = ordered.length - 1; index >= 0 && result.length < limit; index -= 1) {
    const { event, turn } = ordered[index]
    const source = event.data?.source
    const callId = isRecord(source) && source.kind === 'user-question-reply' && typeof source.callId === 'string'
      ? source.callId
      : undefined
    result.push({
      seq: event.seq,
      turn,
      time: typeof event.time === 'number' ? event.time : 0,
      preview: textOf(event.data?.content),
      index: result.length + 1,
      // 0.3.0 的 conversation.chat.user-actions 槽按 messageId 定位消息；
      // 没有它时客户端退回 DOM 注入（旧宿主仍然工作）。
      ...(typeof event.data?.id === 'string' && event.data.id !== '' ? { messageId: event.data.id } : {}),
      ...(callId === undefined ? {} : { callId }),
    })
  }
  return result
}

/**
 * 计划一次原地撤回。
 *
 * `surfaceStart` 取目标自身的 surface seq，`surfaceEnd` 取 surface 的最后一个节点：
 * replace 覆盖目标之后的全部节点，去掉它们正是撤回的语义。
 *
 * @param {readonly object[]} events
 * @param {readonly number[]} surface
 * @param {number} seq
 * @returns {{ targetSeq: number, surfaceStart: number, surfaceEnd: number, shadowedSeqs: number[], prompt: string, turn: number | null }}
 * @throws {Error & { code: string }}
 */
export function planInPlace (events, surface, seq) {
  const fail = (code, message) => {
    const error = new Error(message)
    error.code = code
    return error
  }
  const nodes = Array.isArray(surface) ? surface : []
  const list = Array.isArray(events) ? events : []
  if (nodes.length === 0) throw fail('no-user-messages', 'this session has no rewritable message')
  if (!Number.isInteger(seq)) throw fail('bad-seq', 'seq must be an integer')
  const target = list.find((event) => event?.seq === seq)
  if (target === undefined) throw fail('not-a-user-message', 'that message is not in this session')
  if (!isHumanUserMessage(target)) throw fail('not-a-user-message', 'only your own messages can be rewound to')
  let targetIndex = nodes.indexOf(seq)
  if (targetIndex < 0) throw fail('not-on-surface', 'that message is no longer part of the model context')

  // 回答提问的消息：从携带该 tool call 的助手消息开始替换，
  // 否则会留下“有 tool call、没有 tool result”的残缺历史。
  const replyCallId = replyCallIdOf(target)
  if (replyCallId !== null) {
    const anchorSeq = questionAnchorSeq(list, replyCallId)
    if (anchorSeq !== null) {
      const anchorIndex = nodes.indexOf(anchorSeq)
      if (anchorIndex >= 0 && anchorIndex < targetIndex) targetIndex = anchorIndex
    }
  }

  let turn = null
  for (const event of list) {
    if (typeof event?.seq !== 'number' || event.seq > seq) break
    if (event.type === 'turn/start' && Number.isInteger(event.data?.turn)) turn = event.data.turn
  }

  const shadowedSeqs = nodes.slice(targetIndex)
  return {
    targetSeq: seq,
    surfaceStart: shadowedSeqs[0],
    surfaceEnd: shadowedSeqs[shadowedSeqs.length - 1],
    shadowedSeqs,
    prompt: textOf(target.data?.content),
    turn,
  }
}

/**
 * 本插件已执行过的最早撤回起点；客户端据此隐藏被撤回的行。
 * 隐藏是单调的（更早的撤回避胜），一个数字足以描述任意次撤回。
 * @param {readonly object[]} events
 * @returns {number | null}
 */
export function hiddenFromSeq (events) {
  let earliest = null
  for (const event of Array.isArray(events) ? events : []) {
    if (!isRecord(event) || event.type !== 'user/message') continue
    if (event.data?.source?.kind !== MARKER_SOURCE_KIND) continue
    const op = event.surfaceOp
    if (!isRecord(op) || op.op !== 'replace' || typeof op.startSeq !== 'number') continue
    if (earliest === null || op.startSeq < earliest) earliest = op.startSeq
  }
  return earliest
}

/**
 * 所有被撤回标记覆盖到的回合号（多次撤回的并集）。
 * 渲染层按 `data-chat-turn` 隐藏，所以这里换算成回合。
 * @param {readonly unknown[]} events
 * @returns {readonly number[]}
 */
export function withdrawnTurns (events) {
  const spans = []
  for (const event of Array.isArray(events) ? events : []) {
    if (!isRecord(event) || event.type !== 'user/message') continue
    if (event.data?.source?.kind !== MARKER_SOURCE_KIND) continue
    if (typeof event.seq !== 'number') continue
    const op = event.surfaceOp
    if (!isRecord(op) || op.op !== 'replace' || typeof op.startSeq !== 'number') continue
    spans.push({ from: op.startSeq, before: event.seq })
  }
  if (spans.length === 0) return []
  const turns = new Set()
  let current = null
  for (const event of Array.isArray(events) ? events : []) {
    if (!isRecord(event) || typeof event.seq !== 'number') continue
    const turn = event.data?.turn
    if (Number.isInteger(turn) && (event.type === 'turn/start' || event.type === 'turn/end')) current = turn
    if (!Number.isInteger(current)) continue
    for (const span of spans) {
      if (event.seq >= span.from && event.seq < span.before) {
        turns.add(current)
        break
      }
    }
  }
  return [...turns].sort((left, right) => left - right)
}

/**
 * marker 的 payload。
 * @param {(seed: string) => string} randomId
 * @returns {object}
 */
export function markerPayload (randomId) {
  return {
    role: 'user',
    id: randomId(`dsh-comfort-rewind-${Date.now()}`),
    content: [{ type: 'text', text: MARKER_TEXT }],
    source: { kind: MARKER_SOURCE_KIND },
  }
}
