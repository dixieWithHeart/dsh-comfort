/**
 * 压缩原文回查：压缩替换只遮蔽模型可见表层，原始事件仍留在会话日志里。
 *
 * 本模块从日志中的 replace 事件（surfaceOp + sourceEventSeqs）重建每条压缩记录，
 * 供模型在压缩之后：
 *   · 按原范围（或范围中的一段）分页回读压缩前的原文（含推理块）；
 *   · 按字面子串检索所有被压缩替换的原文并定位到 seq 与所属压缩记录。
 *
 * 支持嵌套压缩：旧摘要本身后来被新摘要遮蔽时，旧摘要的原范围仍可按其记录回读；
 * 检索会覆盖全部曾经被遮蔽过的事件。
 */

import {
  SURGERY_SOURCE_KIND,
  MIN_SURGERY_READ_CHARS,
  DEFAULT_SURGERY_READ_CHARS,
  MAX_SURGERY_READ_CHARS,
  MAX_SURGERY_SEARCH_QUERY_CHARS,
  DEFAULT_SURGERY_SEARCH_LIMIT,
  MAX_SURGERY_SEARCH_LIMIT,
  SURGERY_SEARCH_SNIPPET_RADIUS,
} from './constants.js'
import { isRecord } from './surface.js'
import {
  eventsOf,
  readLabelOf,
  contentPiecesOfEvent,
  readWindowFromEvents,
} from './surgery.js'

function fail (reason, error) {
  return { ok: false, reason, error }
}

function isDisabled (settings) {
  return Boolean(settings && (settings.enabled === false || settings.surgeryEnabled === false))
}

/**
 * 从事件日志重建全部压缩记录（按日志顺序）。
 * record = { summarySeq, startSeq, endSeq, shadowedSeqs }
 */
export function collectCompressionRecordsFromEvents (events) {
  const records = []
  if (!Array.isArray(events)) return records
  for (const event of events) {
    if (!isRecord(event) || event.type !== 'user/message') continue
    if (!Number.isSafeInteger(event.seq)) continue
    const source = isRecord(event.data?.source) ? event.data.source : {}
    if (source.kind !== SURGERY_SOURCE_KIND) continue
    const op = event.surfaceOp
    if (!isRecord(op) || op.op !== 'replace') continue
    if (!Array.isArray(event.sourceEventSeqs) || event.sourceEventSeqs.length === 0) continue
    const shadowedSeqs = event.sourceEventSeqs.filter((seq) => Number.isSafeInteger(seq) && seq >= 0)
    if (shadowedSeqs.length === 0) continue
    records.push({
      summarySeq: event.seq,
      startSeq: Number.isSafeInteger(op.startSeq) ? op.startSeq : shadowedSeqs[0],
      endSeq: Number.isSafeInteger(op.endSeq) ? op.endSeq : shadowedSeqs[shadowedSeqs.length - 1],
      shadowedSeqs,
    })
  }
  return records
}

export function collectCompressionRecords (session) {
  return collectCompressionRecordsFromEvents(eventsOf(session))
}

function buildRecallIndex (events) {
  const eventBySeq = new Map()
  for (const event of events) {
    if (isRecord(event) && typeof event.seq === 'number') eventBySeq.set(event.seq, event)
  }
  const records = collectCompressionRecordsFromEvents(events)
  const compressedBySeq = new Map()
  for (const record of records) {
    for (const seq of record.shadowedSeqs) {
      if (!compressedBySeq.has(seq)) compressedBySeq.set(seq, record)
    }
  }
  return { events, eventBySeq, records, compressedBySeq }
}

/**
 * 按 seq 范围回读已压缩原文（start_seq / end_seq 必须在同一条压缩记录的已遮蔽范围内）。
 * 文本格式与 context_compact_read 相同（含 [推理] 块），按字符 offset / max_chars 分页。
 */
export function readOriginalRange ({ session, startSeq, endSeq, settings, offset = 0, maxChars } = {}) {
  if (isDisabled(settings)) {
    return fail('disabled', '上下文自压缩功能已关闭')
  }
  if (!session) {
    return fail('no-session', '当前没有可读的活会话')
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return fail('bad-offset', 'offset 必须是非负整数')
  }
  const limit = maxChars === undefined ? DEFAULT_SURGERY_READ_CHARS : maxChars
  if (!Number.isSafeInteger(limit) || limit < MIN_SURGERY_READ_CHARS || limit > MAX_SURGERY_READ_CHARS) {
    return fail('bad-read-options', `max_chars 必须是 ${MIN_SURGERY_READ_CHARS}..${MAX_SURGERY_READ_CHARS} 的整数`)
  }
  if (!Number.isSafeInteger(startSeq) || !Number.isSafeInteger(endSeq) || startSeq < 0 || endSeq < 0) {
    return fail('bad-range', 'start_seq 与 end_seq 必须是非负整数')
  }

  const index = buildRecallIndex(eventsOf(session))
  const recordStart = index.compressedBySeq.get(startSeq)
  const recordEnd = index.compressedBySeq.get(endSeq)
  if (!recordStart || !recordEnd) {
    return fail('not-compressed', '所选范围不在已压缩的原文中（请用压缩摘要里的“原范围”或 context_compact_search 命中的 record 范围）')
  }
  if (recordStart !== recordEnd) {
    return fail('not-compressed', 'start_seq 与 end_seq 不在同一条压缩记录内，请按单条压缩记录的范围回读')
  }
  const startPos = recordStart.shadowedSeqs.indexOf(startSeq)
  const endPos = recordStart.shadowedSeqs.indexOf(endSeq)
  if (startPos === -1 || endPos === -1) {
    return fail('not-compressed', '所选范围不在该压缩记录的已遮蔽节点中')
  }
  if (startPos > endPos) {
    return fail('range-reversed', 'start_seq 位于 end_seq 之后')
  }
  const seqs = recordStart.shadowedSeqs.slice(startPos, endPos + 1)
  const events = []
  for (const seq of seqs) {
    const event = index.eventBySeq.get(seq)
    if (!isRecord(event)) {
      return fail('corrupt-log', `已压缩原文的 seq ${seq} 在会话日志中缺失`)
    }
    events.push(event)
  }

  const window = readWindowFromEvents(events, offset, limit)
  return {
    ok: true,
    startSeq,
    endSeq,
    recordStartSeq: recordStart.startSeq,
    recordEndSeq: recordStart.endSeq,
    summarySeq: recordStart.summarySeq,
    nodeCount: seqs.length,
    offset,
    maxChars: limit,
    totalChars: window.totalChars,
    nextOffset: window.nextOffset,
    truncated: window.truncated,
    text: window.text,
  }
}

function clipSnippet (text, start, matchLength) {
  const from = Math.max(0, start - SURGERY_SEARCH_SNIPPET_RADIUS)
  const to = Math.min(text.length, start + matchLength + SURGERY_SEARCH_SNIPPET_RADIUS)
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${body}${to < text.length ? '…' : ''}`
}

function kindAtOffset (spans, offset) {
  for (const span of spans) {
    if (offset >= span.start && offset < span.end) return span.kind
  }
  for (const span of spans) {
    if (offset <= span.start) return span.kind
  }
  return spans.length > 0 ? spans[spans.length - 1].kind : 'other'
}

/** 把一条事件的可读片段拼成检索文本，并记录各块在拼接文本中的位置与类型。 */
function searchTextOfEvent (event) {
  const pieces = contentPiecesOfEvent(event)
  const spans = []
  let text = ''
  for (const piece of pieces) {
    if (text !== '') text += '\n'
    spans.push({ start: text.length, end: text.length + piece.text.length, kind: piece.kind })
    text += piece.text
  }
  return { text, spans }
}

/**
 * 在所有已被压缩替换的原文事件中做不区分大小写的字面子串检索。
 * 命中带 seq、角色标签、块类型、片段与所属压缩记录，可直接交给 context_compact_original 回读。
 */
export function searchCompressedContent ({ session, query, limit, settings } = {}) {
  if (isDisabled(settings)) {
    return fail('disabled', '上下文自压缩功能已关闭')
  }
  if (!session) {
    return fail('no-session', '当前没有可读的活会话')
  }
  if (typeof query !== 'string') {
    return fail('bad-query', 'query 必须是非空字符串')
  }
  const trimmed = query.trim()
  if (trimmed === '') {
    return fail('empty-query', 'query 不能为空')
  }
  if (trimmed.length > MAX_SURGERY_SEARCH_QUERY_CHARS) {
    return fail('query-too-long', `query 超过 ${MAX_SURGERY_SEARCH_QUERY_CHARS} 字符上限`)
  }
  const max = limit === undefined ? DEFAULT_SURGERY_SEARCH_LIMIT : limit
  if (!Number.isSafeInteger(max) || max < 1 || max > MAX_SURGERY_SEARCH_LIMIT) {
    return fail('bad-limit', `limit 必须是 1..${MAX_SURGERY_SEARCH_LIMIT} 的整数`)
  }

  const index = buildRecallIndex(eventsOf(session))
  const needle = trimmed.toLowerCase()
  const hits = []
  let more = false
  for (const event of index.events) {
    if (!isRecord(event)) continue
    const record = index.compressedBySeq.get(event.seq)
    if (!record) continue
    const { text, spans } = searchTextOfEvent(event)
    if (text === '') continue
    const haystack = text.toLowerCase()
    let from = 0
    while (from <= haystack.length) {
      const at = haystack.indexOf(needle, from)
      if (at === -1) break
      if (hits.length >= max) {
        more = true
        break
      }
      hits.push({
        seq: event.seq,
        label: readLabelOf(event),
        kind: kindAtOffset(spans, at),
        snippet: clipSnippet(text, at, needle.length),
        record: {
          summarySeq: record.summarySeq,
          startSeq: record.startSeq,
          endSeq: record.endSeq,
        },
      })
      from = at + Math.max(1, needle.length)
    }
    if (more) break
  }
  return {
    ok: true,
    query: trimmed,
    limit: max,
    compressedNodes: index.compressedBySeq.size,
    hits,
    truncated: more,
  }
}
