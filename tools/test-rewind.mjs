/**
 * 撤回核心的离线测试：surface 纯函数 + 执行序列。
 *
 * 不发请求、不碰真实会话：mock agent 提供 `session.append` 与 `snapshotEvents`。
 * 运行：node tools/test-rewind.mjs
 */

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const surface = await import(pathToFileURL(join(ROOT, 'src', 'surface.js')).href)
const { createRewind } = await import(pathToFileURL(join(ROOT, 'src', 'rewind.js')).href)
const promptAttachments = await import(pathToFileURL(join(ROOT, 'src', 'prompt-attachments.js')).href)

let passed = 0
const failures = []
/** 异步用例必须 await：同步 check 会把“全过”打在未捕获异常之前（踩坑第 28 条）。 */
async function check (name, fn) {
  try {
    await fn()
    passed++
    console.log(`ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL  ${name}\n      ${error && error.message ? error.message : error}`)
  }
}

// ── 固定样本：两个回合 ────────────────────────────────────────────────────
function baseEvents () {
  return [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '第一条' }], source: { kind: 'user' } } },
    { seq: 3, type: 'assistant/message', data: { content: [] } },
    { seq: 4, type: 'turn/end', data: { turn: 1 } },
    { seq: 5, type: 'turn/start', data: { turn: 2 } },
    { seq: 6, type: 'user/message', data: { content: [{ type: 'text', text: '第二条' }], source: { kind: 'user' } } },
    { seq: 7, type: 'assistant/message', data: { content: [] } },
    { seq: 8, type: 'turn/end', data: { turn: 2 } },
  ]
}
const SURFACE = [2, 3, 6, 7]

function withMarker () {
  return [...baseEvents(), {
    seq: 9,
    type: 'user/message',
    data: { content: [{ type: 'text', text: surface.MARKER_TEXT }], source: { kind: surface.MARKER_SOURCE_KIND } },
    surfaceOp: { op: 'replace', startSeq: 6, endSeq: 7 },
  }]
}

// ── surface 纯函数 ────────────────────────────────────────────────────────
await check('isHumanUserMessage 认普通输入与提问回答', () => {
  const event = baseEvents().find((item) => item.seq === 2)
  assert.equal(surface.isHumanUserMessage(event), true)
  assert.equal(surface.isHumanUserMessage({
    type: 'user/message',
    data: { source: { kind: 'runtime' }, content: [] },
  }), false)
  assert.equal(surface.isHumanUserMessage({ type: 'assistant/message', data: {} }), false)
  assert.equal(surface.isHumanUserMessage({
    type: 'user/message',
    data: { source: { kind: 'user-question-reply', callId: 'c-1', outcome: 'answered' }, content: [] },
  }), true)
  assert.equal(surface.isHumanUserMessage({
    type: 'user/message',
    data: { source: { kind: 'user-question-reply', callId: 'c-1', outcome: 'pending' }, content: [] },
  }), false)
})

await check('planInPlace 撤回最后一条：只覆盖目标之后', () => {
  const plan = surface.planInPlace(baseEvents(), SURFACE, 6)
  assert.equal(plan.surfaceStart, 6)
  assert.equal(plan.surfaceEnd, 7)
  assert.deepEqual(plan.shadowedSeqs, [6, 7])
  assert.equal(plan.turn, 2)
  assert.equal(plan.prompt, '第二条')
})

await check('planInPlace 撤回第一条：覆盖到 surface 末端', () => {
  const plan = surface.planInPlace(baseEvents(), SURFACE, 2)
  assert.equal(plan.surfaceStart, 2)
  assert.equal(plan.surfaceEnd, 7)
  assert.deepEqual(plan.shadowedSeqs, [2, 3, 6, 7])
  assert.equal(plan.turn, 1)
  assert.equal(plan.prompt, '第一条')
})

await check('planInPlace 拒绝非用户消息', () => {
  assert.throws(() => surface.planInPlace(baseEvents(), SURFACE, 3), (error) => error.code === 'not-a-user-message')
})

await check('planInPlace 拒绝不在 surface 上的消息', () => {
  // 是真人消息、但已被先前的撤回挤出 surface
  assert.throws(() => surface.planInPlace(baseEvents(), [6, 7], 2), (error) => error.code === 'not-on-surface')
})

await check('planInPlace 拒绝空 surface 与非整数 seq', () => {
  assert.throws(() => surface.planInPlace(baseEvents(), [], 2), (error) => error.code === 'no-user-messages')
  assert.throws(() => surface.planInPlace(baseEvents(), SURFACE, '2'), (error) => error.code === 'bad-seq')
})

await check('撤回提问回答时起点前移到助手提问', () => {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '帮我选一个' }], source: { kind: 'user' } } },
    {
      seq: 3,
      type: 'assistant/message',
      data: {
        message: {
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'tool-call', toolCallId: 'c-1', name: 'ask_user_question' }],
          source: { kind: 'model', provider: 'p', model: 'm' },
        },
      },
    },
    { seq: 4, type: 'tool/call', data: { callId: 'c-1', name: 'ask_user_question', arguments: '{"questions":[{"question":"选哪个"}]}' } },
    {
      seq: 5,
      type: 'user/message',
      data: {
        content: [{ type: 'text', text: '{"kind":"answer_to_pending_question","answers":[{"selected":["A"]}]}' }],
        source: { kind: 'user-question-reply', callId: 'c-1', outcome: 'answered' },
      },
    },
    {
      seq: 6,
      type: 'tool/result',
      data: {
        message: {
          id: 't1',
          role: 'tool',
          content: [{ type: 'text', text: 'answered' }],
          source: { kind: 'tool', callId: 'c-1', toolName: 'ask_user_question' },
        },
      },
    },
    { seq: 7, type: 'turn/end', data: { turn: 1 } },
  ]
  const plan = surface.planInPlace(events, [2, 3, 5, 6], 5)
  assert.equal(plan.targetSeq, 5)
  assert.equal(plan.surfaceStart, 3, '应从带 tool-call 的助手消息开始替换')
  assert.deepEqual(plan.shadowedSeqs, [3, 5, 6])
  const candidates = surface.listCandidates(events, [2, 3, 5, 6])
  assert.deepEqual(candidates.map((item) => item.seq), [5, 2], '回答消息也要进入候选')
  assert.equal(candidates[0].callId, 'c-1', '候选要带 callId，客户端据此把按钮挂到回答气泡')
})

await check('listCandidates 最新在前且带回合号', () => {
  const list = surface.listCandidates(baseEvents(), SURFACE)
  assert.deepEqual(list.map((item) => item.seq), [6, 2])
  assert.deepEqual(list.map((item) => item.turn), [2, 1])
  assert.equal(list[0].preview, '第二条')
})

await check('listCandidates 透传 messageId（0.3.0 用户操作槽）', () => {
  const events = baseEvents()
  events.find((item) => item.seq === 6).data.id = 'm-6'
  const list = surface.listCandidates(events, SURFACE)
  assert.equal(list[0].messageId, 'm-6', '有 id 时透传')
  assert.equal('messageId' in list[1], false, '没有 id 时不要带该键')
})

await check('markerPayload 文本非空且来源可识别', () => {
  const payload = surface.markerPayload((seed) => seed)
  assert.equal(payload.source.kind, surface.MARKER_SOURCE_KIND)
  assert.ok(payload.content[0].text.length > 0)
  assert.ok(payload.id.startsWith('dsh-comfort-rewind-'))
})

await check('hiddenFromSeq 取最早撤回起点', () => {
  assert.equal(surface.hiddenFromSeq(withMarker()), 6)
  assert.equal(surface.hiddenFromSeq(baseEvents()), null)
})

await check('withdrawnTurns 换算成回合号', () => {
  assert.deepEqual(surface.withdrawnTurns(withMarker()), [2])
  assert.deepEqual(surface.withdrawnTurns(baseEvents()), [])
})

await check('withdrawnTurns 两次撤回取并集', () => {
  const events = withMarker().concat([{
    seq: 10,
    type: 'user/message',
    data: { content: [{ type: 'text', text: surface.MARKER_TEXT }], source: { kind: surface.MARKER_SOURCE_KIND } },
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 7 },
  }])
  assert.deepEqual(surface.withdrawnTurns(events), [1, 2])
})

// ── 执行序列 ──────────────────────────────────────────────────────────────
function makeHarness (options = {}) {
  const events = options.events ?? baseEvents()
  const appended = []
  const cancelled = []
  const removed = []
  let status = options.status ?? 'idle'

  const agent = {
    get status () { return status },
    session: {
      id: 's-1',
      surface: { nodes: options.surface ?? SURFACE },
      snapshotEvents: () => events,
      append: (type, payload, opts) => {
        if (options.appendThrows === true) throw new Error('append rejected')
        appended.push({ type, payload, opts })
        return { seq: 99 }
      },
    },
    cancel: (reason, opts) => {
      cancelled.push({ reason, opts })
      if (options.stopOnCancel !== false) status = 'idle'
    },
    whenIdle: async () => {},
    inbox: {
      nextStep: options.nextStep ?? [],
      remove: (message) => removed.push(message.id),
    },
  }

  const rewind = createRewind({
    getAgents: () => ({ get: (id) => (id === 's-1' ? agent : undefined) }),
    getSessionQuery: () => undefined,
    getAttachments: options.getAttachments,
    log: { warn: () => {}, info: () => {} },
  })
  return { rewind, agent, appended, cancelled, removed }
}

await check('execute 成功时追加一条带 replace 的 marker', async () => {
  const { rewind, appended, cancelled } = makeHarness()
  const result = await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'user/message')
  assert.deepEqual(appended[0].opts.surfaceOp, { op: 'replace', startSeq: 6, endSeq: 7 })
  assert.deepEqual(appended[0].opts.sourceEventSeqs, [6, 7])
  assert.equal(result.markerSeq, 99)
  assert.equal(result.prompt, '第二条')
  assert.deepEqual(result.hiddenTurns, [])
  assert.equal(result.reask, undefined)
  assert.equal(cancelled.length, 0)
})

await check('被撤回回合里有提问时返回 reask 与原问题', async () => {
  const events = [...baseEvents(), {
    seq: 9,
    type: 'tool/call',
    data: {
      callId: 'c-1',
      name: 'ask_user_question',
      arguments: JSON.stringify({
        questions: [{ question: '撤回范围要不要向主流产品看齐?', options: [{ label: '保持任意撤回' }, { label: '只看最后一条' }] }],
      }),
    },
  }]
  const { rewind } = makeHarness({ events })
  const result = await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(result.reask.count, 1)
  assert.equal(result.reask.question, '撤回范围要不要向主流产品看齐?')
  assert.deepEqual(result.reask.options, [{ label: '保持任意撤回' }, { label: '只看最后一条' }])
})

await check('提问在目标回合之前时不返回 reask', async () => {
  // 提问放在第 1 回合（seq 3 的位置），撤回第 2 回合的 seq 6：不在撤回范围内
  const events = baseEvents().map((event) => event.seq === 3
    ? {
        seq: 3,
        type: 'tool/call',
        data: {
          callId: 'c-earlier',
          name: 'ask_user_question',
          arguments: JSON.stringify({ questions: [{ question: '早先的问题' }] }),
        },
      }
    : event)
  const { rewind } = makeHarness({ events })
  const result = await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(result.reask, undefined)
})

await check('execute 在忙回合先取消并等空闲', async () => {
  const { rewind, cancelled } = makeHarness({ status: 'running' })
  await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(cancelled.length, 1)
  assert.deepEqual(cancelled[0].reason, { kind: 'user' })
  assert.deepEqual(cancelled[0].opts, { keepInbox: true })
})

await check('execute 等不到空闲返回 409 且不写日志', async () => {
  const { rewind, appended } = makeHarness({ status: 'running', stopOnCancel: false })
  await assert.rejects(
    () => rewind.execute({ sessionId: 's-1', seq: 6, timeoutMs: 80 }),
    (error) => error.status === 409 && error.code === 'turn-not-stopped',
  )
  assert.equal(appended.length, 0)
})

await check('execute 拒绝不在线的会话', async () => {
  const { rewind } = makeHarness()
  await assert.rejects(
    () => rewind.execute({ sessionId: 'missing', seq: 6 }),
    (error) => error.status === 409 && error.code === 'not-live',
  )
})

await check('execute 把 append 异常转成 409', async () => {
  const { rewind } = makeHarness({ appendThrows: true })
  await assert.rejects(
    () => rewind.execute({ sessionId: 's-1', seq: 6 }),
    (error) => error.status === 409 && error.code === 'marker-rejected',
  )
})

await check('execute 丢弃下一步排队消息', async () => {
  const { rewind, removed } = makeHarness({ nextStep: [{ id: 'a' }, { id: 'b' }] })
  await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.deepEqual(removed, ['a', 'b'])
})

await check('sessions 可用时空闲会话也能撤回（无需 live agent）', async () => {
  const appended = []
  const session = {
    id: 's-idle',
    surface: { nodes: SURFACE },
    snapshotEvents: () => baseEvents(),
    append: (type, payload, opts) => {
      appended.push({ type, payload, opts })
      return { seq: 99 }
    },
  }
  const rewind = createRewind({
    getAgents: () => ({ get: () => undefined }),
    getSessions: () => ({ get: (id) => (id === 's-idle' ? session : undefined) }),
    getSessionQuery: () => undefined,
    log: { warn: () => {} },
  })
  const result = await rewind.execute({ sessionId: 's-idle', seq: 6 })
  assert.equal(appended.length, 1)
  assert.deepEqual(appended[0].opts.surfaceOp, { op: 'replace', startSeq: 6, endSeq: 7 })
  assert.equal(result.markerSeq, 99)
  const list = await rewind.candidates('s-idle')
  assert.equal(list.live, true)
  assert.deepEqual(list.candidates.map((item) => item.seq), [6, 2])
})

await check('candidates 会话不在线时返回 live:false', async () => {
  const { rewind } = makeHarness()
  const result = await rewind.candidates('missing')
  assert.equal(result.live, false)
  assert.deepEqual(result.candidates, [])
})

await check('candidates 在线时最新在前', async () => {
  const { rewind } = makeHarness()
  const result = await rewind.candidates('s-1')
  assert.equal(result.live, true)
  assert.deepEqual(result.candidates.map((item) => item.seq), [6, 2])
})

// ── 附件引用 ──────────────────────────────────────────────────────────────
await check('promptAttachmentsOf 按消息顺序取出图片与文件', () => {
  const events = [{
    seq: 6,
    type: 'user/message',
    data: {
      source: { kind: 'user' },
      content: [
        { type: 'image', attachment: { attachmentId: 'a-1', mediaType: 'image/png', bytes: 10, width: 1, height: 1 } },
        { type: 'text', text: '说明' },
        { type: 'file', attachment: { attachmentId: 'f-1', name: 'report.md', bytes: 20 } },
      ],
    },
  }]
  const items = promptAttachments.promptAttachmentsOf(events, 6)
  assert.deepEqual(items.map((item) => item.kind), ['image', 'file'])
  assert.equal(items[0].attachment.attachmentId, 'a-1')
  assert.equal(items[1].attachment.name, 'report.md')
})

await check('promptAttachmentsOf 跳过非消息与无附件的消息', () => {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'assistant/message', data: { content: [{ type: 'image', attachment: { attachmentId: 'x' } }] } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
  ]
  assert.deepEqual(promptAttachments.promptAttachmentsOf(events, 2), [])
  assert.deepEqual(promptAttachments.promptAttachmentsOf(events, 3), [])
  assert.deepEqual(promptAttachments.promptAttachmentsOf(events, 99), [])
})

await check('execute 把目标消息的附件引用一起返回', async () => {
  const events = baseEvents().map((event) => (event.seq === 6
    ? {
        ...event,
        data: {
          ...event.data,
          content: [
            { type: 'text', text: '第二条' },
            { type: 'image', attachment: { attachmentId: 'a-2', mediaType: 'image/jpeg', bytes: 30, width: 2, height: 2 } },
          ],
        },
      }
    : event))
  const { rewind } = makeHarness({ events })
  const result = await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(result.prompt, '第二条')
  assert.equal(result.attachments.length, 1)
  assert.equal(result.attachments[0].kind, 'image')
  assert.equal(result.attachments[0].attachment.attachmentId, 'a-2')
})

await check('execute 无附件时不返回 attachments 键', async () => {
  const { rewind } = makeHarness()
  const result = await rewind.execute({ sessionId: 's-1', seq: 6 })
  assert.equal(Object.hasOwn(result, 'attachments'), false)
})

/** 一条带文件附件的消息：content[1] 是 file 块，附件列表里它是第 0 个。 */
function fileMessageEvents () {
  return [
    { seq: 5, type: 'turn/start', data: { turn: 1 } },
    {
      seq: 6,
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '看这个文件' },
          { type: 'file', attachment: { attachmentId: 'f-1', name: 'report.md', bytes: 3 } },
        ],
      },
    },
    { seq: 7, type: 'assistant/message', data: { content: [] } },
    { seq: 8, type: 'turn/end', data: { turn: 1 } },
  ]
}

function fileHarness (options = {}) {
  const events = options.events ?? fileMessageEvents()
  const session = {
    id: 's-1',
    surface: { nodes: [6, 7] },
    snapshotEvents: () => events,
    append: () => ({ seq: 99 }),
  }
  return createRewind({
    getAgents: () => ({ get: () => undefined }),
    getSessions: () => ({ get: (id) => (id === 's-1' ? session : undefined) }),
    getSessionQuery: () => undefined,
    getAttachments: options.getAttachments,
    log: { warn: () => {} },
  })
}

await check('readFileAttachment 读回该消息引用的文件字节', async () => {
  const rewind = fileHarness({
    getAttachments: () => ({
      readFileStream: async function * () { yield new Uint8Array([65, 66, 67]) },
    }),
  })
  const result = await rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 0 })
  assert.equal(result.name, 'report.md')
  assert.equal(result.bytes, 3)
  assert.equal(result.data, Buffer.from('ABC').toString('base64'))
})

await check('readFileAttachment 越界索引返回 404', async () => {
  const rewind = fileHarness({
    getAttachments: () => ({ readFileStream: async function * () { yield new Uint8Array([1]) } }),
  })
  await assert.rejects(
    () => rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 9 }),
    (error) => error.status === 404 && error.code === 'attachment-not-found',
  )
})

await check('readFileAttachment 对图片附件返回 404（图片走 remote 通道）', async () => {
  const events = [{
    seq: 6,
    type: 'user/message',
    data: {
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: { attachmentId: 'a-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } }],
    },
  }]
  const rewind = fileHarness({
    events: [...events, { seq: 7, type: 'assistant/message', data: { content: [] } }],
    getAttachments: () => ({ readFileStream: async function * () { yield new Uint8Array([1]) } }),
  })
  await assert.rejects(
    () => rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 0 }),
    (error) => error.status === 404,
  )
})

await check('readFileAttachment 在附件服务缺席时返回 503', async () => {
  const rewind = fileHarness()
  await assert.rejects(
    () => rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 0 }),
    (error) => error.status === 503 && error.code === 'attachments-unavailable',
  )
})

await check('readFileAttachment 超限返回 413 且不读流', async () => {
  let readStarted = false
  const rewind = fileHarness({
    getAttachments: () => ({
      readFileStream: async function * () {
        readStarted = true
        yield new Uint8Array([1])
      },
    }),
  })
  await assert.rejects(
    () => rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 0, maxBytes: 1 }),
    (error) => error.status === 413 && error.code === 'attachment-too-large',
  )
  assert.equal(readStarted, false, '超限时不应开始读取字节')
})

await check('readFileAttachment 在上限内正常读取', async () => {
  const rewind = fileHarness({
    getAttachments: () => ({
      readFileStream: async function * () { yield new Uint8Array([65, 66, 67]) },
    }),
  })
  const result = await rewind.readFileAttachment({ sessionId: 's-1', seq: 6, index: 0, maxBytes: 1024 })
  assert.equal(result.bytes, 3)
})

await check('cuts 解析已撤回的回合', async () => {
  const { rewind } = makeHarness({ events: withMarker() })
  const result = await rewind.cuts('s-1')
  assert.equal(result.hiddenFromSeq, 6)
  assert.deepEqual(result.hiddenTurns, [2])
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
