/**
 * 上下文自压缩：让当前会话的 Agent 自己列举并替换一段旧历史。
 *
 * 只追加带 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的
 * `user/message` 摘要——会话日志不删除、不改写；原始事件仍可审计与回放。
 * 摘要由模型自己写（工具参数传入），不复用官方压缩的辅助模型调用。
 *
 * 新算法按“受保护节点”切段：人类用户消息、注入规范/环境消息、Agent 最终回复、
 * 规范文档、用户回答与计划评审结果原位保留；可压缩的连续单元各自成为候选分段，
 * 由 Agent 写第一人称工作回顾摘要后批量替换。
 *
 * 删减透明性：`context_compact_read` 是可选预览（含推理块；`fullyRead` 仅作覆盖提示，
 * 不是 apply 前置条件）；apply 要求每段 confirm: true 与 impact，并把原范围、
 * 删减确认写进摘要头，压后可用 surgery-recall.js 的检索/回读工具找回原文。
 */

import { randomUUID } from 'node:crypto'

import {
  SURGERY_SOURCE_KIND,
  SURGERY_SUMMARY_HEADER,
  SURGERY_RECALL_HINT,
  MAX_SURGERY_SUMMARY_CHARS,
  MAX_SURGERY_IMPACT_CHARS,
  MAX_SURGERY_SEGMENTS,
  MIN_SURGERY_READ_CHARS,
  DEFAULT_SURGERY_READ_CHARS,
  MAX_SURGERY_READ_CHARS,
} from './constants.js'
import { isRecord, textOf } from './surface.js'
import {
  buildToolCallIndex,
  protectionReasonOf,
  PROTECTION_LABELS,
} from './surgery-protect.js'

const PREVIEW_CHARS = 120

function fail (reason, error) {
  return { ok: false, reason, error }
}

export function eventsOf (session) {
  try {
    if (session && typeof session.snapshotEvents === 'function') {
      const events = session.snapshotEvents()
      if (Array.isArray(events)) return events
    }
  } catch { /* 落到备用读取 */ }
  try {
    if (session && Array.isArray(session.events)) return session.events
  } catch { /* 读取失败按空日志处理 */ }
  return []
}

/** 幂等缓存与读取进度共用的会话作用域键。 */
export function surgeryScopeOf (session) {
  return isRecord(session) && typeof session.id === 'string' && session.id !== ''
    ? session.id
    : 'no-session'
}

function eventForSeq (session, eventMap, seq) {
  const cached = eventMap.get(seq)
  if (cached !== undefined) return cached
  try {
    if (session && typeof session.eventAt === 'function') return session.eventAt(seq)
  } catch { /* 读取失败按缺失处理 */ }
  return undefined
}

function surfaceSeqsOf (session) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes)
    ? session.surface.nodes
    : null
  return nodes
}

/** 按日志顺序扫出每个 seq 所属 turn，以及最后是否留有未闭合 turn。 */
function scanTurns (events) {
  const turnBySeq = new Map()
  let current = null
  let openTurn = null
  let openTurnStartSeq = null
  for (const event of events) {
    if (!isRecord(event)) continue
    if (event.type === 'turn/start' && Number.isInteger(event.data?.turn)) {
      current = event.data.turn
      openTurn = current
      openTurnStartSeq = typeof event.seq === 'number' ? event.seq : null
    }
    if (typeof event.seq === 'number') turnBySeq.set(event.seq, current)
    if (event.type === 'turn/end') {
      openTurn = null
      openTurnStartSeq = null
      current = null
    }
  }
  return { turnBySeq, openTurn, openTurnStartSeq }
}

/** 是否有未闭合的官方压缩锁（compaction/start 之后的 session/end-seed 视为陈旧）。 */
export function hasActiveCompaction (events) {
  let lastStart = -1
  let lastEnd = -1
  let lastSeed = -1
  for (const event of events) {
    if (!isRecord(event) || typeof event.seq !== 'number') continue
    if (event.type === 'compaction/start') lastStart = event.seq
    else if (event.type === 'compaction/end') lastEnd = event.seq
    else if (event.type === 'session/end-seed') lastSeed = event.seq
  }
  return lastStart > lastEnd && lastStart > lastSeed
}

/** 当前会话是否存在未闭合回合（扫描事件得出，供跨会话忙碌保护）。 */
export function sessionOpenTurn (session) {
  return scanTurns(eventsOf(session)).openTurn
}

function eventDelta (event) {
  if (!isRecord(event)) return 0
  if (event.type === 'assistant/message') {
    const content = event.data?.message?.content
    if (!Array.isArray(content)) return 0
    let count = 0
    for (const block of content) {
      if (block && block.type === 'tool-call') count += 1
    }
    return count
  }
  if (event.type === 'tool/result') return -1
  return 0
}

/**
 * 计算当前 surface 每个切口的工具配对平衡状态。
 * cuts[i] 为 true 表示“前 i 个 surface 节点之后”的切口平衡（i=0 为头，i=N 为尾）。
 */
function balancedCuts (surfaceNodes, eventBySeq) {
  const cuts = [true]
  let inProgress = 0
  for (const seq of surfaceNodes) {
    const event = eventBySeq.get(seq)
    if (!isRecord(event)) return null
    inProgress += eventDelta(event)
    if (inProgress < 0) return null
    cuts.push(inProgress === 0)
  }
  return cuts
}

function contentForEvent (event) {
  if (!isRecord(event)) return []
  const data = event.data
  if (!isRecord(data)) return []
  if (event.type === 'user/message') {
    return Array.isArray(data.content) ? data.content : []
  }
  // system/developer 在宿主事件里包在 data.message 下；兼容旧 mock / 简化载荷的 data.content。
  if (event.type === 'system/message' || event.type === 'developer/message') {
    if (Array.isArray(data.message?.content)) return data.message.content
    return Array.isArray(data.content) ? data.content : []
  }
  if (event.type === 'assistant/message') {
    return Array.isArray(data.message?.content) ? data.message.content : []
  }
  if (event.type === 'tool/result') {
    if (Array.isArray(data.message?.content)) return data.message.content
    return Array.isArray(data.content) ? data.content : []
  }
  return []
}

function estimateEventTokens (event) {
  const content = contentForEvent(event)
  let chars = 0
  if (content.length > 0) {
    for (const block of content) {
      if (!isRecord(block)) continue
      if (typeof block.text === 'string') chars += block.text.length
      if (typeof block.thinking === 'string') chars += block.thinking.length
      if (block.type === 'tool-call') chars += JSON.stringify(block.arguments ?? '').length
    }
  } else {
    try { chars += JSON.stringify(event.data ?? '').length } catch { /* 忽略 */ }
  }
  return Math.ceil(chars / 4) + 4
}

function countEvent (event, counts) {
  if (!isRecord(event)) return
  if (event.type === 'user/message') counts.user += 1
  if (event.type === 'tool/result') counts.toolResults += 1
  if (event.type === 'assistant/message') {
    const content = contentForEvent(event)
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'text') counts.text += 1
      else if (block.type === 'reasoning') counts.reasoning += 1
      else if (block.type === 'tool-call') counts.toolCalls += 1
    }
  }
}

function previewOf (events) {
  let firstText = ''
  let reasoning = ''
  const toolNames = []
  for (const event of events) {
    if (!isRecord(event)) continue
    if (event.type === 'assistant/message') {
      for (const block of contentForEvent(event)) {
        if (!isRecord(block)) continue
        if (block.type === 'text' && !firstText && typeof block.text === 'string' && block.text.trim()) firstText = block.text
        else if (block.type === 'reasoning' && !reasoning && typeof block.text === 'string' && block.text.trim()) reasoning = block.text
        else if (block.type === 'tool-call' && typeof block.name === 'string' && block.name) toolNames.push(block.name)
      }
    } else if (!firstText) {
      const text = textOf(contentForEvent(event))
      if (text) firstText = text
    }
  }
  if (firstText) return clipPreview(firstText)
  if (reasoning) return clipPreview(reasoning)
  if (toolNames.length > 0) return clipPreview(`工具：${[...new Set(toolNames)].slice(0, 4).join(', ')}`)
  return ''
}

function clipPreview (text) {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length <= PREVIEW_CHARS ? normalized : `${normalized.slice(0, PREVIEW_CHARS)}…`
}

function candidateStats (events) {
  const counts = { user: 0, text: 0, reasoning: 0, toolCalls: 0, toolResults: 0 }
  let estimatedTokens = 0
  for (const event of events) {
    countEvent(event, counts)
    estimatedTokens += estimateEventTokens(event)
  }
  return { counts, estimatedTokens, preview: previewOf(events) }
}

function rangeEvents (surfaceNodes, eventBySeq, startIdx, endIdx) {
  const out = []
  for (let index = startIdx; index <= endIdx; index += 1) {
    const event = eventBySeq.get(surfaceNodes[index])
    if (isRecord(event)) out.push(event)
  }
  return out
}

/**
 * 按工具配对平衡切口把 surface 切成不可再分的单元（一个单元内不得拆开 tool call / result）。
 */
function buildUnits (surfaceNodes, eventBySeq, cuts, turnBySeq, openTurn, openTurnStartSeq, toolCalls) {
  const units = []
  let index = 0
  while (index < surfaceNodes.length) {
    const startIdx = index
    let endIdx = index
    while (endIdx < surfaceNodes.length - 1 && cuts[endIdx + 1] !== true) endIdx += 1
    const seqs = surfaceNodes.slice(startIdx, endIdx + 1)
    const events = []
    let missing = false
    for (const seq of seqs) {
      const event = eventBySeq.get(seq)
      if (!isRecord(event)) {
        missing = true
        break
      }
      events.push(event)
    }
    const turns = new Set(seqs.map((seq) => turnBySeq.get(seq)))
    const turnValue = turns.size === 1 ? [...turns][0] : null
    const open = openTurn !== null && openTurnStartSeq !== null
      && seqs.some((seq) => typeof seq === 'number' && seq >= openTurnStartSeq)
    const reasons = []
    for (const event of events) {
      const reason = protectionReasonOf(event, toolCalls)
      if (reason && !reasons.includes(reason)) reasons.push(reason)
    }
    const stats = candidateStats(events)
    units.push({
      startIdx,
      endIdx,
      startSeq: seqs[0],
      endSeq: seqs[seqs.length - 1],
      seqs,
      events,
      missing,
      open,
      turn: Number.isInteger(turnValue) ? turnValue : null,
      reasons,
      counts: stats.counts,
      estimatedTokens: stats.estimatedTokens,
    })
    index = endIdx + 1
  }
  return units
}

function mergeStats (units) {
  const counts = { user: 0, text: 0, reasoning: 0, toolCalls: 0, toolResults: 0 }
  let estimatedTokens = 0
  let nodeCount = 0
  const events = []
  for (const unit of units) {
    counts.user += unit.counts.user
    counts.text += unit.counts.text
    counts.reasoning += unit.counts.reasoning
    counts.toolCalls += unit.counts.toolCalls
    counts.toolResults += unit.counts.toolResults
    estimatedTokens += unit.estimatedTokens
    nodeCount += unit.events.length
    events.push(...unit.events)
  }
  return { counts, estimatedTokens, nodeCount, preview: previewOf(events) }
}

/**
 * 校验一段要替换的 surface 范围，返回失败原因或选择结果。
 */
export function validateSurgeryRange (session, startSeq, endSeq, options = {}) {
  const opts = isRecord(options) ? options : {}
  const settings = opts.settings
  if (settings && (settings.enabled === false || settings.surgeryEnabled === false)) {
    return fail('disabled', '上下文自压缩功能已关闭')
  }
  if (!session || (!opts.readOnly && typeof session.append !== 'function')) {
    return fail('no-session', '当前没有可写的活会话')
  }
  if (!Number.isSafeInteger(startSeq) || !Number.isSafeInteger(endSeq) || startSeq < 0 || endSeq < 0) {
    return fail('bad-range', 'start_seq 与 end_seq 必须是非负整数')
  }
  const events = eventsOf(session)
  const eventBySeq = new Map()
  for (const event of events) {
    if (isRecord(event) && typeof event.seq === 'number') eventBySeq.set(event.seq, event)
  }
  const surfaceNodes = surfaceSeqsOf(session)
  if (!Array.isArray(surfaceNodes)) return fail('no-session', '会话没有可读的 surface')
  const startIdx = surfaceNodes.indexOf(startSeq)
  const endIdx = surfaceNodes.indexOf(endSeq)
  if (startIdx === -1 || endIdx === -1) {
    return fail('not-on-surface', '所选范围不在当前模型可见表层（可能已被压缩或撤回）')
  }
  if (startIdx > endIdx) return fail('range-reversed', 'start_seq 位于 end_seq 之后')
  if (hasActiveCompaction(events)) {
    return fail('compaction-active', '已有官方压缩在进行中，暂时不能执行会话压缩')
  }

  const { turnBySeq, openTurn, openTurnStartSeq } = scanTurns(events)
  const shadowedSeqs = surfaceNodes.slice(startIdx, endIdx + 1)
  const selectedEvents = []
  let containsOpenTurn = false
  for (const seq of shadowedSeqs) {
    const event = eventForSeq(session, eventBySeq, seq)
    if (!isRecord(event)) return fail('corrupt-surface', `surface 节点 ${seq} 找不到日志事件`)
    if (event.type === 'system/message') {
      return fail('system-in-range', '所选范围不能包含 system 消息')
    }
    if (openTurn !== null && openTurnStartSeq !== null && seq >= openTurnStartSeq) containsOpenTurn = true
    selectedEvents.push(event)
  }
  if (containsOpenTurn) {
    return fail('open-turn-in-range', '所选范围不能包含当前未结束的 turn')
  }

  const cuts = balancedCuts(surfaceNodes, eventBySeq)
  if (cuts === null) return fail('corrupt-surface', '工具调用/结果配对状态异常，无法判断边界')
  if (!cuts[startIdx]) {
    return fail('unbalanced-range', 'start_seq 处会拆开工具调用与工具结果')
  }
  if (!cuts[endIdx + 1]) {
    return fail('unbalanced-range', 'end_seq 处会拆开工具调用与工具结果或尚未闭合')
  }

  const toolCalls = buildToolCallIndex(events)
  for (const event of selectedEvents) {
    const reason = protectionReasonOf(event, toolCalls)
    if (reason) {
      const label = PROTECTION_LABELS[reason] ?? reason
      return fail('protected-in-range', `所选范围包含受保护的${label}，不能压缩；请改用 context_compact_list 给出的分段`)
    }
  }

  const turnStart = turnBySeq.get(startSeq)
  const turnEnd = turnBySeq.get(endSeq)
  const stats = candidateStats(selectedEvents)
  return {
    ok: true,
    selection: {
      startSeq: surfaceNodes[startIdx],
      endSeq: surfaceNodes[endIdx],
      startIdx,
      endIdx,
      shadowedSeqs,
      events: selectedEvents,
      turnStart: Number.isInteger(turnStart) ? turnStart : null,
      turnEnd: Number.isInteger(turnEnd) ? turnEnd : null,
      counts: stats.counts,
      estimatedTokens: stats.estimatedTokens,
      preview: stats.preview,
      openTurn,
    },
  }
}

/**
 * 列出当前会话已闭合历史中可压缩的连续分段（只读）。
 * 受保护节点（人类用户消息、注入规范/环境、最终回复、规范文档、用户回答、计划评审）不进入分段。
 */
export function listSurgeryCandidates ({ session, settings } = {}) {
  if (settings && (settings.enabled === false || settings.surgeryEnabled === false)) {
    return fail('disabled', '上下文自压缩功能已关闭')
  }
  if (!session || !Array.isArray(session.surface?.nodes)) {
    return fail('no-session', '当前没有可读的活会话')
  }
  const events = eventsOf(session)
  if (hasActiveCompaction(events)) {
    return fail('compaction-active', '已有官方压缩在进行中，暂时不能执行会话压缩')
  }
  const eventBySeq = new Map()
  for (const event of events) {
    if (isRecord(event) && typeof event.seq === 'number') eventBySeq.set(event.seq, event)
  }
  const { turnBySeq, openTurn, openTurnStartSeq } = scanTurns(events)
  const surfaceNodes = session.surface.nodes
  const cuts = balancedCuts(surfaceNodes, eventBySeq)
  if (cuts === null) return fail('corrupt-surface', '工具调用/结果配对状态异常，无法计算可压缩分段')
  const toolCalls = buildToolCallIndex(events)
  const units = buildUnits(surfaceNodes, eventBySeq, cuts, turnBySeq, openTurn, openTurnStartSeq, toolCalls)

  const protectedCounts = {}
  let protectedCount = 0
  for (const unit of units) {
    for (const event of unit.events) {
      const reason = protectionReasonOf(event, toolCalls)
      if (!reason) continue
      protectedCounts[reason] = (protectedCounts[reason] || 0) + 1
      protectedCount += 1
    }
  }

  const totalEstimatedTokens = rangeEvents(surfaceNodes, eventBySeq, 0, surfaceNodes.length - 1)
    .reduce((sum, event) => sum + estimateEventTokens(event), 0)
  let requestContext
  try {
    requestContext = typeof session.requestContext === 'function' ? session.requestContext() : undefined
  } catch { requestContext = undefined }
  const contextWindow = Number.isInteger(requestContext?.contextWindow) ? requestContext.contextWindow : null
  const segments = []
  let run = []
  let validationFailure = null

  const flush = () => {
    if (run.length === 0) return
    const startSeq = run[0].startSeq
    const endSeq = run[run.length - 1].endSeq
    const validated = validateSurgeryRange(session, startSeq, endSeq, { settings, readOnly: true })
    if (!validated.ok) {
      if (validationFailure === null) validationFailure = validated
      run = []
      return
    }
    const sel = validated.selection
    const merged = mergeStats(run)
    segments.push({
      startSeq: sel.startSeq,
      endSeq: sel.endSeq,
      turnStart: sel.turnStart,
      turnEnd: sel.turnEnd,
      nodeCount: sel.shadowedSeqs.length,
      counts: merged.counts,
      estimatedTokens: sel.estimatedTokens,
      preview: sel.preview,
    })
    run = []
  }

  for (const unit of units) {
    const compressible = !unit.missing
      && !unit.open
      && unit.turn !== null
      && !(openTurn !== null && unit.turn === openTurn)
      && unit.reasons.length === 0
    if (!compressible) {
      flush()
      continue
    }
    if (run.length > 0 && run[0].turn !== unit.turn) flush()
    run.push(unit)
  }
  flush()
  if (validationFailure !== null) return validationFailure

  return {
    ok: true,
    trigger: settings && typeof settings.surgeryTrigger === 'string' ? settings.surgeryTrigger : 'user-only',
    ...(typeof session.id === 'string' ? { sessionId: session.id } : {}),
    contextWindow,
    openTurn: Number.isInteger(openTurn) ? openTurn : null,
    surfaceNodes: surfaceNodes.length,
    estimatedSurfaceTokens: totalEstimatedTokens,
    protectedCount,
    protectedCounts,
    segments,
  }
}

export function readLabelOf (event) {
  if (!isRecord(event)) return '事件'
  if (event.type === 'user/message') {
    const kind = isRecord(event.data?.source) ? event.data.source.kind : ''
    if (kind === 'user') return '用户'
    if (kind === 'user-question-reply') return '用户回答'
    if (kind === 'time-context') return '时间上下文'
    if (kind === SURGERY_SOURCE_KIND) return '旧压缩摘要'
    return '注入消息'
  }
  if (event.type === 'assistant/message') return '助手'
  if (event.type === 'tool/result') return '工具结果'
  if (event.type === 'system/message') return '系统'
  if (event.type === 'developer/message') return '开发者'
  return String(event.type || '事件')
}

function toolArgumentsText (value) {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value ?? '') } catch { return '' }
}

function finiteNumber (value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function clipSerialized (value, max = 200) {
  let serialized = ''
  try { serialized = JSON.stringify(value) } catch { serialized = '' }
  if (typeof serialized !== 'string') return ''
  return serialized.length <= max ? serialized : `${serialized.slice(0, max)}…`
}

/**
 * 非文本内容块的文字描述：保留身份与关键元数据，保证模型删减前能明确知晓存在什么。
 * 图片/文件引用只写 id 与显示名，不展开二进制内容；未知扩展块只保留截断后的 JSON 摘要。
 */
function describeNonTextBlock (block) {
  const type = typeof block.type === 'string' ? block.type : ''
  if (type === 'image') {
    const ref = isRecord(block.attachment) ? block.attachment : {}
    const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : ''
    const id = typeof ref.attachmentId === 'string' && ref.attachmentId !== '' ? ref.attachmentId : ''
    const details = []
    if (typeof ref.mediaType === 'string' && ref.mediaType !== '') details.push(ref.mediaType)
    const width = finiteNumber(ref.width)
    const height = finiteNumber(ref.height)
    if (width !== null && height !== null) details.push(`${width}x${height}`)
    const bytes = finiteNumber(ref.bytes)
    if (bytes !== null) details.push(`${bytes} bytes`)
    if (id !== '') details.push(id)
    if (block.offloaded === true) details.push('已卸载')
    const suffix = details.length > 0 ? `（${details.join('，')}）` : ''
    return `[图片 ${name || id || '未命名'}${suffix}]`
  }
  if (type === 'file') {
    const ref = isRecord(block.attachment) ? block.attachment : {}
    const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : ''
    const id = typeof ref.attachmentId === 'string' && ref.attachmentId !== '' ? ref.attachmentId : ''
    const details = []
    const bytes = finiteNumber(ref.bytes)
    if (bytes !== null) details.push(`${bytes} bytes`)
    if (id !== '') details.push(id)
    const suffix = details.length > 0 ? `（${details.join('，')}）` : ''
    return `[文件 ${name || id || '未命名'}${suffix}]`
  }
  if (type === 'tool-addition' || type === 'tool-removal') {
    const label = type === 'tool-addition' ? '工具启用' : '工具停用'
    const toolName = typeof block.toolName === 'string' && block.toolName !== '' ? block.toolName : ''
    return `[${label}${toolName ? ` ${toolName}` : ''}]`
  }
  const serialized = clipSerialized(block)
  return serialized === '' ? `[${type}]` : `[${type}] ${serialized}`
}

/**
 * 把一条事件拆成可读片段；kind 供检索命中标注，text 与 context_compact_read 输出一致。
 * 推理块与非文本块元数据也会进入正文：被替换前必须让模型明确知晓全部将被删减的内容。
 */
export function contentPiecesOfEvent (event) {
  if (!isRecord(event)) return []
  const pieces = []
  const push = (kind, text) => {
    if (typeof text === 'string' && text !== '') pieces.push({ kind, text })
  }
  const blocks = contentForEvent(event)
  if (blocks.length > 0) {
    const defaultKind = event.type === 'tool/result' ? 'tool-result' : 'text'
    for (const block of blocks) {
      if (!isRecord(block)) continue
      if (block.type === 'text') {
        push(defaultKind, block.text)
      } else if (block.type === 'tool-call') {
        const name = typeof block.name === 'string' ? block.name : ''
        push('tool-call', `[工具调用 ${name}] ${toolArgumentsText(block.arguments)}`)
      } else if (block.type === 'reasoning' || block.type === 'thinking') {
        const text = typeof block.text === 'string'
          ? block.text
          : (typeof block.thinking === 'string' ? block.thinking : '')
        push('reasoning', `[推理] ${text}`)
      } else if (typeof block.type === 'string' && block.type !== '') {
        push('other', describeNonTextBlock(block))
      }
    }
    return pieces
  }
  return pieces
}

/** 一个事件的完整可读文本块（含 seq/角色头、正文与换行）。 */
export function readableChunksOfEvent (event) {
  if (!isRecord(event)) return []
  const chunks = [`—— [seq ${event.seq}] ${readLabelOf(event)} ——\n`]
  for (const piece of contentPiecesOfEvent(event)) {
    chunks.push(piece.text)
    chunks.push('\n')
  }
  return chunks
}

/**
 * 按 offset / limit 从事件序列的可读文本块中切出窗口。
 * 完整扫描得到 totalChars 与下一页偏移；context_compact_read 与 original 共用这份分页逻辑。
 */
export function readWindowFromEvents (events, offset, limit) {
  const windowEnd = offset + limit
  let cursor = 0
  let text = ''
  const emit = (chunk) => {
    if (typeof chunk !== 'string' || chunk === '') return
    const chunkStart = cursor
    const chunkEnd = chunkStart + chunk.length
    cursor = chunkEnd
    if (chunkEnd <= offset || chunkStart >= windowEnd) return
    const from = Math.max(0, offset - chunkStart)
    const to = Math.min(chunk.length, windowEnd - chunkStart)
    if (to > from) text += chunk.slice(from, to)
  }
  for (const event of events) {
    for (const chunk of readableChunksOfEvent(event)) emit(chunk)
  }
  const nextOffset = offset + text.length
  const hasMore = nextOffset < cursor
  return {
    text,
    totalChars: cursor,
    nextOffset: hasMore ? nextOffset : null,
    truncated: hasMore,
  }
}

/**
 * 读取一个已校验可压缩分段的正文文本（按字符 offset/maxChars 分页）。
 * 只接受与 apply 相同的可压缩范围；受保护节点、开放 turn、未配对工具范围会被拒绝。
 */
export function readSurgeryRange ({ session, startSeq, endSeq, settings, offset = 0, maxChars } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return fail('bad-offset', 'offset 必须是非负整数')
  }
  const limit = maxChars === undefined ? DEFAULT_SURGERY_READ_CHARS : maxChars
  if (!Number.isSafeInteger(limit) || limit < MIN_SURGERY_READ_CHARS || limit > MAX_SURGERY_READ_CHARS) {
    return fail('bad-read-options', `max_chars 必须是 ${MIN_SURGERY_READ_CHARS}..${MAX_SURGERY_READ_CHARS} 的整数`)
  }
  const validated = validateSurgeryRange(session, startSeq, endSeq, { settings, readOnly: true })
  if (!validated.ok) return validated
  const sel = validated.selection
  const window = readWindowFromEvents(sel.events, offset, limit)
  return {
    ok: true,
    startSeq: sel.startSeq,
    endSeq: sel.endSeq,
    turnStart: sel.turnStart,
    turnEnd: sel.turnEnd,
    nodeCount: sel.shadowedSeqs.length,
    estimatedTokens: sel.estimatedTokens,
    preview: sel.preview,
    offset,
    maxChars: limit,
    totalChars: window.totalChars,
    nextOffset: window.nextOffset,
    truncated: window.truncated,
    text: window.text,
  }
}

function normalizeImpact (value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function summaryFrame (summary, meta = {}) {
  const lines = [SURGERY_SUMMARY_HEADER]
  if (Number.isSafeInteger(meta.startSeq) && Number.isSafeInteger(meta.endSeq)) {
    const count = Number.isInteger(meta.nodeCount) ? meta.nodeCount : 0
    const range = meta.startSeq > meta.endSeq
      ? `原范围：seq ${meta.startSeq} → ${meta.endSeq}（${count} 个节点，按表层顺序；回查时请原样传入起止 seq）`
      : `原范围：seq ${meta.startSeq}..${meta.endSeq}（${count} 个节点）`
    lines.push(`${range}；原文可回查：context_compact_search / context_compact_original`)
  }
  if (meta.impact) lines.push(`删减确认：${meta.impact}`)
  lines.push('', summary)
  return lines.join('\n')
}

function normalizeSegmentItems ({ segments, startSeq, endSeq, summary, confirm, impact }) {
  if (Array.isArray(segments)) {
    return segments.map((item) => ({
      startSeq: item && (item.start_seq ?? item.startSeq),
      endSeq: item && (item.end_seq ?? item.endSeq),
      summary: item && item.summary,
      confirm: item && item.confirm,
      impact: item && item.impact,
    }))
  }
  if (startSeq !== undefined || endSeq !== undefined || summary !== undefined) {
    return [{ startSeq, endSeq, summary, confirm, impact }]
  }
  return []
}

/**
 * 批量执行上下文自压缩：先校验全部分段，再依次向当前 session 追加 replace 消息。
 * 任一校验失败时不写入任何分段；同一 callId 重试返回原结果，不重复写入。
 */
export function applySurgery ({
  session,
  callId,
  segments,
  startSeq,
  endSeq,
  summary,
  confirm,
  impact,
  settings,
  recent = null,
} = {}) {
  const scope = surgeryScopeOf(session)
  const cacheKey = typeof callId === 'string' && callId !== '' ? `${scope}:call:${callId}` : ''
  const rangeKey = (startSeq, endSeq) => `${scope}:range:${startSeq}:${endSeq}`
  if (recent && cacheKey !== '') {
    const cached = recent.get(cacheKey)
    if (cached !== undefined) return { ...cached, duplicate: true }
  }
  const items = normalizeSegmentItems({ segments, startSeq, endSeq, summary, confirm, impact })
  if (items.length === 0) {
    return fail('empty-segments', '至少提供一个要压缩的分段（segments 数组不能为空）')
  }
  if (items.length > MAX_SURGERY_SEGMENTS) {
    return fail('too-many-segments', `一次最多提交 ${MAX_SURGERY_SEGMENTS} 个分段`)
  }

  const prepared = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const trimmed = typeof item.summary === 'string' ? item.summary.trim() : ''
    if (trimmed === '') {
      return fail('empty-summary', `第 ${index + 1} 段的 summary 不能为空：请写下我刚刚做了…、大致步骤与最终结果`)
    }
    if (trimmed.length > MAX_SURGERY_SUMMARY_CHARS) {
      return fail('summary-too-long', `第 ${index + 1} 段的 summary 超过 ${MAX_SURGERY_SUMMARY_CHARS} 字符上限`)
    }
    if (item.confirm !== true) {
      return fail('unconfirmed', `第 ${index + 1} 段未确认：confirm 必须为 true——请确认你已理解该段内容，并确认移除该段不会对后续工作产生重大影响`)
    }
    const impactText = normalizeImpact(item.impact)
    if (impactText === '') {
      return fail('empty-impact', `第 ${index + 1} 段缺少 impact：请简述为何可移除、对后续工作的影响以及需要时如何找回原文`)
    }
    if (impactText.length > MAX_SURGERY_IMPACT_CHARS) {
      return fail('impact-too-long', `第 ${index + 1} 段的 impact 超过 ${MAX_SURGERY_IMPACT_CHARS} 字符上限`)
    }
    const validated = validateSurgeryRange(session, item.startSeq, item.endSeq, { settings })
    if (!validated.ok) return validated
    const sel = validated.selection
    const framed = summaryFrame(trimmed, {
      startSeq: sel.startSeq,
      endSeq: sel.endSeq,
      nodeCount: sel.shadowedSeqs.length,
      impact: impactText,
    })
    const afterTokens = Math.ceil(framed.length / 4) + 4
    if (afterTokens >= sel.estimatedTokens) {
      return fail('not-shrinking', `第 ${index + 1} 段摘要估算约 ${afterTokens} tokens，不小于被替换范围的约 ${sel.estimatedTokens} tokens；请精简摘要或跳过该段`)
    }
    if (recent && cacheKey !== '' && recent.has(rangeKey(sel.startSeq, sel.endSeq))) {
      return fail('already-applied', `第 ${index + 1} 段范围已经被压缩替换过，不会重复遮蔽`)
    }
    prepared.push({ trimmed, framed, impactText, sel, afterTokens })
  }

  const ordered = [...prepared].sort((a, b) => a.sel.startIdx - b.sel.startIdx)
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index].sel.startIdx <= ordered[index - 1].sel.endIdx) {
      return fail('overlapping-segments', '提交的分段范围存在重叠，请为每段选择互不重叠的范围')
    }
  }

  const results = []
  try {
    for (const entry of ordered) {
      const { trimmed, framed, impactText, sel, afterTokens } = entry
      const payload = {
        role: 'user',
        id: `surgery-${randomUUID()}`,
        content: [{ type: 'text', text: framed }],
        source: { kind: SURGERY_SOURCE_KIND },
      }
      const event = session.append('user/message', payload, {
        surfaceOp: { op: 'replace', startSeq: sel.startSeq, endSeq: sel.endSeq },
        sourceEventSeqs: [...sel.shadowedSeqs],
      })
      results.push({
        ok: true,
        seq: typeof event?.seq === 'number' ? event.seq : null,
        startSeq: sel.startSeq,
        endSeq: sel.endSeq,
        turnStart: sel.turnStart,
        turnEnd: sel.turnEnd,
        shadowedSeqs: [...sel.shadowedSeqs],
        shadowedCount: sel.shadowedSeqs.length,
        estimatedTokensBefore: sel.estimatedTokens,
        estimatedTokensAfter: afterTokens,
        estimatedTokensFreed: sel.estimatedTokens - afterTokens,
        summaryChars: trimmed.length,
        impact: impactText,
        sourceKind: SURGERY_SOURCE_KIND,
      })
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'append-failed',
      error: `写入替换消息失败：${error instanceof Error ? error.message : String(error)}`,
      applied: results,
    }
  }

  const totals = results.reduce((sum, item) => ({
    shadowedCount: sum.shadowedCount + item.shadowedCount,
    estimatedTokensBefore: sum.estimatedTokensBefore + item.estimatedTokensBefore,
    estimatedTokensAfter: sum.estimatedTokensAfter + item.estimatedTokensAfter,
    estimatedTokensFreed: sum.estimatedTokensFreed + item.estimatedTokensFreed,
    summaryChars: sum.summaryChars + item.summaryChars,
  }), { shadowedCount: 0, estimatedTokensBefore: 0, estimatedTokensAfter: 0, estimatedTokensFreed: 0, summaryChars: 0 })

  const result = {
    ok: true,
    appendedCount: results.length,
    segments: results,
    ...totals,
    sourceKind: SURGERY_SOURCE_KIND,
    recallHint: SURGERY_RECALL_HINT,
  }
  if (recent) {
    if (cacheKey !== '') recent.set(cacheKey, result)
    for (const item of results) recent.set(rangeKey(item.startSeq, item.endSeq), result)
  }
  return result
}
