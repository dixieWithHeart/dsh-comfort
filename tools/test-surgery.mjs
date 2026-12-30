/**
 * 上下文自压缩核心与工具的离线测试。
 * 运行：node tools/test-surgery.mjs（工作目录为本插件根）
 */
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const load = (name) => import(pathToFileURL(join(ROOT, 'src', 'llm', name)).href)
const {
  listSurgeryCandidates,
  validateSurgeryRange,
  applySurgery,
  hasActiveCompaction,
  readSurgeryRange,
  sessionOpenTurn,
  readableChunksOfEvent,
  eventsOf,
} = await load('surgery.js')
const { createSurgeryService } = await load('surgery-service.js')
const { createSurgeryTools } = await load('surgery-tools.js')
const {
  readOriginalRange,
  searchCompressedContent,
  collectCompressionRecords,
  collectCompressionRecordsFromEvents,
} = await load('surgery-recall.js')
const {
  isProtectedDocPath,
  buildToolCallIndex,
  protectionReasonOf,
} = await load('surgery-protect.js')
const {
  DEFAULTS,
  SURGERY_SOURCE_KIND,
  SURGERY_SUMMARY_HEADER,
  SURGERY_RECALL_HINT,
  SURGERY_TOOLS,
  MAX_SURGERY_SUMMARY_CHARS,
  MAX_SURGERY_IMPACT_CHARS,
  MAX_SURGERY_SEGMENTS,
  MAX_SURGERY_SEARCH_QUERY_CHARS,
  MAX_SURGERY_SEARCH_LIMIT,
  MIN_SURGERY_READ_CHARS,
  MAX_SURGERY_READ_CHARS,
  MAX_SESSION_ID_CHARS,
} = await load('constants.js')

let passed = 0
const failures = []
async function check (name, fn) {
  try {
    await fn()
    passed++
    console.log(`ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL  ${name}\n      ${error && error.stack ? error.stack : error}`)
  }
}

const isLossless = (v) => v !== undefined && !['function', 'symbol', 'bigint'].includes(typeof v)
  && (typeof v !== 'number' || Number.isFinite(v))
  && (v === null || typeof v !== 'object' || (Array.isArray(v) ? v.every(isLossless) : Object.values(v).every(isLossless)))

const textBlocks = (value) => [{ type: 'text', text: value }]

function assistant (seq, turn, content) {
  return {
    seq,
    type: 'assistant/message',
    data: { turn, step: 1, message: { role: 'assistant', id: `a-${seq}`, content, source: { kind: 'model' } } },
  }
}

function userMessage (seq, kind, text) {
  return {
    seq,
    type: 'user/message',
    data: { role: 'user', id: `u-${seq}`, content: textBlocks(text), source: { kind } },
  }
}

function toolCallBlock (id, name, args) {
  return { type: 'tool-call', id, name, arguments: args }
}

function toolResult (seq, callId, text, meta) {
  return {
    seq,
    type: 'tool/result',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: textBlocks(text),
        isError: false,
        id: `r-${seq}`,
      },
      ...(meta ? { meta } : {}),
    },
  }
}

function baseEvents () {
  const docPath = '项目AI工程化\\设定库\\知识库操作规范.md'
  return [
    { seq: 0, type: 'system/message', data: { role: 'system', content: textBlocks('system') } },
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    userMessage(2, 'user', '请帮我实现功能A，并说明测试方式'),
    userMessage(3, 'agent-instructions', 'AGENTS.md 注入的规范内容'),
    assistant(4, 1, [
      { type: 'reasoning', text: '先读规范' },
      toolCallBlock('doc-1', 'read', { file_path: docPath }),
    ]),
    toolResult(5, 'doc-1', '规范正文'.repeat(300), { path: docPath }),
    assistant(6, 1, [
      { type: 'reasoning', text: '准备运行测试' },
      toolCallBlock('cmd-1', 'pwsh', { command: 'node test.mjs' }),
    ]),
    toolResult(7, 'cmd-1', '测试结果：全部通过。'.repeat(200)),
    userMessage(8, 'time-context', 'Time sampled while preparing turn 1, step 3'),
    assistant(9, 1, [{ type: 'text', text: '功能 A 已完成，测试通过。' }]),
    { seq: 10, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 11, type: 'turn/start', data: { turn: 2 } },
    userMessage(12, 'user', '现在做功能B，先问我方案'),
    assistant(13, 2, [
      { type: 'reasoning', text: '先确认方案' },
      toolCallBlock('ask-1', 'ask_user_question', { questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }] }] }),
    ]),
    toolResult(14, 'ask-1', '用户选择：方案A'),
    assistant(15, 2, [
      { type: 'reasoning', text: '继续执行 B' },
      toolCallBlock('cmd-2', 'pwsh', { command: 'node check-b.mjs' }),
    ]),
    toolResult(16, 'cmd-2', '功能B检查结果：通过。'.repeat(200)),
    assistant(17, 2, [{ type: 'text', text: '功能 B 已完成。' }]),
    { seq: 18, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    { seq: 19, type: 'turn/start', data: { turn: 3 } },
    userMessage(20, 'user', '现在做功能C'),
    assistant(21, 3, [{ type: 'text', text: '正在处理 C' }]),
  ]
}

/**
 * 测试用 Session：seq 连续（0..N-1），append 时校验并更新 surface。
 */
function makeSession (options = {}) {
  const events = (options.events || baseEvents()).map((event) => ({
    ...event,
    data: event.data ? JSON.parse(JSON.stringify(event.data)) : event.data,
  }))
  const initialSurface = options.surface || [0, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16, 17, 20, 21]
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  let surface = initialSurface.slice()
  let generation = 0
  const session = {
    id: options.id || 'session-test',
    header: { cwd: options.cwd || '/mock-workspace' },
    get seq () { return events.length },
    get surface () { return { nodes: surface.slice(), replaceGeneration: generation } },
    snapshotEvents: () => events.slice(),
    eventAt: (seq) => bySeq.get(seq),
    requestContext: () => ({ provider: 'test', model: 'test', contextWindow: 1000000 }),
    append (type, data, opts) {
      if (opts && opts.surfaceOp && typeof opts.surfaceOp === 'object') {
        const { startSeq, endSeq } = opts.surfaceOp
        const startIdx = surface.indexOf(startSeq)
        const endIdx = surface.indexOf(endSeq)
        if (startIdx === -1 || endIdx === -1) throw new Error('replace range not on surface')
        if (startIdx > endIdx) throw new Error('replace range reversed')
        const shadowed = surface.slice(startIdx, endIdx + 1)
        const sources = new Set(opts.sourceEventSeqs || [])
        for (const seq of shadowed) {
          if (!sources.has(seq)) throw new Error(`sourceEventSeqs missing ${seq}`)
        }
        const event = { seq: events.length, time: Date.now(), type, data, ...opts }
        events.push(event)
        bySeq.set(event.seq, event)
        surface = [...surface.slice(0, startIdx), event.seq, ...surface.slice(endIdx + 1)]
        generation += 1
        return event
      }
      const event = { seq: events.length, time: Date.now(), type, data }
      events.push(event)
      bySeq.set(event.seq, event)
      return event
    },
    _events: events,
    _surface: () => surface.slice(),
  }
  return session
}

function completedSession (id, options = {}) {
  const events = [
    ...baseEvents(),
    { seq: 22, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ]
  return makeSession({ ...options, id, events })
}

function makeSurgeryService (sessions, options = {}) {
  const store = new Map(sessions.map((session) => [session.id, session]))
  const agents = options.agents || new Map()
  const titles = options.titles || new Map()
  const service = createSurgeryService({
    getSettings: () => ({ ...DEFAULTS, ...(options.settings || {}) }),
    getSessions: () => ({
      get: (id) => store.get(id),
      list: () => [...store.values()],
    }),
    getAgents: () => ({ get: (id) => agents.get(id) }),
    getSessionQuery: () => ({
      readTitleSnapshots: async (ids) => ids.map((id) => (
        titles.has(id)
          ? { sessionId: id, status: 'fulfilled', value: { title: { title: titles.get(id) } } }
          : { sessionId: id, status: 'rejected' }
      )),
    }),
    log: { warn: () => {} },
  })
  return { service, store, agents, titles }
}

const settings = { ...DEFAULTS }

await check('保护规则：路径、用户消息、规范文档、Skill、用户回答与可压缩类型', () => {
  assert.equal(isProtectedDocPath('项目AI工程化\\设定库\\知识库操作规范.md'), true)
  assert.equal(isProtectedDocPath('myDSH\\知识库\\工作流库\\必读清单.md'), true)
  assert.equal(isProtectedDocPath('myDSH\\知识库\\问题库\\踩坑警示.md'), true)
  assert.equal(isProtectedDocPath('myDSH\\.dsh\\skills\\x\\SKILL.md'), true)
  assert.equal(isProtectedDocPath('repo\\AGENTS.md'), true)
  assert.equal(isProtectedDocPath('repo\\plugins\\x\\README.md'), false)
  assert.equal(isProtectedDocPath('repo\\知识库\\技术库\\某某参考.md'), false)
  assert.equal(protectionReasonOf(userMessage(1, 'user', 'hi'), new Map()), 'user')
  assert.equal(protectionReasonOf(userMessage(2, 'agent-instructions', 'rules'), new Map()), 'injected-context')
  assert.equal(protectionReasonOf(userMessage(3, 'time-context', 't'), new Map()), null)
  assert.equal(protectionReasonOf(userMessage(4, SURGERY_SOURCE_KIND, 'summary'), new Map()), null)
  assert.equal(protectionReasonOf(userMessage(7, 'user-question-reply', 'answer'), new Map()), 'user-answer')
  assert.equal(protectionReasonOf(assistant(5, 1, [{ type: 'text', text: 'final' }]), new Map()), 'final-reply')
  assert.equal(protectionReasonOf(assistant(6, 1, [toolCallBlock('c1', 'pwsh', {})]), new Map()), null)
  const skillIndex = buildToolCallIndex([
    { seq: 1, type: 'tool/call', data: { callId: 's1', name: 'skill', arguments: '{"name":"cordis-plugin-development"}' } },
  ])
  assert.equal(
    protectionReasonOf({ type: 'tool/result', data: { message: { toolCallId: 's1', content: [] } } }, skillIndex),
    'skill-doc',
  )
  const planIndex = buildToolCallIndex([
    assistant(8, 1, [toolCallBlock('plan-1', 'exit_plan_mode', { plan: '# 计划' })]),
  ])
  assert.equal(
    protectionReasonOf(toolResult(9, 'plan-1', 'Plan approved'), planIndex),
    'plan-review',
  )
})

await check('list 只返回受保护节点之间的可压缩分段，不列开放 turn', () => {
  const session = makeSession()
  const result = listSurgeryCandidates({ session, settings })
  assert.equal(result.ok, true)
  assert.equal(result.openTurn, 3)
  assert.equal(result.contextWindow, 1000000)
  assert.equal(result.surfaceNodes, 17)
  assert.equal(result.segments.length, 2, JSON.stringify(result.segments))
  const first = result.segments[0]
  assert.equal(first.startSeq, 6)
  assert.equal(first.endSeq, 8)
  assert.equal(first.turnStart, 1)
  assert.equal(first.turnEnd, 1)
  assert.equal(first.nodeCount, 3)
  assert.equal(first.counts.user, 1) // time-context 可压缩
  assert.equal(first.counts.toolCalls, 1)
  assert.equal(first.counts.toolResults, 1)
  assert.ok(first.preview.startsWith('测试结果：'), first.preview)
  const second = result.segments[1]
  assert.equal(second.startSeq, 15)
  assert.equal(second.endSeq, 16)
  assert.equal(second.turnStart, 2)
  assert.equal(second.turnEnd, 2)
  assert.equal(second.nodeCount, 2)
  assert.ok(second.preview.startsWith('功能B检查结果：'), second.preview)
  assert.equal(result.protectedCounts.user, 3)
  assert.equal(result.protectedCounts['injected-context'], 1)
  assert.equal(result.protectedCounts['spec-doc'], 1)
  assert.equal(result.protectedCounts['user-answer'], 1)
  assert.equal(result.protectedCounts['final-reply'], 3)
  assert.ok(result.protectedCount >= 9)
  assert.ok(isLossless(result))
})

await check('边界拒绝：保护内容、tool 配对、system、开放 turn、范围缺失或反向', () => {
  const session = makeSession()
  const none = { settings, readOnly: true }
  assert.equal(validateSurgeryRange(session, 6, 8, none).ok, true)
  assert.equal(validateSurgeryRange(session, 15, 16, none).ok, true)
  assert.equal(validateSurgeryRange(session, 2, 8, none).reason, 'protected-in-range')
  assert.equal(validateSurgeryRange(session, 3, 8, none).reason, 'protected-in-range')
  assert.equal(validateSurgeryRange(session, 4, 5, none).reason, 'protected-in-range')
  assert.equal(validateSurgeryRange(session, 6, 9, none).reason, 'protected-in-range')
  assert.equal(validateSurgeryRange(session, 12, 16, none).reason, 'protected-in-range')
  assert.equal(validateSurgeryRange(session, 6, 6, none).reason, 'unbalanced-range')
  assert.equal(validateSurgeryRange(session, 7, 8, none).reason, 'unbalanced-range')
  assert.equal(validateSurgeryRange(session, 0, 5, none).reason, 'system-in-range')
  assert.equal(validateSurgeryRange(session, 2, 21, none).reason, 'open-turn-in-range')
  assert.equal(validateSurgeryRange(session, 6, 999, none).reason, 'not-on-surface')
  assert.equal(validateSurgeryRange(session, 8, 6, none).reason, 'range-reversed')
  assert.equal(validateSurgeryRange(session, 6.5, 8, none).reason, 'bad-range')
  assert.equal(validateSurgeryRange(session, 6, 8, { ...none, settings: { ...settings, surgeryEnabled: false } }).reason, 'disabled')
  assert.equal(validateSurgeryRange(session, 6, 8, null).ok, true, 'options 为 null 时按默认选项处理')
})

await check('活动压缩锁存在时拒绝；session/end-seed 之后视为陈旧', () => {
  const locked = makeSession({
    events: [...baseEvents(), { seq: 22, type: 'compaction/start', data: { turn: 3 } }],
  })
  assert.equal(hasActiveCompaction(locked.snapshotEvents()), true)
  assert.equal(validateSurgeryRange(locked, 6, 8, { settings, readOnly: true }).reason, 'compaction-active')
  const lockedList = listSurgeryCandidates({ session: locked, settings })
  assert.equal(lockedList.ok, false, 'list 不应在压缩锁存在时返回空分段')
  assert.equal(lockedList.reason, 'compaction-active')
  const stale = makeSession({
    events: [
      ...baseEvents(),
      { seq: 22, type: 'compaction/start', data: { turn: 3 } },
      { seq: 23, type: 'session/end-seed', data: {} },
    ],
  })
  assert.equal(hasActiveCompaction(stale.snapshotEvents()), false)
  assert.equal(validateSurgeryRange(stale, 6, 8, { settings, readOnly: true }).ok, true)
  assert.equal(listSurgeryCandidates({ session: stale, settings }).ok, true)
})

await check('apply 拒绝空 segments、空摘要、超长摘要与未变小的摘要', () => {
  const session = makeSession()
  const originalLength = session.snapshotEvents().length
  const emptyResult = applySurgery({ session, callId: 'c0', segments: [], settings })
  assert.equal(emptyResult.reason, 'empty-segments')
  assert.equal('recallHint' in emptyResult, false, '失败返回不应带回查提示')
  assert.equal(applySurgery({
    session, callId: 'c1', segments: [{ start_seq: 6, end_seq: 8, summary: '  ' }], settings,
  }).reason, 'empty-summary')
  assert.equal(applySurgery({
    session, callId: 'c2', segments: [{ start_seq: 6, end_seq: 8, summary: 'x'.repeat(MAX_SURGERY_SUMMARY_CHARS + 1) }], settings,
  }).reason, 'summary-too-long')
  const big = '这是一段没有压缩效果的摘要。'.repeat(200)
  assert.equal(applySurgery({
    session,
    callId: 'c3',
    segments: [{ start_seq: 6, end_seq: 8, summary: big, confirm: true, impact: '仅用于测试摘要未变小。' }],
    settings,
  }).reason, 'not-shrinking')
  assert.equal(session.snapshotEvents().length, originalLength)

  assert.equal(applySurgery({
    session,
    callId: 'c4',
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：A。最终结果：完成。', impact: '可移除。' }],
    settings,
  }).reason, 'unconfirmed')
  assert.equal(applySurgery({
    session,
    callId: 'c5',
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：A。最终结果：完成。', confirm: true, impact: '   ' }],
    settings,
  }).reason, 'empty-impact')
  assert.equal(applySurgery({
    session,
    callId: 'c6',
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：A。最终结果：完成。', confirm: true, impact: 'x'.repeat(501) }],
    settings,
  }).reason, 'impact-too-long')
  assert.equal(session.snapshotEvents().length, originalLength)
})

await check('批量 apply 先全量校验：含受保护节点时不写入任何分段', () => {
  const session = makeSession()
  const originalLength = session.snapshotEvents().length
  const result = applySurgery({
    session,
    callId: 'atomic-1',
    segments: [
      { start_seq: 6, end_seq: 8, summary: '我刚刚做了：实现功能A。最终结果：完成。', confirm: true, impact: '功能A已完成，可移除。' },
      { start_seq: 12, end_seq: 16, summary: '我刚刚做了：实现功能B。最终结果：完成。', confirm: true, impact: '功能B已完成，可移除。' },
    ],
    settings,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'protected-in-range')
  assert.equal(session.snapshotEvents().length, originalLength)
})

await check('批量 apply 成功：按原顺序保留保护节点，逐段替换并返回汇总', () => {
  const session = makeSession()
  const result = applySurgery({
    session,
    callId: 'batch-1',
    segments: [
      { start_seq: 15, end_seq: 16, summary: '我刚刚做了：实现功能B。\n大致步骤：\n1. 执行检查 → 通过\n最终结果：功能B完成。', confirm: true, impact: '功能B已完成，可移除。' },
      { start_seq: 6, end_seq: 8, summary: '我刚刚做了：实现功能A。\n大致步骤：\n1. 运行测试 → 通过\n最终结果：功能A完成。', confirm: true, impact: '功能A已完成，可移除。' },
    ],
    settings,
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(isLossless(result))
  assert.equal(result.appendedCount, 2)
  assert.equal(result.segments.length, 2)
  assert.equal(result.segments[0].startSeq, 6)
  assert.equal(result.segments[0].seq, 22)
  assert.equal(result.segments[0].shadowedCount, 3)
  assert.deepEqual(result.segments[0].shadowedSeqs, [6, 7, 8])
  assert.equal(result.segments[0].impact, '功能A已完成，可移除。')
  assert.equal(result.segments[1].startSeq, 15)
  assert.equal(result.segments[1].seq, 23)
  assert.equal(result.segments[1].shadowedCount, 2)
  assert.deepEqual(result.segments[1].shadowedSeqs, [15, 16])
  assert.equal(result.shadowedCount, 5)
  assert.ok(result.estimatedTokensFreed > 0)
  assert.equal(result.sourceKind, SURGERY_SOURCE_KIND)
  assert.equal(result.recallHint, SURGERY_RECALL_HINT, 'apply 成功返回应带回查提示')
  assert.ok(result.recallHint.includes('context_compact_search') && result.recallHint.includes('context_compact_original'), '回查提示应点名两个回查工具')

  assert.deepEqual(
    session._surface(),
    [0, 2, 3, 4, 5, 22, 9, 12, 13, 14, 23, 17, 20, 21],
  )
  const first = session.eventAt(22)
  assert.equal(first.type, 'user/message')
  assert.deepEqual(first.surfaceOp, { op: 'replace', startSeq: 6, endSeq: 8 })
  assert.deepEqual(first.sourceEventSeqs, [6, 7, 8])
  assert.equal(first.data.role, 'user')
  assert.equal(first.data.source.kind, SURGERY_SOURCE_KIND)
  assert.ok(typeof first.data.id === 'string' && first.data.id.length > 0)
  assert.ok(first.data.content[0].text.startsWith(SURGERY_SUMMARY_HEADER))
  assert.ok(first.data.content[0].text.includes('原范围：seq 6..8（3 个节点）'))
  assert.ok(first.data.content[0].text.includes('删减确认：功能A已完成，可移除。'))
  assert.ok(first.data.content[0].text.includes('context_compact_search / context_compact_original'))
  assert.ok(first.data.content[0].text.includes('我刚刚做了：实现功能A'))
  const second = session.eventAt(23)
  assert.deepEqual(second.surfaceOp, { op: 'replace', startSeq: 15, endSeq: 16 })
  assert.deepEqual(second.sourceEventSeqs, [15, 16])
  // 旧事件仍在日志里
  assert.ok(session.eventAt(6) && session.eventAt(7) && session.eventAt(8) && session.eventAt(15) && session.eventAt(16))
  // 受保护节点仍在 surface 上
  const surface = session._surface()
  for (const seq of [0, 2, 3, 4, 5, 9, 12, 13, 14, 17]) assert.ok(surface.includes(seq), `缺少受保护节点 ${seq}`)
})

await check('同一 callId 重试返回缓存且不重复写入；范围已遮蔽后返回 not-on-surface', () => {
  const session = makeSession()
  const recent = new Map()
  const segments = [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：实现功能A。最终结果：完成。', confirm: true, impact: '功能A已完成，可移除。' }]
  const first = applySurgery({ session, callId: 'same-call', segments, settings, recent })
  assert.equal(first.ok, true)
  const repeat = applySurgery({ session, callId: 'same-call', segments, settings, recent })
  assert.equal(repeat.ok, true)
  assert.equal(repeat.duplicate, true)
  assert.equal(repeat.recallHint, SURGERY_RECALL_HINT, '幂等重放同样带回查提示')
  assert.equal(repeat.segments[0].seq, first.segments[0].seq)
  assert.equal(session.snapshotEvents().length, 23)
  const other = applySurgery({ session, callId: 'other-call', segments, settings, recent })
  assert.equal(other.ok, false)
  assert.equal(other.reason, 'not-on-surface')
  assert.equal(session.snapshotEvents().length, 23)
})

await check('批量 segments 上限与兼容单段参数', () => {
  const session = makeSession()
  const tooMany = Array.from({ length: MAX_SURGERY_SEGMENTS + 1 }, () => ({
    start_seq: 6, end_seq: 8, summary: '摘要。',
  }))
  assert.equal(applySurgery({ session, callId: 'many', segments: tooMany, settings }).reason, 'too-many-segments')
  const single = applySurgery({
    session,
    callId: 'legacy-single',
    startSeq: 6,
    endSeq: 8,
    summary: '我刚刚做了：实现功能A。最终结果：完成。',
    confirm: true,
    impact: '功能A已完成，可移除。',
    settings,
  })
  assert.equal(single.ok, true, JSON.stringify(single))
  assert.equal(single.appendedCount, 1)
  assert.equal(single.segments[0].startSeq, 6)
})

await check('readSurgeryRange：读取候选正文并分页，拒绝非法参数与受保护范围', () => {
  const session = makeSession()
  const full = readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings, maxChars: MAX_SURGERY_READ_CHARS })
  assert.equal(full.ok, true, JSON.stringify(full))
  assert.equal(full.startSeq, 6)
  assert.equal(full.endSeq, 8)
  assert.equal(full.turnStart, 1)
  assert.equal(full.turnEnd, 1)
  assert.equal(full.nodeCount, 3)
  assert.ok(full.text.includes('—— [seq 6] 助手 ——'))
  assert.ok(full.text.includes('[工具调用 pwsh]'))
  assert.ok(full.text.includes('测试结果：全部通过。'))
  assert.ok(full.text.includes('[推理] 准备运行测试'), '推理块应进入读取正文，确保删减内容全部可知晓')
  assert.equal(full.totalChars, full.text.length)
  assert.equal(full.truncated, false)
  assert.equal(full.nextOffset, null)
  assert.ok(isLossless(full))

  const first = readSurgeryRange({
    session, startSeq: 6, endSeq: 8, settings, offset: 0, maxChars: MIN_SURGERY_READ_CHARS,
  })
  assert.equal(first.ok, true)
  assert.equal(first.text.length, MIN_SURGERY_READ_CHARS)
  assert.equal(first.truncated, true)
  assert.equal(first.nextOffset, MIN_SURGERY_READ_CHARS)
  let text = first.text
  let offset = first.nextOffset
  let pages = 1
  while (offset !== null && pages < 100) {
    const page = readSurgeryRange({
      session, startSeq: 6, endSeq: 8, settings, offset, maxChars: MIN_SURGERY_READ_CHARS,
    })
    assert.equal(page.ok, true)
    assert.ok(page.text.length > 0)
    text += page.text
    offset = page.nextOffset
    pages += 1
  }
  assert.equal(text, full.text)
  assert.ok(pages > 1)

  const beyond = readSurgeryRange({
    session, startSeq: 6, endSeq: 8, settings, offset: full.totalChars + 10, maxChars: MIN_SURGERY_READ_CHARS,
  })
  assert.equal(beyond.ok, true)
  assert.equal(beyond.text, '')
  assert.equal(beyond.truncated, false)
  assert.equal(beyond.nextOffset, null)

  assert.equal(readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings, offset: -1 }).reason, 'bad-offset')
  assert.equal(readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings, offset: '0' }).reason, 'bad-offset')
  assert.equal(readSurgeryRange({
    session, startSeq: 6, endSeq: 8, settings, maxChars: MIN_SURGERY_READ_CHARS - 1,
  }).reason, 'bad-read-options')
  assert.equal(readSurgeryRange({
    session, startSeq: 6, endSeq: 8, settings, maxChars: MAX_SURGERY_READ_CHARS + 1,
  }).reason, 'bad-read-options')
  assert.equal(readSurgeryRange({ session, startSeq: 2, endSeq: 8, settings }).reason, 'protected-in-range')
  assert.equal(readSurgeryRange({ session, startSeq: 12, endSeq: 16, settings }).reason, 'protected-in-range')
  assert.equal(
    readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings: { ...settings, surgeryEnabled: false } }).reason,
    'disabled',
  )
})

await check('surgery-service：活会话列表、跨会话读取与忙碌写入保护', async () => {
  const s1 = completedSession('session-a')
  const s2 = completedSession('session-b')
  const s3 = completedSession('session-c')
  const sOpen = makeSession({ id: 'session-open' })
  const sBusy = completedSession('session-busy')
  const agents = new Map([['session-busy', { status: 'running' }]])
  const titles = new Map([['session-b', '目标会话 B']])
  const { service } = makeSurgeryService([s1, s2, s3, sOpen, sBusy], { agents, titles })
  assert.equal(sessionOpenTurn(s1), null)
  assert.equal(sessionOpenTurn(sOpen), 3)

  const listed = await service.sessions({ callerSession: s1 })
  assert.equal(listed.ok, true)
  assert.equal(listed.count, 5)
  assert.ok(isLossless(listed))
  const rowB = listed.sessions.find((row) => row.sessionId === 'session-b')
  assert.equal(rowB.title, '目标会话 B')
  assert.equal(rowB.cwd, '/mock-workspace')
  assert.equal(rowB.current, false)
  assert.equal(rowB.busy, false)
  assert.equal(rowB.openTurn, null)
  assert.equal(listed.sessions.find((row) => row.sessionId === 'session-a').current, true)
  assert.equal(listed.sessions.find((row) => row.sessionId === 'session-busy').busy, true)
  assert.equal(listed.sessions.find((row) => row.sessionId === 'session-open').busy, true)

  const listB = await service.list({ sessionId: 'session-b', callerSession: s1 })
  assert.equal(listB.ok, true)
  assert.equal(listB.sessionId, 'session-b')
  assert.equal(listB.external, true)
  assert.equal(listB.busy, false)
  assert.equal(listB.segments.length, 2)
  assert.ok(isLossless(listB))
  const listSelf = await service.list({ callerSession: s1 })
  assert.equal(listSelf.ok, true)
  assert.equal(listSelf.sessionId, 'session-a')
  assert.equal(listSelf.external, false)

  const readB = await service.read({
    sessionId: 'session-b', callerSession: s1, startSeq: 6, endSeq: 8, maxChars: MIN_SURGERY_READ_CHARS,
  })
  assert.equal(readB.ok, true)
  assert.equal(readB.sessionId, 'session-b')
  assert.ok(readB.text.includes('—— [seq 6] 助手 ——'))
  assert.equal(readB.busy, false)
  assert.equal(readB.fullyRead, false, '只读一页时尚未完整读取')
  assert.ok(isLossless(readB))

  const busyList = await service.list({ sessionId: 'session-busy', callerSession: s1 })
  assert.equal(busyList.ok, true)
  assert.equal(busyList.busy, true)
  const busyRead = await service.read({
    sessionId: 'session-busy', callerSession: s1, startSeq: 6, endSeq: 8,
  })
  assert.equal(busyRead.ok, true)
  assert.equal(busyRead.busy, true)
  const beforeBusyEvents = sBusy.snapshotEvents().length
  const blocked = await service.apply({
    sessionId: 'session-busy',
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：X。最终结果：完成。' }],
    callId: 'busy-1',
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'target-busy')
  assert.equal(blocked.sessionId, 'session-busy')
  assert.equal(sBusy.snapshotEvents().length, beforeBusyEvents)

  const openBlocked = await service.apply({
    sessionId: 'session-open',
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：X。最终结果：完成。' }],
  })
  assert.equal(openBlocked.ok, false)
  assert.equal(openBlocked.reason, 'target-busy')

  // 当前会话自己压缩不受忙碌限制；read 仅作可选预览（不再要求先完整读取）
  agents.set('session-a', { status: 'running' })
  const readSelf = await service.read({ callerSession: s1, startSeq: 6, endSeq: 8 })
  assert.equal(readSelf.ok, true)
  assert.equal(readSelf.fullyRead, true)
  const selfApplied = await service.apply({
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：A。最终结果：完成。', confirm: true, impact: '功能A已完成，可移除。' }],
    callId: 'self-1',
  })
  assert.equal(selfApplied.ok, true, JSON.stringify(selfApplied))
  assert.equal(selfApplied.external, false)
  assert.equal(selfApplied.sessionId, 'session-a')
  assert.equal(s1.snapshotEvents().length, 24)

  // 跨会话写入：两个目标用同一 callId 与同一范围互不影响
  const readBFull = await service.read({ sessionId: 'session-b', callerSession: s1, startSeq: 6, endSeq: 8 })
  assert.equal(readBFull.ok, true)
  assert.equal(readBFull.fullyRead, true)
  const applyB = await service.apply({
    sessionId: 'session-b',
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：B。最终结果：完成。', confirm: true, impact: '功能B已完成，可移除。' }],
    callId: 'same-call',
  })
  assert.equal(applyB.ok, true, JSON.stringify(applyB))
  assert.equal(applyB.sessionId, 'session-b')
  const readCFull = await service.read({ sessionId: 'session-c', callerSession: s1, startSeq: 6, endSeq: 8 })
  assert.equal(readCFull.ok, true)
  assert.equal(readCFull.fullyRead, true)
  const applyC = await service.apply({
    sessionId: 'session-c',
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：C。最终结果：完成。', confirm: true, impact: '功能C已完成，可移除。' }],
    callId: 'same-call',
  })
  assert.equal(applyC.ok, true, JSON.stringify(applyC))
  assert.equal(applyC.duplicate, undefined)
  assert.equal(applyC.sessionId, 'session-c')
  assert.equal(s2.snapshotEvents().length, 24)
  assert.equal(s3.snapshotEvents().length, 24)
  const dup = await service.apply({
    sessionId: 'session-b',
    callerSession: s1,
    segments: [{ start_seq: 6, end_seq: 8, summary: '我刚刚做了：B。最终结果：完成。', confirm: true, impact: '功能B已完成，可移除。' }],
    callId: 'same-call',
  })
  assert.equal(dup.ok, true)
  assert.equal(dup.duplicate, true)
  assert.equal(dup.segments[0].seq, applyB.segments[0].seq)

  // 压缩后可回查原文与检索；跨会话同样可用
  const searchedB = await service.search({ sessionId: 'session-b', callerSession: s1, query: '测试结果' })
  assert.equal(searchedB.ok, true)
  assert.equal(searchedB.sessionId, 'session-b')
  assert.equal(searchedB.external, true)
  assert.equal(searchedB.busy, false)
  assert.ok(searchedB.hits.length >= 1)
  assert.equal(searchedB.hits[0].seq, 7)
  assert.equal(searchedB.hits[0].kind, 'tool-result')
  assert.equal(searchedB.hits[0].record.summarySeq, applyB.segments[0].seq)
  assert.equal(searchedB.hits[0].record.startSeq, 6)
  assert.equal(searchedB.hits[0].record.endSeq, 8)
  assert.ok(searchedB.hits[0].snippet.includes('测试结果'))
  assert.ok(isLossless(searchedB))
  const originalB = await service.original({ sessionId: 'session-b', callerSession: s1, startSeq: 6, endSeq: 8 })
  assert.equal(originalB.ok, true)
  assert.equal(originalB.sessionId, 'session-b')
  assert.equal(originalB.recordStartSeq, 6)
  assert.equal(originalB.recordEndSeq, 8)
  assert.equal(originalB.summarySeq, applyB.segments[0].seq)
  assert.ok(originalB.text.includes('[推理] 准备运行测试'))
  assert.ok(originalB.text.includes('测试结果：全部通过。'))
  assert.ok(isLossless(originalB))
  const originalSelf = await service.original({ callerSession: s1, startSeq: 6, endSeq: 8 })
  assert.equal(originalSelf.ok, true)
  assert.equal(originalSelf.external, false)
  assert.equal(originalSelf.sessionId, 'session-a')
  assert.equal(originalSelf.summarySeq, selfApplied.segments[0].seq)

  assert.equal((await service.list({ sessionId: 'missing', callerSession: s1 })).reason, 'session-not-live')
  assert.equal((await service.list({})).reason, 'missing-session')
  assert.equal((await service.list({ sessionId: 123, callerSession: s1 })).reason, 'bad-session-id')
  assert.equal((await service.read({
    sessionId: 'session-b', startSeq: 6, endSeq: 8, maxChars: 10,
  })).reason, 'bad-read-options')
  assert.equal((await service.apply({ sessionId: 'session-b', segments: [], callId: 'x' })).reason, 'empty-segments')
  assert.equal((await service.apply({
    sessionId: 'session-b',
    segments: [{ start_seq: 6, end_seq: 8, summary: '摘要' }],
    callId: 'x'.repeat(201),
  })).reason, 'bad-call-id')

  const noSessions = createSurgeryService({
    getSettings: () => ({ ...DEFAULTS }),
    getSessions: () => undefined,
    getAgents: () => undefined,
    log: { warn: () => {} },
  })
  assert.equal((await noSessions.list({ sessionId: 'session-b' })).reason, 'session-service-unavailable')
  assert.equal((await noSessions.sessions()).reason, 'session-service-unavailable')
  noSessions.close()
  service.close()
})

await check('工具契约：六个工具、JSON Schema、output.render、双模式说明与执行结果 lossless', async () => {
  const session = makeSession({ id: 'session-tool' })
  const target = completedSession('session-target')
  const { service } = makeSurgeryService([session, target])
  const userTools = createSurgeryTools({
    getSettings: () => ({ ...DEFAULTS, surgeryTrigger: 'user-only' }),
    log: { warn: () => {} },
    surgery: service,
  }).tools
  const proactiveTools = createSurgeryTools({
    getSettings: () => ({ ...DEFAULTS, surgeryTrigger: 'proactive' }),
    log: { warn: () => {} },
    surgery: service,
  }).tools
  assert.deepEqual(userTools.map((tool) => tool.name), [
    SURGERY_TOOLS.sessions, SURGERY_TOOLS.list, SURGERY_TOOLS.read, SURGERY_TOOLS.apply,
    SURGERY_TOOLS.search, SURGERY_TOOLS.original,
  ])
  assert.ok(userTools[0].description.includes('活会话'))
  assert.ok(userTools[0].description.includes('不要未经用户要求'))
  assert.ok(userTools[1].description.includes('仅用户点名'))
  assert.ok(userTools[1].description.includes('不要主动发起'))
  assert.ok(userTools[1].description.includes('受保护'))
  assert.ok(userTools[1].description.includes('context_compact_read 可选预览'))
  assert.ok(userTools[2].description.includes('nextOffset'))
  assert.ok(userTools[2].description.includes('fullyRead'))
  assert.ok(userTools[2].description.includes('[推理]'))
  assert.ok(userTools[3].description.includes('仅用户点名'))
  assert.ok(userTools[3].description.includes('confirm'))
  assert.ok(userTools[3].description.includes('impact'))
  assert.ok(userTools[4].description.includes('已被压缩替换'))
  assert.ok(userTools[4].description.includes('record'))
  assert.ok(userTools[5].description.includes('原范围'))
  assert.ok(userTools[5].description.includes('会话日志'))
  assert.ok(userTools[5].description.includes('context_compact_search'))
  assert.ok(proactiveTools[1].description.includes('允许 Agent 主动'))
  for (const tool of userTools) {
    assert.equal(typeof tool.description, 'string')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    for (const prop of Object.values(tool.parameters.properties || {})) {
      assert.equal(prop.required, undefined, '属性上不能出现 spec 式 required: true')
    }
  }
  for (const index of [1, 2, 3, 4, 5]) {
    const sessionId = userTools[index].parameters.properties.sessionId
    assert.equal(sessionId.type, 'string')
    assert.equal(sessionId.minLength, 1)
    assert.equal(sessionId.maxLength, MAX_SESSION_ID_CHARS)
  }
  const readDef = userTools[2]
  assert.deepEqual(readDef.parameters.required, ['start_seq', 'end_seq'])
  assert.equal(readDef.parameters.properties.start_seq.minimum, 0)
  assert.equal(readDef.parameters.properties.max_chars.minimum, MIN_SURGERY_READ_CHARS)
  assert.equal(readDef.parameters.properties.max_chars.maximum, MAX_SURGERY_READ_CHARS)
  const applyDef = userTools[3]
  assert.deepEqual(applyDef.parameters.required, ['segments'])
  const segmentsSchema = applyDef.parameters.properties.segments
  assert.equal(segmentsSchema.type, 'array')
  assert.equal(segmentsSchema.minItems, 1)
  assert.equal(segmentsSchema.maxItems, MAX_SURGERY_SEGMENTS)
  assert.deepEqual(segmentsSchema.items.required, ['start_seq', 'end_seq', 'summary', 'confirm', 'impact'])
  assert.equal(segmentsSchema.items.additionalProperties, false)
  assert.equal(segmentsSchema.items.properties.summary.maxLength, MAX_SURGERY_SUMMARY_CHARS)
  assert.equal(segmentsSchema.items.properties.confirm.type, 'boolean')
  assert.ok(segmentsSchema.items.properties.confirm.description.includes('必须为 true'))
  assert.equal(segmentsSchema.items.properties.impact.maxLength, MAX_SURGERY_IMPACT_CHARS)
  for (const phrase of ['我刚刚做了', '大致步骤', '最终结果', '关键引用', '下一步']) {
    assert.ok(applyDef.description.includes(phrase), `工具描述缺少默认提示词片段：${phrase}`)
  }
  assert.ok(segmentsSchema.items.properties.summary.description.includes('工具说明'), 'summary 参数描述应指向工具说明中的提示词')

  const searchDef = userTools[4]
  assert.deepEqual(searchDef.parameters.required, ['query'])
  assert.equal(searchDef.parameters.properties.query.minLength, 1)
  assert.equal(searchDef.parameters.properties.query.maxLength, MAX_SURGERY_SEARCH_QUERY_CHARS)
  assert.equal(searchDef.parameters.properties.limit.minimum, 1)
  assert.equal(searchDef.parameters.properties.limit.maximum, MAX_SURGERY_SEARCH_LIMIT)
  const originalDef = userTools[5]
  assert.deepEqual(originalDef.parameters.required, ['start_seq', 'end_seq'])
  assert.equal(originalDef.parameters.properties.start_seq.minimum, 0)
  assert.equal(originalDef.parameters.properties.max_chars.minimum, MIN_SURGERY_READ_CHARS)
  assert.equal(originalDef.parameters.properties.max_chars.maximum, MAX_SURGERY_READ_CHARS)

  const exec = { agent: { session }, callId: 'tool-call-1' }
  const sessionsListed = await userTools[0].execute({}, exec)
  assert.equal(sessionsListed.ok, true)
  assert.equal(sessionsListed.count, 2)
  assert.equal(sessionsListed.sessions.find((row) => row.sessionId === 'session-tool').current, true)
  assert.ok(isLossless(sessionsListed))

  const listed = await userTools[1].execute({}, exec)
  assert.equal(listed.ok, true)
  assert.equal(listed.segments.length, 2)
  assert.ok(isLossless(listed))

  const partial = await userTools[2].execute({
    start_seq: 6, end_seq: 8, max_chars: MIN_SURGERY_READ_CHARS,
  }, exec)
  assert.equal(partial.ok, true)
  assert.ok(partial.text.includes('—— [seq 6] 助手 ——'))
  assert.equal(partial.fullyRead, false)
  assert.ok(isLossless(partial))

  const read = await userTools[2].execute({ start_seq: 6, end_seq: 8 }, exec)
  assert.equal(read.ok, true)
  assert.ok(read.text.includes('—— [seq 6] 助手 ——'))
  assert.equal(read.fullyRead, true)
  assert.ok(isLossless(read))
  const readB = await userTools[2].execute({ start_seq: 15, end_seq: 16 }, exec)
  assert.equal(readB.ok, true)
  assert.equal(readB.fullyRead, true)
  assert.ok(isLossless(readB))

  const listedTarget = await userTools[1].execute({ sessionId: 'session-target' }, exec)
  assert.equal(listedTarget.ok, true)
  assert.equal(listedTarget.sessionId, 'session-target')
  assert.equal(listedTarget.external, true)
  assert.ok(isLossless(listedTarget))

  const applied = await userTools[3].execute({
    segments: [
      {
        start_seq: 6,
        end_seq: 8,
        summary: '我刚刚做了：实现功能A。最终结果：完成。',
        confirm: true,
        impact: '功能A已完成，可移除。',
      },
      {
        start_seq: 15,
        end_seq: 16,
        summary: '我刚刚做了：实现功能B。最终结果：完成。',
        confirm: true,
        impact: '功能B已完成，可移除。',
      },
    ],
  }, exec)
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.appendedCount, 2)
  assert.deepEqual(applied.segments[0].shadowedSeqs, [6, 7, 8])
  assert.equal(applied.recallHint, SURGERY_RECALL_HINT, '工具级 apply 返回未带回查提示')
  assert.ok(isLossless(applied))

  const searchedReasoning = await userTools[4].execute({ query: '准备运行测试' }, exec)
  assert.equal(searchedReasoning.ok, true)
  assert.equal(searchedReasoning.hits.length, 1)
  assert.equal(searchedReasoning.hits[0].seq, 6)
  assert.equal(searchedReasoning.hits[0].kind, 'reasoning')
  assert.equal(searchedReasoning.hits[0].record.summarySeq, applied.segments[0].seq)
  assert.ok(isLossless(searchedReasoning))
  const searchedCommand = await userTools[4].execute({ query: 'TEST.MJS' }, exec)
  assert.equal(searchedCommand.ok, true)
  assert.ok(searchedCommand.hits.some((hit) => hit.seq === 6 && hit.kind === 'tool-call'))
  const searchedNone = await userTools[4].execute({ query: '现在做功能C' }, exec)
  assert.equal(searchedNone.ok, true)
  assert.equal(searchedNone.hits.length, 0)
  assert.ok(isLossless(searchedNone))

  const original = await userTools[5].execute({ start_seq: 6, end_seq: 8 }, exec)
  assert.equal(original.ok, true)
  assert.equal(original.recordStartSeq, 6)
  assert.equal(original.recordEndSeq, 8)
  assert.equal(original.summarySeq, applied.segments[0].seq)
  assert.ok(original.text.includes('[推理] 准备运行测试'))
  assert.ok(original.text.includes('测试结果：全部通过。'))
  assert.ok(isLossless(original))
  const originalMissing = await userTools[5].execute({ start_seq: 2, end_seq: 8 }, exec)
  assert.equal(originalMissing.ok, false)
  assert.equal(originalMissing.reason, 'not-compressed')
  assert.ok(isLossless(originalMissing))

  const noSession = await userTools[1].execute({}, {})
  assert.equal(noSession.ok, false)
  assert.equal(noSession.reason, 'no-session')
  assert.ok(isLossless(noSession))
  assert.equal((await userTools[2].execute({ start_seq: 6, end_seq: 8 }, {})).reason, 'no-session')
  assert.equal((await userTools[3].execute({ segments: [] }, {})).reason, 'no-session')
  assert.equal((await userTools[4].execute({ query: 'x' }, {})).reason, 'no-session')
  assert.equal((await userTools[5].execute({ start_seq: 6, end_seq: 8 }, {})).reason, 'no-session')
  assert.equal((await userTools[0].execute({}, {})).ok, true, '活会话发现不需要当前会话')
  service.close()
})

await check('自定义自压缩提示词：替换 apply 说明，list 固定说明不受影响', () => {
  const custom = '把每段压缩成三条要点，只写事实，不要编造。'
  const session = makeSession({ id: 'custom-session' })
  const { service } = makeSurgeryService([session])
  const tools = createSurgeryTools({
    getSettings: () => ({ ...DEFAULTS, surgeryTrigger: 'proactive', surgeryPrompt: custom }),
    log: { warn: () => {} },
    surgery: service,
  }).tools
  assert.ok(tools[3].description.includes(custom), 'apply 说明应包含自定义提示词')
  assert.ok(tools[3].description.includes('允许 Agent 主动'), '模式说明应保留')
  assert.equal(tools[3].description.includes('我刚刚做了'), false, '自定义后不应再带默认格式')
  assert.ok(tools[1].description.includes('受保护'), 'list 固定说明应保留')
  assert.equal(tools[1].description.includes(custom), false, 'list 应保持固定说明')
  service.close()
})

await check('删减确认与批量原子校验：无需先 read，confirm / impact 必填，任一段失败不写入', async () => {
  const session = completedSession('gate-session')
  const { service } = makeSurgeryService([session])
  const segment = (start, end, extra = {}) => ({
    start_seq: start,
    end_seq: end,
    summary: '我刚刚做了：实现功能。最终结果：完成。',
    confirm: true,
    impact: '后续无需该细节，可移除。',
    ...extra,
  })

  const before = session.snapshotEvents().length
  assert.equal((await service.apply({
    callerSession: session, segments: [segment(6, 8, { confirm: false })], callId: 'gate-3',
  })).reason, 'unconfirmed')
  assert.equal((await service.apply({
    callerSession: session, segments: [segment(6, 8, { impact: '  ' })], callId: 'gate-4',
  })).reason, 'empty-impact')
  assert.equal((await service.apply({
    callerSession: session, segments: [segment(6, 8, { impact: 'x'.repeat(MAX_SURGERY_IMPACT_CHARS + 1) })], callId: 'gate-5',
  })).reason, 'impact-too-long')
  assert.equal(session.snapshotEvents().length, before)

  const batchBlocked = await service.apply({
    callerSession: session, segments: [segment(6, 8), segment(15, 16, { confirm: false })], callId: 'gate-6',
  })
  assert.equal(batchBlocked.reason, 'unconfirmed')
  assert.equal(session.snapshotEvents().length, before, '批量校验失败时不能写入任何分段')

  // 未调用 context_compact_read 也可直接 apply（read 仅为可选预览）
  const applied = await service.apply({
    callerSession: session, segments: [segment(6, 8), segment(15, 16)], callId: 'gate-7',
  })
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.appendedCount, 2)
  assert.equal(session.snapshotEvents().length, before + 2)
  const summaryText = session.eventAt(applied.segments[0].seq).data.content[0].text
  assert.ok(summaryText.includes('原范围：seq 6..8（3 个节点）'))
  assert.ok(summaryText.includes('删减确认：后续无需该细节，可移除。'))

  const again = await service.apply({ callerSession: session, segments: [segment(6, 8)], callId: 'gate-8' })
  assert.equal(again.reason, 'not-on-surface')
  service.close()
})

await check('压缩原文回查与检索：分页、范围校验、嵌套记录、字面匹配', () => {
  const session = completedSession('recall-session')
  const before = readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings }).text
  const first = applySurgery({
    session,
    callId: 'recall-1',
    segments: [{
      start_seq: 6,
      end_seq: 8,
      summary: '我刚刚做了：实现功能A。\n大致步骤：\n1. 运行测试 → 通过\n最终结果：功能A完成。',
      confirm: true,
      impact: '功能A已完成，可移除。',
    }],
    settings,
  })
  assert.equal(first.ok, true, JSON.stringify(first))
  const second = applySurgery({
    session,
    callId: 'recall-2',
    segments: [{
      start_seq: 15,
      end_seq: 16,
      summary: '我刚刚做了：实现功能B。\n大致步骤：\n1. 执行检查 → 通过\n最终结果：功能B完成。',
      confirm: true,
      impact: '功能B已完成，可移除。',
    }],
    settings,
  })
  assert.equal(second.ok, true, JSON.stringify(second))

  assert.equal(readSurgeryRange({ session, startSeq: 6, endSeq: 8, settings }).reason, 'not-on-surface')
  const records = collectCompressionRecords(session)
  assert.equal(records.length, 2)
  assert.equal(records[0].summarySeq, first.segments[0].seq)
  assert.deepEqual(records[0].shadowedSeqs, [6, 7, 8])

  const original = readOriginalRange({ session, startSeq: 6, endSeq: 8, settings })
  assert.equal(original.ok, true, JSON.stringify(original))
  assert.equal(original.text, before)
  assert.equal(original.summarySeq, first.segments[0].seq)
  assert.equal(original.recordStartSeq, 6)
  assert.equal(original.recordEndSeq, 8)
  assert.equal(original.nodeCount, 3)
  assert.ok(isLossless(original))

  let offset = 0
  let combined = ''
  let pages = 0
  let truncated = true
  while (truncated && pages < 100) {
    const page = readOriginalRange({
      session, startSeq: 6, endSeq: 8, settings, offset, maxChars: MIN_SURGERY_READ_CHARS,
    })
    assert.equal(page.ok, true)
    assert.ok(page.text.length > 0)
    combined += page.text
    truncated = page.truncated
    offset = page.nextOffset ?? offset + page.text.length
    pages += 1
  }
  assert.equal(combined, before)
  assert.ok(pages > 1)
  const beyond = readOriginalRange({
    session, startSeq: 6, endSeq: 8, settings, offset: original.totalChars + 5,
  })
  assert.equal(beyond.ok, true)
  assert.equal(beyond.text, '')
  assert.equal(beyond.truncated, false)

  const middle = readOriginalRange({ session, startSeq: 7, endSeq: 7, settings })
  assert.equal(middle.ok, true)
  assert.ok(middle.text.includes('—— [seq 7] 工具结果 ——'))
  assert.equal(middle.text.includes('—— [seq 6] 助手 ——'), false)
  assert.equal(readOriginalRange({ session, startSeq: 6, endSeq: 8, settings, offset: -1 }).reason, 'bad-offset')
  assert.equal(readOriginalRange({
    session, startSeq: 6, endSeq: 8, settings, maxChars: MIN_SURGERY_READ_CHARS - 1,
  }).reason, 'bad-read-options')
  assert.equal(readOriginalRange({ session, startSeq: 6.5, endSeq: 8, settings }).reason, 'bad-range')
  assert.equal(readOriginalRange({ session, startSeq: 8, endSeq: 6, settings }).reason, 'range-reversed')
  assert.equal(readOriginalRange({ session, startSeq: 2, endSeq: 8, settings }).reason, 'not-compressed')
  assert.equal(readOriginalRange({ session, startSeq: 6, endSeq: 16, settings }).reason, 'not-compressed')
  assert.equal(
    readOriginalRange({ session, startSeq: 6, endSeq: 8, settings: { ...settings, surgeryEnabled: false } }).reason,
    'disabled',
  )
  assert.equal(readOriginalRange({ session: null, startSeq: 6, endSeq: 8, settings }).reason, 'no-session')

  const reasoningHit = searchCompressedContent({ session, query: '准备运行测试', settings })
  assert.equal(reasoningHit.ok, true)
  assert.equal(reasoningHit.hits.length, 1)
  assert.equal(reasoningHit.hits[0].seq, 6)
  assert.equal(reasoningHit.hits[0].kind, 'reasoning')
  assert.equal(reasoningHit.hits[0].label, '助手')
  assert.deepEqual(reasoningHit.hits[0].record, {
    summarySeq: first.segments[0].seq, startSeq: 6, endSeq: 8,
  })
  assert.ok(isLossless(reasoningHit))
  const caseHit = searchCompressedContent({ session, query: 'NODE CHECK-B.MJS', settings })
  assert.equal(caseHit.ok, true)
  assert.ok(caseHit.hits.some((hit) => hit.seq === 15 && hit.kind === 'tool-call'))
  const resultHit = searchCompressedContent({ session, query: '功能B检查结果', settings })
  assert.equal(resultHit.ok, true)
  assert.ok(resultHit.hits.some((hit) => hit.seq === 16 && hit.kind === 'tool-result'))

  // 同一条事件内跨文本块的短语也能命中（逐块搜索会漏）
  const multi = completedSession('cross-block-session')
  multi.eventAt(7).data.message.content = [
    { type: 'text', text: '前段内容'.repeat(100) },
    { type: 'text', text: '后段内容'.repeat(100) },
  ]
  const multiApplied = applySurgery({
    session: multi,
    callId: 'cross-1',
    segments: [{
      start_seq: 6,
      end_seq: 8,
      summary: '我刚刚做了：多块结果。最终结果：完成。',
      confirm: true,
      impact: '可移除。',
    }],
    settings,
  })
  assert.equal(multiApplied.ok, true, JSON.stringify(multiApplied))
  const crossHit = searchCompressedContent({ session: multi, query: '前段内容\n后段内容', settings })
  assert.equal(crossHit.ok, true)
  assert.equal(crossHit.hits.length, 1)
  assert.equal(crossHit.hits[0].seq, 7)
  assert.equal(crossHit.hits[0].kind, 'tool-result')
  assert.ok(crossHit.hits[0].snippet.includes('前段内容 后段内容'))

  const surfaceOnly = searchCompressedContent({ session, query: '现在做功能C', settings })
  assert.equal(surfaceOnly.ok, true)
  assert.equal(surfaceOnly.hits.length, 0)
  const limited = searchCompressedContent({ session, query: 'mjs', settings, limit: 1 })
  assert.equal(limited.ok, true)
  assert.equal(limited.hits.length, 1)
  assert.equal(limited.truncated, true)
  const exact = searchCompressedContent({ session, query: 'mjs', settings, limit: 2 })
  assert.equal(exact.hits.length, 2)
  assert.equal(exact.truncated, false)
  assert.equal(searchCompressedContent({ session, query: '  ', settings }).reason, 'empty-query')
  assert.equal(searchCompressedContent({ session, query: 123, settings }).reason, 'bad-query')
  assert.equal(
    searchCompressedContent({ session, query: 'x'.repeat(MAX_SURGERY_SEARCH_QUERY_CHARS + 1), settings }).reason,
    'query-too-long',
  )
  assert.equal(searchCompressedContent({ session, query: 'x', settings, limit: 0 }).reason, 'bad-limit')
  assert.equal(
    searchCompressedContent({ session, query: 'x', settings, limit: MAX_SURGERY_SEARCH_LIMIT + 1 }).reason,
    'bad-limit',
  )
  assert.equal(
    searchCompressedContent({ session, query: 'x', settings: { ...settings, surgeryEnabled: false } }).reason,
    'disabled',
  )

  // 嵌套压缩：旧摘要本身被新摘要遮蔽后，更早的原文仍可回读与检索
  const nestedSession = completedSession('nested-session')
  const nestedFirst = applySurgery({
    session: nestedSession,
    callId: 'nested-1',
    segments: [{
      start_seq: 6,
      end_seq: 8,
      summary: '我刚刚做了：实现功能A。最终结果：完成。',
      confirm: true,
      impact: '可移除。',
    }],
    settings,
  })
  assert.equal(nestedFirst.ok, true, JSON.stringify(nestedFirst))
  const summarySeq = nestedFirst.segments[0].seq
  const nestedEvent = nestedSession.append('user/message', {
    role: 'user',
    id: 'nested-summary',
    content: [{
      type: 'text',
      text: `${SURGERY_SUMMARY_HEADER}\n原范围：seq ${summarySeq}..${summarySeq}（1 个节点）\n删减确认：再次压缩测试。\n\n更早摘要。`,
    }],
    source: { kind: SURGERY_SOURCE_KIND },
  }, {
    surfaceOp: { op: 'replace', startSeq: summarySeq, endSeq: summarySeq },
    sourceEventSeqs: [summarySeq],
  })
  const nestedRecords = collectCompressionRecords(nestedSession)
  assert.equal(nestedRecords.length, 2)
  assert.equal(nestedRecords[1].summarySeq, nestedEvent.seq)
  assert.deepEqual(nestedRecords[1].shadowedSeqs, [summarySeq])
  const nestedOriginal = readOriginalRange({ session: nestedSession, startSeq: 6, endSeq: 8, settings })
  assert.equal(nestedOriginal.ok, true)
  assert.ok(nestedOriginal.text.includes('测试结果：全部通过。'))
  const nestedSearch = searchCompressedContent({ session: nestedSession, query: '准备运行测试', settings })
  assert.equal(nestedSearch.ok, true)
  assert.ok(nestedSearch.hits.some((hit) => hit.seq === 6 && hit.kind === 'reasoning'))
})

await check('可读正文：system/developer 真实载荷结构与非文本块元数据', () => {
  const sys = readableChunksOfEvent({
    seq: 0,
    type: 'system/message',
    data: { message: { role: 'system', content: [{ type: 'text', text: '系统规范正文' }] } },
  }).join('')
  assert.ok(sys.includes('—— [seq 0] 系统 ——'))
  assert.ok(sys.includes('系统规范正文'))
  const dev = readableChunksOfEvent({
    seq: 1,
    type: 'developer/message',
    data: {
      message: {
        role: 'developer',
        content: [{ type: 'text', text: '开发者说明' }, { type: 'tool-addition', toolName: 'mcp_x' }],
      },
    },
  }).join('')
  assert.ok(dev.includes('开发者说明'))
  assert.ok(dev.includes('[工具启用 mcp_x]'))
  const assistant = readableChunksOfEvent({
    seq: 2,
    type: 'assistant/message',
    data: {
      message: {
        role: 'assistant',
        content: [
          {
            type: 'image',
            attachment: {
              attachmentId: 'sha256:abc',
              mediaType: 'image/png',
              bytes: 1234,
              width: 640,
              height: 480,
              name: '截图.png',
            },
          },
          { type: 'file', attachment: { attachmentId: 'sha256:def', name: '规格书.pdf', bytes: 9999 } },
          { type: 'plugin-widget', value: 'hello' },
        ],
      },
    },
  }).join('')
  assert.ok(assistant.includes('[图片 截图.png（image/png，640x480，1234 bytes，sha256:abc）]'))
  assert.ok(assistant.includes('[文件 规格书.pdf（9999 bytes，sha256:def）]'))
  assert.ok(assistant.includes('[plugin-widget] {"type":"plugin-widget","value":"hello"}'))
})

await check('读取进度不参与门槛：跨调用方不先 read 也可 apply，同范围只生效一次', async () => {
  const target = completedSession('target-isolate')
  const target2 = completedSession('target-isolate-2')
  const readerA = completedSession('reader-a')
  const readerB = completedSession('reader-b')
  const { service } = makeSurgeryService([target, target2, readerA, readerB])
  const segment = (summary) => ({
    start_seq: 6,
    end_seq: 8,
    summary,
    confirm: true,
    impact: '可移除。',
  })

  const readA = await service.read({
    sessionId: 'target-isolate', callerSession: readerA, startSeq: 6, endSeq: 8,
  })
  assert.equal(readA.ok, true)
  assert.equal(readA.fullyRead, true)

  // 另一调用方没读过该段，也可直接 apply（read 只是可选预览）
  const applyB = await service.apply({
    sessionId: 'target-isolate',
    callerSession: readerB,
    segments: [segment('我刚刚做了：B 未读直接压缩。最终结果：成功。')],
    callId: 'iso-1',
  })
  assert.equal(applyB.ok, true, JSON.stringify(applyB))
  assert.equal(target.snapshotEvents().length, 24)

  // 同一范围已被遮蔽，再次 apply 失败
  const applyAgain = await service.apply({
    sessionId: 'target-isolate',
    segments: [segment('我刚刚做了：重复压缩。最终结果：应被拒绝。')],
    callId: 'iso-2',
  })
  assert.equal(applyAgain.ok, false)
  assert.equal(applyAgain.reason, 'not-on-surface')

  // 外部路径不先 read 也可正常完成
  const applyExternalOk = await service.apply({
    sessionId: 'target-isolate-2',
    segments: [segment('我刚刚做了：外部路径直接压缩。最终结果：成功。')],
    callId: 'iso-3',
  })
  assert.equal(applyExternalOk.ok, true, JSON.stringify(applyExternalOk))
  assert.equal(target2.snapshotEvents().length, 24)
  service.close()
})

await check('非单调 seq 分段：同一回合反向压缩后，list/read/apply 按表层位置工作', () => {
  const events = [
    { seq: 0, type: 'system/message', data: { message: { role: 'system', content: textBlocks('system') } } },
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    userMessage(2, 'user', '请处理两个任务'),
    assistant(3, 1, [toolCallBlock('a-1', 'pwsh', { command: 'echo A' })]),
    toolResult(4, 'a-1', 'A结果。'.repeat(200)),
    assistant(5, 1, [toolCallBlock('b-1', 'pwsh', { command: 'echo B' })]),
    toolResult(6, 'b-1', 'B结果。'.repeat(200)),
    assistant(7, 1, [{ type: 'text', text: '第一轮完成。' }]),
    { seq: 8, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 9, type: 'turn/start', data: { turn: 2 } },
    userMessage(10, 'user', '继续第二轮'),
    assistant(11, 2, [toolCallBlock('c-1', 'pwsh', { command: 'echo C' })]),
    toolResult(12, 'c-1', 'C结果。'.repeat(200)),
    assistant(13, 2, [toolCallBlock('d-1', 'pwsh', { command: 'echo D' })]),
    toolResult(14, 'd-1', 'D结果。'.repeat(200)),
  ]
  const surface = [0, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14]
  const session = makeSession({ id: 'nonmono-session', events, surface })

  // 第 2 轮进行中：先压后面的 [5,6]，再压前面的 [3,4]；两段摘要都被记在第 2 轮。
  const later = applySurgery({
    session,
    callId: 'nm-1',
    segments: [{
      start_seq: 5,
      end_seq: 6,
      summary: '我刚刚做了：处理 B。最终结果：完成。',
      confirm: true,
      impact: 'B 已完成，可移除。',
    }],
    settings,
  })
  assert.equal(later.ok, true, JSON.stringify(later))
  const earlier = applySurgery({
    session,
    callId: 'nm-2',
    segments: [{
      start_seq: 3,
      end_seq: 4,
      summary: '我刚刚做了：处理 A。最终结果：完成。',
      confirm: true,
      impact: 'A 已完成，可移除。',
    }],
    settings,
  })
  assert.equal(earlier.ok, true, JSON.stringify(earlier))
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  const candidates = listSurgeryCandidates({ session, settings })
  assert.equal(candidates.ok, true, JSON.stringify(candidates))
  const nonMono = candidates.segments.find((item) => item.startSeq === earlier.segments[0].seq && item.endSeq === later.segments[0].seq)
  assert.ok(nonMono, `应出现 startSeq > endSeq 的候选段：${JSON.stringify(candidates.segments)}`)
  assert.equal(nonMono.nodeCount, 2)
  assert.ok(nonMono.startSeq > nonMono.endSeq)

  const read = readSurgeryRange({
    session, startSeq: nonMono.startSeq, endSeq: nonMono.endSeq, settings, maxChars: MAX_SURGERY_READ_CHARS,
  })
  assert.equal(read.ok, true, JSON.stringify(read))
  assert.ok(read.text.includes(`—— [seq ${earlier.segments[0].seq}] 旧压缩摘要 ——`))
  assert.ok(read.text.includes(`—— [seq ${later.segments[0].seq}] 旧压缩摘要 ——`))

  const collapsed = applySurgery({
    session,
    callId: 'nm-3',
    segments: [{
      start_seq: nonMono.startSeq,
      end_seq: nonMono.endSeq,
      summary: '我刚刚做了：A、B 两段均完成。最终结果：完成。',
      confirm: true,
      impact: 'A/B 摘要已合并，可移除。',
    }],
    settings,
  })
  assert.equal(collapsed.ok, true, JSON.stringify(collapsed))
  const text = session.eventAt(collapsed.segments[0].seq).data.content[0].text
  assert.ok(text.includes(`原范围：seq ${nonMono.startSeq} → ${nonMono.endSeq}（2 个节点，按表层顺序；回查时请原样传入起止 seq）`))
  const original = readOriginalRange({
    session, startSeq: nonMono.startSeq, endSeq: nonMono.endSeq, settings,
  })
  assert.equal(original.ok, true, JSON.stringify(original))
  assert.ok(original.text.includes('我刚刚做了：处理 A。'))
  assert.ok(original.text.includes('我刚刚做了：处理 B。'))
})

await check('异常会话对象边界：事件读取失败与 requestContext 抛错不拖垮 list', async () => {
  const throwingEvents = {
    surface: { nodes: [] },
    get events () { throw new Error('events unavailable') },
  }
  assert.deepEqual(eventsOf(throwingEvents), [])
  assert.deepEqual(collectCompressionRecordsFromEvents(null), [])

  const session = makeSession()
  session.requestContext = () => { throw new Error('context unavailable') }
  const listed = listSurgeryCandidates({ session, settings })
  assert.equal(listed.ok, true)
  assert.equal(listed.contextWindow, null)

  const broken = {
    id: 'broken-session',
    get surface () { throw new Error('surface unavailable') },
  }
  const { service } = makeSurgeryService([broken])
  const result = await service.list({ sessionId: 'broken-session' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'session-not-live')
  service.close()
})

await check('apply 边界：重叠分段、已替换范围、追加失败、camelCase 与 impact 归一化', () => {
  const segment = (extra = {}) => ({
    start_seq: 6,
    end_seq: 8,
    summary: '我刚刚做了：实现功能A。最终结果：完成。',
    confirm: true,
    impact: '功能A已完成，可移除。',
    ...extra,
  })

  const overlapSession = makeSession({ id: 'overlap-session' })
  const beforeOverlap = overlapSession.snapshotEvents().length
  const overlap = applySurgery({
    session: overlapSession,
    callId: 'overlap-1',
    segments: [segment(), segment()],
    settings,
  })
  assert.equal(overlap.ok, false)
  assert.equal(overlap.reason, 'overlapping-segments')
  assert.equal(overlapSession.snapshotEvents().length, beforeOverlap)

  const appliedSession = makeSession({ id: 'already-session' })
  const recent = new Map([['already-session:range:6:8', { ok: true }]])
  const already = applySurgery({
    session: appliedSession,
    callId: 'already-1',
    segments: [segment()],
    settings,
    recent,
  })
  assert.equal(already.ok, false)
  assert.equal(already.reason, 'already-applied')
  assert.equal(appliedSession.snapshotEvents().length, 22)

  const failingSession = makeSession({ id: 'fail-session' })
  const rawAppend = failingSession.append
  let calls = 0
  failingSession.append = (type, data, opts) => {
    calls += 1
    if (calls === 2) throw new Error('disk full')
    return rawAppend(type, data, opts)
  }
  const failed = applySurgery({
    session: failingSession,
    callId: 'fail-1',
    segments: [segment(), segment({ start_seq: 15, end_seq: 16 })],
    settings,
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'append-failed')
  assert.equal(failed.applied.length, 1)
  assert.equal(failed.applied[0].startSeq, 6)
  assert.equal(failingSession.snapshotEvents().length, 23)

  const camelSession = makeSession({ id: 'camel-session' })
  const camel = applySurgery({
    session: camelSession,
    callId: 'camel-1',
    segments: [{
      startSeq: 6,
      endSeq: 8,
      summary: '我刚刚做了：实现功能A。最终结果：完成。',
      confirm: true,
      impact: '  多行\n影响评估  ',
    }],
    settings,
  })
  assert.equal(camel.ok, true, JSON.stringify(camel))
  assert.equal(camel.segments[0].impact, '多行 影响评估')
  assert.ok(camelSession.eventAt(camel.segments[0].seq).data.content[0].text.includes('删减确认：多行 影响评估'))
})

await check('损坏数据边界：corrupt-surface、corrupt-log 与 null 会话', () => {
  const corruptSurface = makeSession({
    surface: [0, 2, 999, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16, 17, 20, 21],
  })
  assert.equal(validateSurgeryRange(corruptSurface, 999, 999, { settings, readOnly: true }).reason, 'corrupt-surface')
  assert.equal(listSurgeryCandidates({ session: corruptSurface, settings }).reason, 'corrupt-surface')

  const corruptLog = {
    id: 'corrupt-log-session',
    surface: { nodes: [0] },
    snapshotEvents: () => [{
      seq: 0,
      time: 1,
      type: 'user/message',
      data: {
        role: 'user',
        id: 'summary-only',
        content: [{ type: 'text', text: '摘要' }],
        source: { kind: SURGERY_SOURCE_KIND },
      },
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
      sourceEventSeqs: [1],
    }],
  }
  const original = readOriginalRange({ session: corruptLog, startSeq: 1, endSeq: 1, settings })
  assert.equal(original.ok, false)
  assert.equal(original.reason, 'corrupt-log')

  assert.equal(listSurgeryCandidates({ session: null, settings }).reason, 'no-session')
  assert.equal(searchCompressedContent({ session: null, query: 'x', settings }).reason, 'no-session')
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
