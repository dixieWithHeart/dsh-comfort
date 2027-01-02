/**
 * Host 侧 LLM 辅助（推荐继续提示词 / 优化输入提示词）的离线测试。
 *
 * 覆盖：
 *   1. 对话摘录、建议解析、优化文本清理、模型选择还原、流式分片收集；
 *   2. createLlmAssist 的缓存 / 强制刷新 / 模型回退 / 错误码 / 超时；
 *   3. /api/dsh-comfort/llm/suggest 与 /optimize 两条路由的校验、错误映射与同源。
 *
 * 运行：node tools/test-llm-assist.mjs（工作目录为本插件根）
 */

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const load = (name) => import(pathToFileURL(join(ROOT, 'src', 'llm', name)).href)
const assistMod = await load('llm-assist.js')
const {
  createLlmAssist,
  summarizeSessionEvents,
  pickCallConfig,
  lastAnsweredRoute,
  buildSuggestionInstructionMessage,
  buildOptimizeRequest,
  parseSuggestions,
  cleanOptimizeText,
  collectStream,
  resolveModelFromEvents,
  AssistError,
  MAX_OPTIMIZE_CHARS,
  SUGGEST_COUNT,
  SUGGEST_MAX_CHARS_DEFAULT,
  SUGGEST_MAX_CHARS_MIN,
  SUGGEST_MAX_CHARS_MAX,
} = assistMod
const { createLlmRoutes } = await load('routes.js')
const constantsMod = await load('constants.js')
const { DEFAULTS } = constantsMod
const promptsMod = await load('prompts.js')

let passed = 0
const failures = []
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

const userEvent = (seq, text, source = { kind: 'user' }) => ({
  seq,
  type: 'user/message',
  data: { role: 'user', id: `u-${seq}`, content: [{ type: 'text', text }], source },
})
const assistantEvent = (seq, text) => ({
  seq,
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

/** 构造一个可迭代的模拟模型流。 */
function streamOf (chunks) {
  return (async function * () {
    for (const chunk of chunks) yield chunk
  })()
}

function streamWithText (text, finish = { kind: 'stop' }) {
  return streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: finish },
  ])
}

// ── 1. 纯函数 ──────────────────────────────────────────────────────────────
await check('summarizeSessionEvents 记录回合、stamp 与真人 user 条数', () => {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    userEvent(2, '检查插件'),
    userEvent(3, '注入的上下文', { kind: 'plugin:x' }),
    assistantEvent(4, '先读配置'),
    { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'stop' } } },
    { seq: 6, type: 'turn/start', data: { turn: 2 } },
    userEvent(7, '继续'),
    assistantEvent(8, '已继续'),
    { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'stop' } } },
  ]
  const summary = summarizeSessionEvents(events)
  assert.equal(summary.turn, 2)
  assert.equal(summary.stamp, 9)
  assert.equal(summary.messageCount, 2)
})

await check('summarizeSessionEvents 无消息时返回空摘要；无 turn/end 时 stamp 取最后 seq', () => {
  const empty = summarizeSessionEvents([{ seq: 1, type: 'session/title', data: { title: 'x' } }])
  assert.equal(empty.messageCount, 0)
  assert.equal(empty.turn, 0)
  const open = summarizeSessionEvents([{ seq: 4, type: 'turn/start', data: { turn: 1 } }, userEvent(5, '你好')])
  assert.equal(open.turn, 1)
  assert.equal(open.stamp, 5)
  assert.equal(open.messageCount, 1)
})

await check('pickCallConfig 复制请求配置字段并拒绝缺 provider/model', () => {
  assert.deepEqual(
    pickCallConfig({ provider: ' p ', model: ' m ', reasoningEffort: 'high', temperature: 0.2, maxTokens: 512, stop: ['x'], extra: 1 }),
    { provider: 'p', model: 'm', reasoningEffort: 'high', temperature: 0.2, maxTokens: 512, stop: ['x'] },
  )
  assert.equal(pickCallConfig({ provider: '', model: 'm' }), null)
  assert.equal(pickCallConfig({ provider: 'p' }), null)
})

await check('lastAnsweredRoute 取最近一条带路由的助手消息', () => {
  assert.deepEqual(lastAnsweredRoute([
    { role: 'assistant', source: { kind: 'model', provider: 'p1', model: 'm1' } },
    { role: 'user', content: [] },
    { role: 'assistant', source: { kind: 'model', provider: 'p2', model: 'm2' } },
  ]), { provider: 'p2', model: 'm2' })
  assert.equal(lastAnsweredRoute([{ role: 'user', content: [] }]), null)
})

await check('parseSuggestions 解析 JSON 数组与代码围栏', () => {
  assert.deepEqual(parseSuggestions('["运行测试", "补文档", "发版"]'), ['运行测试', '补文档', '发版'])
  assert.deepEqual(parseSuggestions('```json\n["甲","乙","甲"]\n```'), ['甲', '乙'])
  assert.deepEqual(parseSuggestions('{"suggestions":["A","B"]}'), ['A', 'B'])
  assert.deepEqual(parseSuggestions('以下是建议：\n["先跑测试","再提交"]\n祝好'), ['先跑测试', '再提交'])
})

await check('parseSuggestions 解析逐行编号列表并限制条数', () => {
  const raw = '1. 看看测试结果\n2、修复失败用例\n- 提交并推送\n4. 第四条'
  const items = parseSuggestions(raw)
  assert.equal(items.length, SUGGEST_COUNT)
  assert.equal(items[0], '看看测试结果')
  assert.equal(items[1], '修复失败用例')
  assert.equal(items[2], '提交并推送')
})

await check('parseSuggestions 空输入返回空数组', () => {
  assert.deepEqual(parseSuggestions(''), [])
  assert.deepEqual(parseSuggestions('[]'), [])
})

await check('parseSuggestions 不截断长条目（字数仅作提示词建议），仍按条数截取', () => {
  const long = '长'.repeat(200)
  const items = parseSuggestions(JSON.stringify([long]))
  assert.equal(items.length, 1)
  assert.equal(items[0].length, 200, '解析不做字数截断')
  assert.equal(items[0].endsWith('…'), false)
  assert.deepEqual(parseSuggestions(JSON.stringify([long, '第二条', '第三条']), 1), [long], '按 count 只取 1 条')
  assert.equal(parseSuggestions(JSON.stringify([long]), SUGGEST_COUNT).length, 1)
})

await check('cleanOptimizeText 去空白并剥整段围栏，保留正文换行', () => {
  assert.equal(cleanOptimizeText('  请检查 A\n并运行测试  \r\n'), '请检查 A\n并运行测试')
  assert.equal(cleanOptimizeText('```markdown\n请检查 A\n```'), '请检查 A')
  const inner = '先读 `a.js` 的 ```js 片段\n再加测试'
  assert.equal(cleanOptimizeText(inner), inner)
})

await check('resolveModelFromEvents 读 model/selection 与 request/header，adapterDefaults 省略强度', () => {
  assert.deepEqual(resolveModelFromEvents([
    { seq: 1, type: 'model/selection', data: { provider: 'p1', model: 'm1', reasoningEffort: 'max' } },
    { seq: 2, type: 'request/header', data: { header: { config: { provider: 'p2', model: 'm2', reasoningEffort: 'max' }, adapterDefaults: { reasoningEffort: true } } } },
    { seq: 3, type: 'model/selection', data: { provider: 'p3', model: 'm3' } },
  ]), { provider: 'p3', model: 'm3' })
  assert.deepEqual(resolveModelFromEvents([
    { seq: 1, type: 'request/header', data: { header: { config: { provider: 'p2', model: 'm2', reasoningEffort: 'high' } } } },
  ]), { provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.equal(resolveModelFromEvents([{ seq: 1, type: 'model/selection', data: { provider: '', model: 'm' } }]), null)
})

await check('默认推荐指令含 JSON 输出约束、建议字数、语言习惯与短思考要求', () => {
  const prompt = promptsMod.defaultSuggestPrompt()
  assert.match(prompt, /JSON 字符串数组/)
  assert.ok(prompt.includes(`约 ${SUGGEST_MAX_CHARS_DEFAULT} 个字`), '缺少建议字数')
  assert.match(prompt, /仅供参考/, '字数应为参考性说法')
  assert.match(prompt, /不是硬性限制/, '字数不应写成硬性限制')
  assert.match(prompt, /助手能直接动手完成/, '缺少“助手可执行”约束')
  assert.match(prompt, /重启 DSH/, '缺少“不要建议用户专属操作”的约束')
  assert.match(prompt, /改动文件清单/, '缺少“不要重复界面可见信息”的约束')
  assert.equal(prompt.includes('列出改动文件'), false, '示例不应再鼓励列改动文件')
  assert.match(prompt, /不要调用任何工具/, '缺少“不要调用工具”约束')
  assert.match(prompt, /上面的完整对话/, '默认指令应指向对话前缀而不是摘录')
  assert.match(prompt, /符合用户的语言习惯/, '缺少“符合用户语言习惯”的要求')
  assert.match(prompt, /模仿用户说话/, '缺少“模仿用户说话”的要求')
  assert.match(prompt, /尽可能短的思考/, '缺少“尽可能短的思考”的要求')
  assert.ok(promptsMod.defaultSuggestPrompt(48).includes('约 48 个字'), '建议字数参数未进入默认提示词')
  const single = promptsMod.defaultSuggestPrompt(48, 1)
  assert.match(single, /只给出 1 条/, '单条模式应要求只给 1 条')
  assert.ok(single.includes('约 48 个字'))
  assert.equal(single.includes('彼此不同'), false, '单条模式不应要求彼此不同')
  const message = buildSuggestionInstructionMessage('指令文本')
  assert.deepEqual(message, { role: 'user', content: [{ type: 'text', text: '指令文本' }] })
  assert.equal(Object.hasOwn(message, 'id'), false)
  assert.equal(Object.hasOwn(message, 'source'), false)
})

await check('模式常量：inline 单条 + 1.5 倍字数（默认 32→48，封顶 96）；cards 用设置值', () => {
  assert.equal(DEFAULTS.suggestMode, 'inline')
  assert.equal(constantsMod.suggestCountForMode('inline'), 1)
  assert.equal(constantsMod.suggestCountForMode('cards'), SUGGEST_COUNT)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', 32), 48)
  assert.equal(constantsMod.suggestMaxCharsForMode('cards', 32), 32)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', 16), 24)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', 64), 96)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', SUGGEST_MAX_CHARS_MAX), SUGGEST_MAX_CHARS_MAX * 1.5)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', undefined), 48)
  assert.equal(constantsMod.suggestMaxCharsForMode('inline', 1), 12)
  assert.equal(constantsMod.clampSuggestLimit(150), 96)
  assert.equal(constantsMod.clampSuggestLimit(4), SUGGEST_MAX_CHARS_MIN)
  const long = parseSuggestions(JSON.stringify(['长'.repeat(120)]), 1)
  assert.equal(long.length, 1)
  assert.equal(long[0].length, 120, '解析不截断长建议')
})

await check('buildOptimizeRequest 要求可执行任务结构且不编造', () => {
  const req = buildOptimizeRequest('目前的情况是：相关条目太长了，视效不好')
  assert.match(req.system, /可执行任务/)
  assert.match(req.system, /目标/)
  assert.match(req.system, /期望结果/)
  assert.match(req.system, /不编造/)
  assert.equal(req.messages[0].content[0].text, '目前的情况是：相关条目太长了，视效不好')
})

await check('可编辑提示词：空白回退；promptSummary 暴露默认与生效值', () => {
  assert.equal(buildOptimizeRequest('草稿', '自定义优化提示词').system, '自定义优化提示词')
  assert.equal(buildOptimizeRequest('草稿', '').system, promptsMod.DEFAULT_OPTIMIZE_PROMPT)

  const summary = promptsMod.promptSummary({ suggestPrompt: '自定义推荐', optimizePrompt: '', surgeryPrompt: '   ' })
  assert.equal(summary.maxChars, 8000)
  assert.equal(summary.customized.suggestPrompt, true)
  assert.equal(summary.effective.suggestPrompt, '自定义推荐')
  assert.equal(summary.customized.optimizePrompt, false)
  assert.equal(summary.effective.optimizePrompt, promptsMod.DEFAULT_OPTIMIZE_PROMPT)
  assert.equal(summary.customized.surgeryPrompt, false)
  assert.equal(summary.effective.surgeryPrompt, promptsMod.DEFAULT_SURGERY_PROMPT)
  // 未指定模式 → 默认 inline：只生成 1 条、建议字数 32×1.5=48
  assert.ok(summary.defaults.suggestPrompt.includes('约 48 个字'), 'inline 默认应为 48 字')
  assert.match(summary.defaults.suggestPrompt, /只给出 1 条/)
  const cards = promptsMod.promptSummary({ suggestMode: 'cards' })
  assert.ok(cards.defaults.suggestPrompt.includes(`约 ${SUGGEST_MAX_CHARS_DEFAULT} 个字`))
  assert.match(cards.defaults.suggestPrompt, /给出 3 条/)
  const wide = promptsMod.promptSummary({ suggestMaxChars: 48, suggestMode: 'cards' })
  assert.ok(wide.defaults.suggestPrompt.includes('约 48 个字'))
  assert.ok(wide.effective.suggestPrompt.includes('约 48 个字'))
  const wideInline = promptsMod.promptSummary({ suggestMaxChars: 48 })
  assert.ok(wideInline.defaults.suggestPrompt.includes('约 72 个字'), 'inline 48×1.5=72')
})

await check('collectStream 收集 text-delta 并忽略 reasoning-delta', async () => {
  const { text, finish } = await collectStream(streamOf([
    { type: 'reasoning-delta', index: 0, text: '思考' },
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '你好' },
    { type: 'text-delta', index: 0, text: '世界' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  assert.equal(text, '你好世界')
  assert.equal(finish.kind, 'stop')
})

await check('collectStream 兼容只有 block-end 的适配器', async () => {
  const { text } = await collectStream(streamOf([
    { type: 'block-end', index: 0, block: { type: 'text', text: '完整文本' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  assert.equal(text, '完整文本')
})

await check('collectStream 超长输出报 output-too-long', async () => {
  await assert.rejects(
    collectStream(streamOf([{ type: 'text-delta', index: 0, text: '哈哈' }]), 1),
    (error) => error instanceof AssistError && error.code === 'output-too-long',
  )
})

// ── 2. createLlmAssist ─────────────────────────────────────────────────────
const SAMPLE_TOOL = { name: 'pwsh', description: '运行命令', parameters: { type: 'object', additionalProperties: false } }
const SAMPLE_TOOL_HISTORY = { tools: [], updates: [] }

function makeLiveSession (sessionId, options = {}) {
  const messages = options.messages || [
    { id: 'sys-1', role: 'system', content: [{ type: 'text', text: '系统提示词' }] },
    { id: 'u-1', role: 'user', content: [{ type: 'text', text: '帮我检查一下测试' }] },
    {
      id: 'a-1',
      role: 'assistant',
      content: [{ type: 'text', text: '测试失败在 a.test.js' }],
      source: { kind: 'model', provider: 'sess-prov', model: 'sess-model' },
    },
  ]
  const header = options.header === undefined
    ? { config: { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' }, tools: [SAMPLE_TOOL] }
    : options.header
  const toolHistory = options.toolHistory === undefined ? SAMPLE_TOOL_HISTORY : options.toolHistory
  const appends = []
  return {
    id: sessionId,
    appends,
    deriveMessages: () => messages,
    requestHeader: () => header,
    toolHistory: () => toolHistory,
    append: (...args) => { appends.push(args) },
  }
}

function makeHarness (options = {}) {
  const calls = []
  const settings = { ...DEFAULTS, ...(options.settings || {}) }
  let events = options.events || []
  let reply = options.reply || '["先跑测试","再看日志","提交改动"]'
  let defaultSelection = options.defaultSelection === undefined
    ? { provider: 'default-prov', model: 'default-model' }
    : options.defaultSelection
  const liveSessions = new Map()
  const sessionMode = options.liveSession === undefined ? 'default' : options.liveSession === null ? 'none' : 'custom'
  const liveFor = (sessionId) => {
    if (sessionMode === 'none') return null
    if (sessionMode === 'custom') return options.liveSession
    if (sessionId !== 's-1') return null
    if (!liveSessions.has(sessionId)) liveSessions.set(sessionId, makeLiveSession(sessionId))
    return liveSessions.get(sessionId)
  }
  const llm = options.llm === null
    ? undefined
    : (options.llm || {
        prepareCall: async (config, signal) => {
          calls.push({ stage: 'prepare', config, hasSignal: Boolean(signal) })
          return {
            config: { ...config, maxTokens: 1024 },
            stream: (request) => {
              calls.push({ stage: 'stream', config: config, request })
              return streamWithText(typeof reply === 'function' ? reply() : reply)
            },
          }
        },
      })
  const agentsService = options.agentsService !== undefined
    ? options.agentsService
    : {
        get: (id) => {
          const session = liveFor(id)
          return session ? { session } : undefined
        },
      }
  const sessionsService = options.sessionsService !== undefined
    ? options.sessionsService
    : { get: (id) => liveFor(id) || undefined }
  const assist = createLlmAssist({
    getLlm: () => llm,
    getSettings: () => settings,
    getSessionQuery: () => ({ readSession: async () => ({ events }) }),
    getSessions: () => sessionsService,
    getAgents: () => agentsService,
    getDefaultModel: () => (defaultSelection === null ? undefined : { currentSelection: () => defaultSelection }),
    log: { warn: () => {} },
    timeoutMs: options.timeoutMs,
  })
  return {
    assist,
    calls,
    settings,
    liveSessionFor: liveFor,
    setEvents: (next) => { events = next },
    setReply: (next) => { reply = next },
    setDefault: (next) => { defaultSelection = next },
  }
}

const sampleEvents = [
  { seq: 1, type: 'turn/start', data: { turn: 1 } },
  userEvent(2, '帮我检查一下测试'),
  assistantEvent(3, '测试失败在 a.test.js'),
  { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'stop' } } },
  { seq: 5, type: 'model/selection', data: { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' } },
]

await check('suggest 复用当前会话完整前缀与请求配置，不设 system 也不写会话', async () => {
  const h = makeHarness({ events: sampleEvents, settings: { suggestMode: 'cards' } })
  const result = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.deepEqual(result.suggestions, ['先跑测试', '再看日志', '提交改动'])
  assert.equal(result.turn, 1)
  assert.equal(result.cached, false)
  const session = h.liveSessionFor('s-1')
  assert.equal(h.calls[0].stage, 'prepare')
  assert.deepEqual(h.calls[0].config, { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' })
  const request = h.calls[1].request
  assert.equal(Object.hasOwn(request, 'system'), false, '复用会话前缀时不应另设 system')
  assert.equal(request.messages.length, 4)
  assert.equal(request.messages[0].role, 'system')
  assert.equal(request.messages[0].content[0].text, '系统提示词')
  assert.equal(request.messages[1].content[0].text, '帮我检查一下测试')
  assert.equal(request.messages[2].source.provider, 'sess-prov')
  const instruction = request.messages[3]
  assert.equal(instruction.role, 'user')
  assert.match(instruction.content[0].text, /JSON 字符串数组/)
  assert.match(instruction.content[0].text, /上面的完整对话/)
  assert.equal(Object.hasOwn(instruction, 'id'), false)
  assert.equal(Object.hasOwn(instruction, 'source'), false)
  assert.equal(request.sessionId, 's-1')
  assert.deepEqual(request.tools, session.requestHeader().tools)
  assert.deepEqual(request.toolHistory, session.toolHistory())
  assert.equal(typeof request.signal, 'object')
  assert.equal(session.append === undefined, false)
  assert.equal(session.appends.length, 0, '推荐请求不得写入会话')
})

await check('suggest 按 suggestMaxChars 控制提示词建议字数并区分缓存（解析不截断）', async () => {
  const long = '很长的建议'.repeat(20) // 100 字
  const h = makeHarness({
    events: sampleEvents,
    settings: { suggestMode: 'cards', suggestMaxChars: 16 },
    reply: JSON.stringify([long]),
  })
  const first = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(first.suggestions[0].length, long.length, '解析不做字数截断')
  assert.equal(first.suggestions[0].endsWith('…'), false)
  const streams = h.calls.filter((item) => item.stage === 'stream')
  assert.ok(streams[0].request.messages.at(-1).content[0].text.includes('约 16 个字'))

  h.settings.suggestMaxChars = 48
  const second = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(second.cached, false, '建议字数变化后不能命中旧缓存')
  assert.equal(second.suggestions[0].length, long.length)
  const streamsAfter = h.calls.filter((item) => item.stage === 'stream')
  assert.equal(streamsAfter.length, 2)
  assert.ok(streamsAfter[1].request.messages.at(-1).content[0].text.includes('约 48 个字'))
})

await check('suggest 默认 inline：1 条 + 建议 48 字；切 cards 后 3 条 + 32 字且缓存分键', async () => {
  const long = '很长的建议'.repeat(25) // 125 字
  const h = makeHarness({
    events: sampleEvents,
    reply: JSON.stringify([long, '第二条建议']),
  })
  const first = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(first.suggestions.length, 1, 'inline 只取 1 条')
  assert.equal(first.suggestions[0].length, 125, '长建议原样保留，不截断')
  const firstStream = h.calls.filter((item) => item.stage === 'stream')[0]
  const firstInstruction = firstStream.request.messages.at(-1).content[0].text
  assert.ok(firstInstruction.includes('约 48 个字'), 'inline 提示词应按 48 字建议')
  assert.match(firstInstruction, /只给出 1 条/)

  h.settings.suggestMode = 'cards'
  const second = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(second.cached, false, '模式变化后不能命中旧缓存')
  assert.equal(second.suggestions.length, 2, 'cards 解析 2 条（模型只给了 2 条）')
  assert.equal(second.suggestions[0].length, 125, 'cards 也不截断')
  const secondStream = h.calls.filter((item) => item.stage === 'stream')[1]
  const secondInstruction = secondStream.request.messages.at(-1).content[0].text
  assert.ok(secondInstruction.includes('约 32 个字'))
  assert.match(secondInstruction, /给出 3 条/)
})

await check('自定义提示词：suggest 追加为最后一条 user 指令，optimize 仍用 system', async () => {
  const h = makeHarness({
    events: sampleEvents,
    settings: { suggestPrompt: '自定义推荐提示词', optimizePrompt: '自定义优化提示词' },
  })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  const streamsAfterSuggest = h.calls.filter((item) => item.stage === 'stream')
  assert.equal(Object.hasOwn(streamsAfterSuggest[0].request, 'system'), false)
  assert.equal(streamsAfterSuggest[0].request.messages.at(-1).content[0].text, '自定义推荐提示词')
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  const streams = h.calls.filter((item) => item.stage === 'stream')
  assert.equal(streams[1].request.system, '自定义优化提示词')
})

await check('自定义提示词：推荐缓存按提示词区分，改提示词后重新生成', async () => {
  const h = makeHarness({ events: sampleEvents, settings: { suggestPrompt: '提示词一' } })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  const cached = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(cached.cached, true)
  h.settings.suggestPrompt = '提示词二'
  const fresh = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(fresh.cached, false)
  const streams = h.calls.filter((item) => item.stage === 'stream')
  assert.equal(streams.length, 2)
  assert.equal(streams[1].request.messages.at(-1).content[0].text, '提示词二')
})

await check('suggest 缓存命中不再调用模型；force 强制重算', async () => {
  const h = makeHarness({ events: sampleEvents })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  const cached = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(cached.cached, true)
  assert.equal(h.calls.filter((c) => c.stage === 'stream').length, 1)
  const fresh = await h.assist.suggest({ sessionId: 's-1', force: true })
  assert.equal(fresh.cached, false)
  assert.equal(h.calls.filter((c) => c.stage === 'stream').length, 2)
})

await check('suggest 在会话出现新 turn/end 后缓存失效', async () => {
  const h = makeHarness({ events: sampleEvents })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  h.setEvents([
    ...sampleEvents,
    { seq: 6, type: 'turn/start', data: { turn: 2 } },
    userEvent(7, '下一步'),
    assistantEvent(8, '好'),
    { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'stop' } } },
  ])
  const next = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(next.turn, 2)
  assert.equal(next.cached, false)
})

await check('suggest 空会话不调用模型', async () => {
  const h = makeHarness({ events: [] })
  const result = await h.assist.suggest({ sessionId: 's-empty', force: false })
  assert.deepEqual(result.suggestions, [])
  assert.equal(result.empty, true)
  assert.equal(h.calls.length, 0)
})

await check('suggest 找不到活会话时报 404 session-not-live，不调用模型', async () => {
  const h = makeHarness({ events: sampleEvents, liveSession: null })
  await assert.rejects(h.assist.suggest({ sessionId: 's-1', force: false }),
    (error) => error instanceof AssistError && error.code === 'session-not-live' && error.status === 404)
  assert.equal(h.calls.length, 0)
})

await check('suggest 在 agents 缺该会话时可从活会话存储取 Session', async () => {
  const session = makeLiveSession('s-1')
  const h = makeHarness({
    events: sampleEvents,
    settings: { suggestMode: 'cards' },
    liveSession: session,
    agentsService: { get: () => undefined },
    sessionsService: { get: (id) => (id === 's-1' ? session : undefined) },
  })
  const result = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.equal(result.suggestions.length, 3)
  assert.equal(h.calls.filter((item) => item.stage === 'stream').length, 1)
})

await check('suggest 路由跟随最近一次回答的助手消息，header 切换模型后仍用已回答路由', async () => {
  const session = makeLiveSession('s-1', {
    header: { config: { provider: 'new-prov', model: 'new-model' }, tools: [] },
  })
  const h = makeHarness({ events: sampleEvents, liveSession: session })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.deepEqual(h.calls[0].config, { provider: 'sess-prov', model: 'sess-model' })
})

await check('suggest 行输出也能解析；无效 JSON 不抛崩', async () => {
  const h = makeHarness({ events: sampleEvents, settings: { suggestMode: 'cards' }, reply: '1. 跑测试\n2. 修失败\n3. 提交' })
  const result = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.deepEqual(result.suggestions, ['跑测试', '修失败', '提交'])
})

await check('suggest 返回空结果时报 502 empty-output', async () => {
  const h = makeHarness({ events: sampleEvents, reply: '[]' })
  await assert.rejects(h.assist.suggest({ sessionId: 's-1', force: false }),
    (error) => error instanceof AssistError && error.code === 'empty-output' && error.status === 502)
})

await check('总开关或功能开关关闭时报 409 disabled', async () => {
  const off = makeHarness({ events: sampleEvents, settings: { suggestEnabled: false } })
  await assert.rejects(off.assist.suggest({ sessionId: 's-1', force: false }),
    (error) => error.code === 'disabled' && error.status === 409)
  const master = makeHarness({ events: sampleEvents, settings: { enabled: false } })
  await assert.rejects(master.assist.optimize({ sessionId: 's-1', text: '改一下' }),
    (error) => error.code === 'disabled' && error.status === 409)
  const optOff = makeHarness({ events: sampleEvents, settings: { optimizeEnabled: false } })
  await assert.rejects(optOff.assist.optimize({ sessionId: 's-1', text: '改一下' }),
    (error) => error.code === 'disabled' && error.status === 409)
})

await check('没有 llm 服务时报 503 llm-unavailable', async () => {
  const h = makeHarness({ events: sampleEvents, llm: null })
  await assert.rejects(h.assist.suggest({ sessionId: 's-1', force: false }),
    (error) => error.code === 'llm-unavailable' && error.status === 503)
})

await check('没有会话模型选择时回退部署默认模型', async () => {
  const h = makeHarness({ events: [], reply: '优化后的文本' })
  const result = await h.assist.optimize({ sessionId: 's-none', text: '优化我' })
  assert.equal(result.text, '优化后的文本')
  assert.deepEqual(h.calls[0].config, { provider: 'default-prov', model: 'default-model' })
})

await check('会话选择存在时不走默认模型', async () => {
  const h = makeHarness({ events: sampleEvents })
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  assert.equal(h.calls[0].config.provider, 'sess-prov')
  assert.equal(h.calls[0].config.model, 'sess-model')
})

await check('没有可用模型时报 503 model-unavailable', async () => {
  const h = makeHarness({ events: [], defaultSelection: null })
  await assert.rejects(h.assist.optimize({ sessionId: 's-none', text: '优化我' }),
    (error) => error.code === 'model-unavailable' && error.status === 503)
})

await check('optimize 清理围栏并按草稿原文调用；空文本与超长返回 400', async () => {
  const h = makeHarness({ reply: '```markdown\n请先读配置再运行测试\n```' })
  const result = await h.assist.optimize({ sessionId: 's-1', text: '读配置跑测试' })
  assert.equal(result.text, '请先读配置再运行测试')
  const sent = h.calls[1].request.messages[0].content[0].text
  assert.equal(sent, '读配置跑测试')
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '   ' }),
    (error) => error.code === 'empty-text' && error.status === 400)
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: 'x'.repeat(MAX_OPTIMIZE_CHARS + 1) }),
    (error) => error.code === 'text-too-long' && error.status === 400)
})

await check('模型流 finish=error 时报 502 llm-failed', async () => {
  const h = makeHarness({
    events: sampleEvents,
    llm: {
      prepareCall: async (config) => ({
        config,
        stream: () => streamOf([
          { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: '凭据无效' } } },
        ]),
      }),
    },
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error.code === 'llm-failed' && error.status === 502
      && /sess-prov\/sess-model/.test(error.message) && /凭据无效/.test(error.message))
})

await check('超时报 504 timeout（流被中止）', async () => {
  const h = makeHarness({
    events: sampleEvents,
    timeoutMs: 20,
    llm: {
      prepareCall: async (config, signal) => ({
        config,
        stream: () => ({
          async *[Symbol.asyncIterator] () {
            await new Promise((resolve) => {
              if (signal && signal.aborted) resolve()
              else if (signal) signal.addEventListener('abort', resolve, { once: true })
            })
            yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } }
          },
        }),
      }),
    },
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error.code === 'timeout' && error.status === 504)
})

await check('仅提供 llm.stream（无 prepareCall）也能调用', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: { suggestMode: 'cards' },
    llm: {
      stream: (options) => {
        calls.push(options)
        return streamWithText('["甲","乙","丙"]')
      },
    },
  })
  const result = await h.assist.suggest({ sessionId: 's-1', force: false })
  assert.deepEqual(result.suggestions, ['甲', '乙', '丙'])
  assert.equal(calls[0].provider, 'sess-prov')
  assert.equal(calls[0].model, 'sess-model')
  assert.equal(calls[0].sessionId, 's-1')
  assert.equal(Object.hasOwn(calls[0], 'system'), false)
  assert.equal(calls[0].messages.length, 4)
  assert.equal(calls[0].messages[0].content[0].text, '系统提示词')
  assert.match(calls[0].messages.at(-1).content[0].text, /JSON 字符串数组/)
})

// ---- 指定已配置模型（optimizeModelSource=configured；推荐固定跟随当前会话） ----
function makeConfiguredLlm (calls, options = {}) {
  const providers = options.providers || ['fixed-prov']
  const catalog = options.catalog || { 'fixed-prov': ['fixed-model'] }
  const efforts = options.efforts || ['low', 'high']
  const reply = options.reply === undefined ? '优化结果' : options.reply
  return {
    listProviders: () => providers.map((id) => ({ id, name: id })),
    isModelInCatalog: async (provider, model) => (catalog[provider] || []).includes(model),
    resolveModelInfo: async (provider, model) => ({
      provider,
      id: model,
      name: model,
      reasoning: { efforts: efforts.map((id) => ({ id, name: id })) },
    }),
    prepareCall: async (config, signal) => {
      calls.push({ stage: 'prepare', config, hasSignal: Boolean(signal) })
      return {
        config: { ...config },
        stream: (request) => {
          calls.push({ stage: 'stream', request })
          return streamWithText(typeof reply === 'function' ? reply() : reply)
        },
      }
    },
  }
}

const configuredSettings = {
  optimizeModelSource: 'configured',
  optimizeProvider: 'fixed-prov',
  optimizeModel: 'fixed-model',
}

await check('指定模型：覆盖会话模型，未选推理强度时不带 reasoningEffort', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: configuredSettings,
    llm: makeConfiguredLlm(calls),
  })
  const result = await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  assert.equal(result.text, '优化结果')
  assert.equal(calls.filter((item) => item.stage === 'prepare').length, 1)
  assert.deepEqual(calls[0].config, { provider: 'fixed-prov', model: 'fixed-model' })
})

await check('辅助请求把会话 id 作为 sessionId 传给模型（缺失时生成临时 id）', async () => {
  const h = makeHarness({ events: sampleEvents })
  await h.assist.suggest({ sessionId: 's-1', force: false })
  const streamCall = h.calls.find((item) => item.stage === 'stream')
  assert.equal(streamCall.request.sessionId, 's-1')

  const h2 = makeHarness({ events: sampleEvents })
  await h2.assist.optimize({ text: '优化我' })
  const streamCall2 = h2.calls.find((item) => item.stage === 'stream')
  assert.ok(typeof streamCall2.request.sessionId === 'string' && streamCall2.request.sessionId !== '', '缺少回退 sessionId')
  assert.ok(streamCall2.request.sessionId.startsWith('dsh-comfort-llm-'), '回退 sessionId 需带前缀')
})

await check('指定模型 + 推理强度：配置带上所选 reasoningEffort', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: { ...configuredSettings, optimizeReasoningEffort: 'high' },
    llm: makeConfiguredLlm(calls),
  })
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  assert.deepEqual(calls[0].config, { provider: 'fixed-prov', model: 'fixed-model', reasoningEffort: 'high' })
})

await check('指定模型请求失败时错误详情标明实际 provider/model', async () => {
  const h = makeHarness({
    events: sampleEvents,
    settings: configuredSettings,
    llm: {
      listProviders: () => [{ id: 'fixed-prov', name: 'Fixed' }],
      isModelInCatalog: async () => true,
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'max', name: 'Max' }] } }),
      prepareCall: async (config) => ({
        config,
        stream: () => streamOf([
          { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: '503: upstream unavailable' } } },
        ]),
      }),
    },
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error.code === 'llm-failed' && error.status === 502
      && /fixed-prov\/fixed-model/.test(error.message) && /503: upstream unavailable/.test(error.message))
})

await check('指定模型提供方不在目录中：报 configured-model-unavailable 且不调用模型', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: configuredSettings,
    llm: makeConfiguredLlm(calls, { providers: ['other-prov'], catalog: { 'fixed-prov': ['fixed-model'] } }),
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error instanceof AssistError && error.code === 'configured-model-unavailable' && error.status === 503)
  assert.equal(calls.length, 0)
})

await check('推荐忽略残留的 suggest 模型设置，始终使用当前会话路由', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: {
      suggestMode: 'cards',
      suggestModelSource: 'configured',
      suggestProvider: 'fixed-prov',
      suggestModel: 'fixed-model',
    },
    llm: makeConfiguredLlm(calls, { reply: '["先跑测试","再看日志"]' }),
  })
  const result = await h.assist.suggest({ sessionId: 's-1', force: true })
  assert.deepEqual(result.suggestions, ['先跑测试', '再看日志'])
  const prepare = calls.find((item) => item.stage === 'prepare')
  assert.equal(prepare.config.provider, 'sess-prov')
  assert.equal(prepare.config.model, 'sess-model')
})

await check('指定模型的推理强度不受支持：报 configured-model-unavailable 且不调用模型', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: { ...configuredSettings, optimizeReasoningEffort: 'max' },
    llm: makeConfiguredLlm(calls, { efforts: ['low', 'high'] }),
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error.code === 'configured-model-unavailable' && error.status === 503)
  assert.equal(calls.length, 0)
})

await check('指定模式但 provider/model 未填：报 configured-model-unavailable 且不调用模型', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: { optimizeModelSource: 'configured', optimizeProvider: '', optimizeModel: '' },
    llm: makeConfiguredLlm(calls),
  })
  await assert.rejects(h.assist.optimize({ sessionId: 's-1', text: '优化我' }),
    (error) => error.code === 'configured-model-unavailable' && error.status === 503)
  assert.equal(calls.length, 0)
})

await check('会话模式忽略残留的指定模型字段', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: { ...configuredSettings, optimizeModelSource: 'session' },
    llm: makeConfiguredLlm(calls, { providers: ['sess-prov'], catalog: { 'sess-prov': ['sess-model'] } }),
  })
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  assert.deepEqual(calls[0].config, { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' })
})

await check('宿主缺少目录校验方法时仍按指定模型调用（兼容旧宿主）', async () => {
  const h = makeHarness({ events: sampleEvents, settings: configuredSettings })
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  const prepare = h.calls.find((item) => item.stage === 'prepare')
  assert.deepEqual(prepare.config, { provider: 'fixed-prov', model: 'fixed-model' })
})

await check('推荐固定跟随当前会话，优化独立配置互不影响', async () => {
  const calls = []
  const h = makeHarness({
    events: sampleEvents,
    settings: {
      suggestModelSource: 'configured',
      suggestProvider: 'fixed-prov',
      suggestModel: 'fixed-model',
      optimizeModelSource: 'session',
    },
    llm: makeConfiguredLlm(calls, { reply: '["先跑测试","再看日志"]' }),
  })
  await h.assist.suggest({ sessionId: 's-1', force: true })
  await h.assist.optimize({ sessionId: 's-1', text: '优化我' })
  const prepares = calls.filter((item) => item.stage === 'prepare')
  assert.deepEqual(prepares[0].config, { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' })
  assert.deepEqual(prepares[1].config, { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' })

  const calls2 = []
  const h2 = makeHarness({
    events: sampleEvents,
    settings: {
      optimizeModelSource: 'configured',
      optimizeProvider: 'fixed-prov',
      optimizeModel: 'fixed-model',
    },
    llm: makeConfiguredLlm(calls2, { reply: '["先跑测试"]' }),
  })
  await h2.assist.suggest({ sessionId: 's-1', force: true })
  await h2.assist.optimize({ sessionId: 's-1', text: '优化我' })
  const prepares2 = calls2.filter((item) => item.stage === 'prepare')
  assert.deepEqual(prepares2[0].config, { provider: 'sess-prov', model: 'sess-model', reasoningEffort: 'high' })
  assert.deepEqual(prepares2[1].config, { provider: 'fixed-prov', model: 'fixed-model' })
})

// ── 3. 路由 ────────────────────────────────────────────────────────────────
function makeRes () {
  const headers = {}
  let body = ''
  return {
    status: null,
    headers,
    writeHead (status, extra) {
      this.status = status
      Object.assign(headers, extra || {})
    },
    end (chunk) { if (typeof chunk === 'string') body += chunk },
    get body () { return body },
  }
}

async function callRoute (routes, path, method, body, headers = {}) {
  const route = routes.find((item) => item.path === path)
  assert.ok(route, `缺少路由 ${path}`)
  const req = {
    method,
    url: path,
    headers: { host: 'localhost:1', ...headers },
  }
  if (method === 'POST') {
    req[Symbol.asyncIterator] = async function * () {
      if (body !== undefined && body !== null) yield Buffer.from(String(body))
    }
  }
  const res = makeRes()
  await route.handler(req, res)
  let json = null
  try { json = res.body ? JSON.parse(res.body) : null } catch { /* 非 JSON */ }
  return { status: res.status, json, headers: res.headers }
}

const routes = createLlmRoutes({
  getSettings: () => DEFAULTS,
  setSettings: () => {},
  persist: () => true,
  summary: () => ({}),
  assist: {
    suggest: async ({ sessionId, force }) => {
      if (sessionId === 's-off') throw new AssistError('disabled', '功能已关闭', 409)
      if (sessionId === 's-nolive') throw new AssistError('session-not-live', '没有活会话', 404)
      return { suggestions: force ? ['新建议'] : ['建议一', '建议二'], turn: 3, cached: !force }
    },
    optimize: async ({ text }) => {
      if (text === 'boom') throw new AssistError('llm-failed', '模型挂了', 502)
      return { text: `优化：${text}` }
    },
  },
  log: { info: () => {}, warn: () => {} },
})

await check('POST suggest 缺 sessionId 返回 400', async () => {
  const res = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({}))
  assert.equal(res.status, 400)
  assert.equal(res.json.ok, false)
  assert.equal(res.json.reason, 'missing-session')
})

await check('POST suggest 返回 suggestions，并把 force 透传', async () => {
  const res = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({ sessionId: 's-1' }))
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.suggestions, ['建议一', '建议二'])
  assert.equal(res.json.turn, 3)
  assert.equal(res.json.cached, true)
  const forced = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({ sessionId: 's-1', force: true }))
  assert.deepEqual(forced.json.suggestions, ['新建议'])
})

await check('POST suggest 映射 AssistError 状态与机器码', async () => {
  const res = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({ sessionId: 's-off' }))
  assert.equal(res.status, 409)
  assert.equal(res.json.reason, 'disabled')
  const gone = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({ sessionId: 's-nolive' }))
  assert.equal(gone.status, 404)
  assert.equal(gone.json.reason, 'session-not-live')
})

await check('GET suggest / optimize 返回 405', async () => {
  assert.equal((await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'GET')).status, 405)
  assert.equal((await callRoute(routes, '/api/dsh-comfort/llm/optimize', 'GET')).status, 405)
})

await check('POST optimize 校验 text 类型并返回结果', async () => {
  const bad = await callRoute(routes, '/api/dsh-comfort/llm/optimize', 'POST', JSON.stringify({ sessionId: 's-1' }))
  assert.equal(bad.status, 400)
  assert.equal(bad.json.reason, 'bad-request')
  const ok = await callRoute(routes, '/api/dsh-comfort/llm/optimize', 'POST', JSON.stringify({ sessionId: 's-1', text: '原文' }))
  assert.equal(ok.status, 200)
  assert.equal(ok.json.text, '优化：原文')
  const failed = await callRoute(routes, '/api/dsh-comfort/llm/optimize', 'POST', JSON.stringify({ sessionId: 's-1', text: 'boom' }))
  assert.equal(failed.status, 502)
  assert.equal(failed.json.reason, 'llm-failed')
})

await check('POST suggest 拒绝跨站 Origin（403）', async () => {
  const res = await callRoute(routes, '/api/dsh-comfort/llm/suggest', 'POST',
    JSON.stringify({ sessionId: 's-1' }), { origin: 'https://evil.example' })
  assert.equal(res.status, 403)
  assert.equal(res.json.reason, 'cross-origin')
})

await check('没有 assist 能力时两条路由返回 503', async () => {
  const bare = createLlmRoutes({
    getSettings: () => DEFAULTS,
    setSettings: () => {},
    persist: () => true,
    summary: () => ({}),
    log: { info: () => {}, warn: () => {} },
  })
  const a = await callRoute(bare, '/api/dsh-comfort/llm/suggest', 'POST', JSON.stringify({ sessionId: 's-1' }))
  assert.equal(a.status, 503)
  assert.equal(a.json.reason, 'assist-unavailable')
  const b = await callRoute(bare, '/api/dsh-comfort/llm/optimize', 'POST', JSON.stringify({ sessionId: 's-1', text: 'x' }))
  assert.equal(b.status, 503)
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
