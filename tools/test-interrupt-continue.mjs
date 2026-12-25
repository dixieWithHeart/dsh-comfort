/**
 * 中断继续的离线测试：错误判定、退避、计数、重置、上限、定时器与注入消息契约。
 *
 * 定时器全部注入假实现：不等待真实延迟，也不在测试里留下悬挂定时器。
 *
 * 运行：node tools/test-interrupt-continue.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const { CONTINUE_SOURCE_KIND, createInterruptContinue } =
  await import(pathToFileURL(join(ROOT, 'src', 'interrupt-continue.js')).href)
const {
  normalizeErrorCodes,
  collectErrorCodes,
  isRetryableError,
  isNeverContinueError,
  evaluateError,
  NEVER_CONTINUE_CODES,
  SLOW_RETRY_CODES,
  failureCodeLabel,
  formatFailureCode,
  retryDelayMs,
  MAX_CUSTOM_ERROR_CODES,
} = await import(pathToFileURL(join(ROOT, 'src', 'interrupt-policy.js')).href)
const { DEFAULTS, FEATURES, featureState, STRING_LIMITS, NUMBER_LIMITS, STRING_CHOICES, VERSION } =
  await import(pathToFileURL(join(ROOT, 'src', 'constants.js')).href)
const { sanitize, resolveOptions } = await import(pathToFileURL(join(ROOT, 'src', 'settings.js')).href)
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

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

/** 假定时器：记录回调与延迟，由测试手动 flush。 */
function makeClock () {
  let nextId = 1
  const timers = new Map()
  const schedule = (fn, ms) => {
    const id = nextId++
    timers.set(id, { fn, ms })
    return { id, unref () {} }
  }
  const cancel = (handle) => { if (handle) timers.delete(handle.id) }
  const flush = () => {
    const entries = [...timers.values()]
    timers.clear()
    for (const entry of entries) entry.fn()
  }
  return {
    schedule,
    cancel,
    flush,
    pending: () => timers.size,
    delays: () => [...timers.values()].map((entry) => entry.ms),
  }
}

function makeHarness (overrides = {}) {
  const clock = makeClock()
  const sent = []
  const settings = {
    enabled: true,
    continueEnabled: true,
    continueMaxRetries: 3,
    continueFilterMode: 'whitelist',
    continueWhitelist: DEFAULTS.continueWhitelist,
    continueBlacklist: DEFAULTS.continueBlacklist,
    continueMaxTokens: true,
    continueMessage: 'continue',
    ...overrides.settings,
  }
  const agents = {
    get: (id) => (id === 's1'
      ? { followup: (msg) => sent.push(msg) }
      : undefined),
  }
  const handlers = {}
  const ctx = { on: (name, fn) => { handlers[name] = fn } }
  const ic = createInterruptContinue({
    getAgents: () => agents,
    getSettings: () => settings,
    schedule: clock.schedule,
    cancel: clock.cancel,
    random: overrides.random || (() => 0.5),
    log: {},
  })
  ic.wire(ctx)
  const fire = (sessionId, event) => handlers['session/event']({ id: sessionId }, event)
  const turnEnd = (reason, sessionId = 's1') => fire(sessionId, { type: 'turn/end', data: reason === undefined ? {} : { reason } })
  const userMessage = (source, sessionId = 's1') => fire(sessionId, { type: 'user/message', data: { source } })
  return { ic, clock, sent, settings, agents, fire, turnEnd, userMessage, handlers }
}

await check('RATE_LIMIT 回合失败后计数并调度 continue', () => {
  const { ic, clock, sent, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(ic.state().retryCount, 1)
  assert.equal(clock.pending(), 1)
  assert.equal(sent.length, 0)
  clock.flush()
  assert.equal(sent.length, 1)
  assert.equal(ic.state().retryCount, 1)
  assert.equal(ic.state().pending, false)
})

await check('注入消息带 id / role / producer-owned source（踩坑 50 契约）', () => {
  const { clock, sent, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'TIMEOUT' } })
  clock.flush()
  const msg = sent[0]
  assert.equal(typeof msg.id, 'string')
  assert.ok(msg.id.length > 0)
  assert.equal(msg.role, 'user')
  assert.equal(msg.source.kind, CONTINUE_SOURCE_KIND)
  assert.equal(msg.source.kind, 'plugin:dsh-comfort')
  assert.deepEqual(msg.content, [{ type: 'text', text: 'continue' }])
})

await check('连续失败达到上限后不再调度', () => {
  const { ic, clock, sent, turnEnd } = makeHarness()
  const fail = () => { turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } }); clock.flush() }
  fail(); fail(); fail()
  assert.equal(sent.length, 3)
  assert.equal(ic.state().retryCount, 3)
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 0)
  clock.flush()
  assert.equal(sent.length, 3)
})

await check('正常完成回合重置计数', () => {
  const { ic, clock, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  clock.flush()
  assert.equal(ic.state().retryCount, 1)
  turnEnd(undefined)
  assert.equal(ic.state().retryCount, 0)
})

await check('用户手动消息重置所有会话计数并取消待发 continue', () => {
  const { ic, clock, sent, turnEnd, userMessage, handlers } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'EMPTY_RESPONSE' } }, 's1')
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } }, 's2')
  assert.equal(clock.pending(), 2)
  userMessage({ kind: 'user' }, 's1')
  assert.equal(ic.state().retryCount, 0)
  // s1 的待发定时器被取消；s2 的仍在
  assert.equal(clock.pending(), 1)
  clock.flush()
  assert.equal(sent.length, 0)
  assert.equal(handlers['session/event'] instanceof Function, true)
})

await check('本插件发出的 continue 不触发重置', () => {
  const { ic, clock, turnEnd, userMessage } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  clock.flush()
  userMessage({ kind: CONTINUE_SOURCE_KIND })
  assert.equal(ic.state().retryCount, 1)
})

await check('max-tokens 回合也续跑', () => {
  const { clock, sent, turnEnd } = makeHarness()
  turnEnd({ kind: 'max-tokens' })
  assert.equal(clock.pending(), 1)
  clock.flush()
  assert.equal(sent.length, 1)
})

await check('max-tokens 开关关闭时不续跑并重置计数', () => {
  const { ic, clock, turnEnd, settings } = makeHarness()
  settings.continueMaxTokens = false
  turnEnd({ kind: 'max-tokens' })
  assert.equal(clock.pending(), 0)
  assert.equal(ic.state().retryCount, 0)
})

await check('aborted 重置计数并取消待发；不可重试错误不续跑、计数保持', () => {
  const { ic, clock, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 1)
  turnEnd({ kind: 'aborted' })
  assert.equal(ic.state().retryCount, 0)
  assert.equal(clock.pending(), 0)

  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  clock.flush()
  assert.equal(ic.state().retryCount, 1)
  turnEnd({ kind: 'error', error: { code: 'INVALID_CREDENTIAL' } })
  assert.equal(clock.pending(), 0)
  assert.equal(ic.state().retryCount, 1)
})

await check('非续跑错误会取消同会话残留待发且不回退计数', () => {
  const { ic, clock, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'TIMEOUT' } })
  clock.flush()
  assert.equal(ic.state().retryCount, 1)
  turnEnd({ kind: 'error', error: { code: 'SERVER' } })
  assert.equal(clock.pending(), 1, '可续跑错误应生成待发定时器')
  turnEnd({ kind: 'error', error: { code: 'INVALID_CREDENTIAL' } })
  assert.equal(clock.pending(), 0, '非续跑错误应取消待发')
  assert.equal(ic.state().retryCount, 2, '取消待发不应回退已计数次数')
})

await check('总开关或功能开关关闭时不续跑', () => {
  const a = makeHarness({ settings: { continueEnabled: false } })
  a.turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(a.clock.pending(), 0)
  assert.equal(a.ic.state().retryCount, 0)

  const b = makeHarness({ settings: { enabled: false } })
  b.turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(b.clock.pending(), 0)
})

await check('设置修改立即生效（上限与开关现读）', () => {
  const { ic, clock, turnEnd, settings } = makeHarness()
  settings.continueMaxRetries = 1
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  clock.flush()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 0)
  assert.equal(ic.state().maxRetries, 1)
  settings.continueEnabled = false
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 0)
})

await check('延迟窗口内关闭开关：取消发送并回退计数', () => {
  const { ic, clock, sent, turnEnd, settings } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(ic.state().retryCount, 1)
  settings.continueEnabled = false
  clock.flush()
  assert.equal(sent.length, 0)
  assert.equal(ic.state().retryCount, 0)
  assert.equal(ic.state().last.result, 'skipped')
})

await check('同一会话重复失败只保留一个待发定时器', () => {
  const { ic, clock, sent, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 1)
  assert.equal(ic.state().retryCount, 2)
  clock.flush()
  assert.equal(sent.length, 1)
  assert.equal(ic.state().last.attempt, 2)
})

await check('会话销毁清理该会话的定时器与计数', () => {
  const { ic, clock, turnEnd, handlers } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 1)
  handlers['session/disposed']({ id: 's1' })
  assert.equal(clock.pending(), 0)
  assert.equal(ic.state().retryCount, 0)
})

await check('close 清理全部定时器', () => {
  const { ic, clock, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } }, 's1')
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } }, 's2')
  assert.equal(clock.pending(), 2)
  ic.close()
  assert.equal(clock.pending(), 0)
})

await check('close 后事件不再调度新定时器', () => {
  const { ic, clock, turnEnd } = makeHarness()
  ic.close()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.equal(clock.pending(), 0)
  assert.equal(ic.state().retryCount, 0)
})

await check('continueMessage 设置决定续跑文本', () => {
  const h = makeHarness({ settings: { continueMessage: '继续' } })
  h.turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  h.clock.flush()
  assert.deepEqual(h.sent[0].content, [{ type: 'text', text: '继续' }])
})

await check('找不到 agent 时静默跳过并回退计数', () => {
  const { ic, clock, sent, turnEnd } = makeHarness()
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } }, 'no-such-session')
  assert.equal(ic.state().retryCount, 1)
  clock.flush()
  assert.equal(sent.length, 0)
  assert.equal(ic.state().retryCount, 0)
  assert.equal(ic.state().last.result, 'skipped')
})

await check('followup 抛错时回退计数并记录失败', () => {
  const { ic, clock, agents, turnEnd } = makeHarness()
  agents.get = () => ({ followup: () => { throw new Error('boom') } })
  turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  clock.flush()
  assert.equal(ic.state().retryCount, 0)
  assert.equal(ic.state().last.result, 'failed')
})

await check('退避：限流 / 配额指数退避，其余快速重试', () => {
  const z = () => 0
  assert.equal(retryDelayMs({ retryCount: 1, slow: true, random: z }), 2000)
  assert.equal(retryDelayMs({ retryCount: 2, slow: true, random: z }), 4000)
  assert.equal(retryDelayMs({ retryCount: 3, slow: true, random: z }), 8000)
  assert.equal(retryDelayMs({ retryCount: 4, slow: true, random: z }), 16000)
  assert.equal(retryDelayMs({ retryCount: 5, slow: true, random: z }), 30000)
  assert.equal(retryDelayMs({ retryCount: 8, slow: true, random: z }), 30000)
  assert.equal(retryDelayMs({ retryCount: 1, slow: false, random: z }), 1000)
  assert.equal(retryDelayMs({ retryCount: 1, slow: false, random: () => 1 }), 2000)
})

await check('退避接入：RATE_LIMIT 走慢速，EMPTY_RESPONSE / max-tokens / 普通自定义码走快速', () => {
  const h = makeHarness({
    random: () => 0,
    settings: { continueMaxRetries: 10, continueWhitelist: `${DEFAULTS.continueWhitelist}, custom_code` },
  })
  h.turnEnd({ kind: 'error', error: { code: 'RATE_LIMIT' } })
  assert.deepEqual(h.clock.delays(), [2000])
  h.clock.flush()
  h.turnEnd({ kind: 'error', error: { code: 'EMPTY_RESPONSE' } })
  assert.deepEqual(h.clock.delays(), [1000])
  h.clock.flush()
  h.turnEnd({ kind: 'max-tokens' })
  assert.deepEqual(h.clock.delays(), [1000])
  h.clock.flush()
  h.turnEnd({ kind: 'error', error: { code: 'CUSTOM', message: 'custom_code' } })
  assert.deepEqual(h.clock.delays(), [1000])
})

await check('自定义错误码退避：含 rate / quota 的自定义码算慢速', () => {
  const h = makeHarness({
    random: () => 0,
    settings: { continueMaxRetries: 10, continueWhitelist: `${DEFAULTS.continueWhitelist}, rate_pressure` },
  })
  h.turnEnd({ kind: 'error', error: { code: 'CUSTOM', message: 'rate_pressure' } })
  assert.deepEqual(h.clock.delays(), [2000])
  h.clock.flush()
  h.turnEnd({ kind: 'error', error: { code: 'CUSTOM', message: 'rate_pressure' } })
  assert.deepEqual(h.clock.delays(), [4000])
})

await check('自定义错误码递归匹配 cause 里的文本', () => {
  assert.equal(isRetryableError({ code: 'RATE_LIMIT' }, DEFAULTS.continueWhitelist), true)
  assert.equal(isRetryableError({ code: 'RATE_LIMIT' }, ''), false)
  assert.equal(isRetryableError({ code: 'NOPE' }, 'nope'), true)
  assert.equal(isRetryableError({ code: 'NOPE', cause: { message: 'Service Temporarily Unavailable' } }, 'temporarily unavailable'), true)
  assert.equal(isRetryableError({ code: 'NOPE', message: 'other' }, 'nothing-matches'), false)
  assert.equal(isRetryableError(null, 'x'), false)
})

await check('内置错误码递归查 cause 链上的 code', () => {
  assert.equal(isRetryableError({ code: 'X', cause: { code: 'RATE_LIMIT' } }, DEFAULTS.continueWhitelist), true)
  assert.equal(isRetryableError({ cause: { cause: { code: 'QUOTA' } } }, 'QUOTA'), true)
  assert.equal(isRetryableError({ cause: { cause: { code: 'AUTH' } } }, 'AUTH'), false)
  assert.deepEqual([...collectErrorCodes({ code: 'A', cause: { code: 'B' } })], ['A', 'B'])
})

await check('normalizeErrorCodes 逗号/换行切分、不按空格切、去重', () => {
  assert.deepEqual(normalizeErrorCodes('A, b\nc'), ['a', 'b', 'c'])
  assert.deepEqual(normalizeErrorCodes('A，b'), ['a', 'b'])
  assert.deepEqual(normalizeErrorCodes('service temporarily unavailable'), ['service temporarily unavailable'])
  assert.deepEqual(normalizeErrorCodes('x, X, x'), ['x'])
  assert.equal(normalizeErrorCodes(Array.from({ length: 80 }, (_, i) => `c${i}`)).length, MAX_CUSTOM_ERROR_CODES)
  assert.deepEqual(normalizeErrorCodes(''), [])
})

await check('最近一次续跑记录', () => {
  const h = makeHarness()
  assert.equal(h.ic.state().last, null)
  h.turnEnd({ kind: 'error', error: { code: 'TIMEOUT' } })
  h.clock.flush()
  const last = h.ic.state().last
  assert.equal(last.result, 'sent')
  assert.equal(last.code, 'TIMEOUT')
  assert.equal(last.codeLabel, '超时')
  assert.equal(last.attempt, 1)
  assert.equal(last.maxRetries, 3)
  assert.equal(typeof last.at, 'number')
})

await check('字符串与布尔配置键有类型与长度校验', () => {
  assert.equal(STRING_LIMITS.continueWhitelist > 0, true)
  assert.equal(STRING_LIMITS.continueBlacklist > 0, true)
  assert.deepEqual(STRING_CHOICES.continueFilterMode, ['whitelist', 'blacklist'])
  assert.equal(NUMBER_LIMITS.continueMaxRetries.min, 1)
  const base = { ...DEFAULTS }
  const lists = sanitize({
    continueFilterMode: 'blacklist',
    continueWhitelist: 'a,b',
    continueBlacklist: 'quota',
    continueMaxRetries: 5,
  }, base)
  assert.equal(lists.continueFilterMode, 'blacklist')
  assert.equal(lists.continueWhitelist, 'a,b')
  assert.equal(lists.continueBlacklist, 'quota')
  assert.equal(lists.continueMaxRetries, 5)
  assert.equal(sanitize({ continueFilterMode: 'bogus' }, base).continueFilterMode, 'whitelist')
  assert.equal(sanitize({ continueWhitelist: 123 }, base).continueWhitelist, DEFAULTS.continueWhitelist)
  assert.equal(sanitize({ continueBlacklist: 123 }, base).continueBlacklist, DEFAULTS.continueBlacklist)
  assert.equal(
    sanitize({ continueWhitelist: 'x'.repeat(STRING_LIMITS.continueWhitelist + 1) }, base).continueWhitelist,
    DEFAULTS.continueWhitelist,
  )
  assert.equal(
    sanitize({ continueBlacklist: 'x'.repeat(STRING_LIMITS.continueBlacklist + 1) }, base).continueBlacklist,
    DEFAULTS.continueBlacklist,
  )
  assert.equal(sanitize({ continueMaxRetries: 999 }, base).continueMaxRetries, 20)
  assert.equal(sanitize({ continueMaxTokens: false }, base).continueMaxTokens, false)
  assert.equal(sanitize({ continueMaxTokens: 'no' }, base).continueMaxTokens, true)
  assert.throws(() => resolveOptions({ continueFilterMode: 'bogus' }), /must be one of/)
  assert.throws(() => resolveOptions({ continueWhitelist: 123 }), /must be a string/)
  assert.throws(() => resolveOptions({ continueBlacklist: 123 }), /must be a string/)
  assert.throws(() => resolveOptions({ continueMessage: 'x'.repeat(201) }), /at most 200/)
  assert.throws(() => resolveOptions({ continueMaxRetries: 0 }), /integer 1\.\.100/)
  assert.throws(() => resolveOptions({ continueMaxTokens: 'yes' }), /must be a boolean/)
})

await check('默认白名单只续跑临时故障，余额/配额不足默认不续跑', () => {
  for (const code of ['TIMEOUT', 'RATE_LIMIT', 'SERVER', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED']) {
    const outcome = evaluateError({ code }, DEFAULTS)
    assert.equal(outcome.retryable, true, `${code} 应续跑`)
    assert.equal(outcome.mode, 'whitelist')
  }
  for (const code of [
    'QUOTA', 'ACCOUNT_QUOTA', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE',
    'AUTH', 'INVALID_CREDENTIAL', 'CONTEXT_WINDOW_EXCEEDED', 'UNKNOWN', 'PI_AI_ERROR',
  ]) {
    assert.equal(evaluateError({ code }, DEFAULTS).retryable, false, `${code} 不应续跑`)
  }
  const withQuota = { ...DEFAULTS, continueWhitelist: `${DEFAULTS.continueWhitelist}, QUOTA` }
  assert.equal(evaluateError({ code: 'QUOTA' }, withQuota).retryable, true)
  assert.equal(evaluateError({ code: 'QUOTA' }, withQuota).slow, true)
})

await check('不可恢复错误在白名单/黑名单下都永不续跑', () => {
  assert.ok(NEVER_CONTINUE_CODES.has('REGISTRATION_DISPOSED'))
  const blacklistAll = { ...DEFAULTS, continueFilterMode: 'blacklist', continueBlacklist: '' }
  for (const code of [
    'ABORTED', 'AUTH', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID',
    'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'CONTEXT_WINDOW_EXCEEDED',
    'INVALID_REQUEST', 'CONTENT_REFUSED', 'REGISTRATION_DISPOSED',
  ]) {
    assert.equal(isNeverContinueError({ code }), true, `${code} 应判为不可恢复`)
    assert.equal(evaluateError({ code }, DEFAULTS).retryable, false, `${code} 白名单不应续跑`)
    assert.equal(evaluateError({ code }, blacklistAll).retryable, false, `${code} 黑名单不应续跑`)
    assert.equal(isRetryableError({ code }, code), false, `${code} 即使显式列入白名单也不应续跑`)
  }
  assert.equal(isNeverContinueError({ code: 'X', cause: { code: 'AUTH' } }), true)
})

await check('黑名单模式：名单外的可恢复错误续跑，名单内与不可恢复错误不续跑', () => {
  const settings = { ...DEFAULTS, continueFilterMode: 'blacklist' }
  assert.equal(evaluateError({ code: 'TIMEOUT' }, settings).retryable, true)
  assert.equal(evaluateError({ code: 'CUSTOM_FOO' }, settings).retryable, true)
  assert.equal(evaluateError({ code: 'TIMEOUT' }, settings).slow, true)
  assert.equal(evaluateError({ code: 'CUSTOM_FOO' }, settings).slow, false)
  for (const code of ['QUOTA', 'ACCOUNT_QUOTA', 'UNKNOWN', 'PI_AI_ERROR']) {
    assert.equal(evaluateError({ code }, settings).retryable, false, `${code} 在黑名单内`)
  }
  const customBlacklist = { ...settings, continueBlacklist: 'RATE_LIMIT' }
  assert.equal(evaluateError({ code: 'RATE_LIMIT' }, customBlacklist).retryable, false)
  assert.equal(evaluateError({ code: 'CUSTOM_FOO' }, customBlacklist).retryable, true)
  assert.equal(evaluateError({ code: 'timeout' }, { ...DEFAULTS, continueWhitelist: 'TIMEOUT' }).retryable, true)
  assert.equal(evaluateError({ code: 'X', cause: { code: 'QUOTA' } }, settings).retryable, false)
})

await check('黑名单模式接入续跑与退避', () => {
  const h = makeHarness({ random: () => 0, settings: { continueFilterMode: 'blacklist' } })
  h.turnEnd({ kind: 'error', error: { code: 'QUOTA' } })
  assert.equal(h.clock.pending(), 0)
  h.turnEnd({ kind: 'error', error: { code: 'CUSTOM_FOO' } })
  assert.equal(h.clock.pending(), 1)
  assert.deepEqual(h.clock.delays(), [1000])
  h.clock.flush()
  assert.equal(h.sent.length, 1)
  h.turnEnd({ kind: 'error', error: { code: 'TIMEOUT' } })
  assert.deepEqual(h.clock.delays(), [4000])
})

await check('慢速退避错误码覆盖超时/服务器/网络/流中断/限流/配额', () => {
  for (const code of ['TIMEOUT', 'RATE_LIMIT', 'SERVER', 'TRANSPORT', 'STREAM_CLOSED', 'QUOTA', 'ACCOUNT_QUOTA']) {
    assert.ok(SLOW_RETRY_CODES.has(code), `${code} 应在慢速集合`)
    const outcome = evaluateError({ code }, { ...DEFAULTS, continueWhitelist: code })
    assert.equal(outcome.retryable, true)
    assert.equal(outcome.slow, true, `${code} 应走慢速退避`)
  }
  assert.equal(evaluateError({ code: 'EMPTY_RESPONSE' }, DEFAULTS).slow, false)
})

await check('错误码中文标签与 DSH 文案对齐', () => {
  assert.equal(failureCodeLabel('TIMEOUT'), '超时')
  assert.equal(failureCodeLabel('rate_limit'), '请求限流')
  assert.equal(failureCodeLabel('QUOTA'), '配额已用尽')
  assert.equal(failureCodeLabel('max-tokens'), '输出达到长度上限')
  assert.equal(failureCodeLabel('CUSTOM_FOO'), '')
  assert.equal(formatFailureCode('TIMEOUT'), '超时（TIMEOUT）')
  assert.equal(formatFailureCode('CUSTOM_FOO'), 'CUSTOM_FOO')
})

await check('功能注册表与版本', async () => {
  assert.ok(FEATURES.some((f) => f.id === 'interrupt-continue' && f.settingsKey === 'continueEnabled'))
  assert.equal(featureState({ enabled: true, continueEnabled: true })['interrupt-continue'], true)
  assert.equal(featureState({ enabled: false, continueEnabled: true })['interrupt-continue'], false)
  assert.equal(VERSION, PKG.version)
})

if (failures.length > 0) {
  console.log(`\n${failures.length} 项失败：${failures.join('；')}`)
  process.exit(1)
}
console.log(`\n${passed} 项中断继续断言通过`)
