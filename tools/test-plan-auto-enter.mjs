/**
 * 自动进入 Plan 模式（enter_plan_mode）的离线测试：
 * 开放轮次投影、工具 schema 契约、权限/冲突拒绝、已开启幂等、结果渲染与子入口接线。
 *
 * 运行：node tools/test-plan-auto-enter.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

const {
  PLAN_AUTO_ENTER_TOOL_NAME,
  PLAN_AUTO_ENTER_TURN_PROJECTION,
  createEnterPlanModeTool,
  executePlanAutoEnter,
  renderPlanAutoEnterResult,
} = await import(pathToFileURL(join(ROOT, 'src', 'plan-auto-enter.js')).href)
const entry = await import(pathToFileURL(join(ROOT, 'plan-auto-enter.js')).href)
const settingsMod = await import(pathToFileURL(join(ROOT, 'src', 'settings.js')).href)
const planPromptMod = await import(pathToFileURL(join(ROOT, 'src', 'plan-prompt.js')).href)
const { VERSION } = await import(pathToFileURL(join(ROOT, 'src', 'constants.js')).href)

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

/** 递归确认返回值是 lossless JSON（不能有 undefined 键）。 */
function assertLossless (value, path = 'value') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} 不是有限数字`)
    return
  }
  assert.equal(typeof value, 'object', `${path} 不是 JSON 值`)
  assert.equal(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype, true, `${path} 不是普通对象`)
  for (const [key, child] of Object.entries(value)) {
    assert.notEqual(child, undefined, `${path}.${key} 是 undefined`)
    assertLossless(child, `${path}.${key}`)
  }
}

function makeAgent (overrides = {}) {
  const session = { header: { origin: undefined }, ...(overrides.session || {}) }
  return { id: 'agent-1', status: 'running', session, ...overrides, ...(overrides.session ? { session } : {}) }
}

function makeAgents (agent, options = {}) {
  return {
    get: (id) => (id === agent.id ? (Object.hasOwn(options, 'live') ? options.live : agent) : undefined),
    currentInitiator: () => (Object.hasOwn(options, 'initiator') ? options.initiator : agent),
  }
}

function makePlanMode (options = {}) {
  const calls = []
  let state = { ...(options.before || { active: false }) }
  return {
    calls,
    get () {
      if (options.getError) throw new Error(options.getError)
      return { ...state }
    },
    set (agent, active) {
      calls.push({ agent, active })
      if (options.setError) throw new Error(options.setError)
      if (options.after) state = { ...options.after }
      return options.outcome ?? 'queued'
    },
  }
}

function makeCase (overrides = {}) {
  const agent = overrides.agent ?? makeAgent()
  const agents = overrides.agents ?? makeAgents(agent)
  const planMode = overrides.planMode ?? makePlanMode()
  const deps = {
    getAgents: () => agents,
    getGoals: overrides.getGoals ?? (() => ({ get: () => undefined })),
    planMode,
    turnOf: overrides.turnOf ?? (() => ({ directHuman: true, goalMessage: false })),
  }
  const exec = Object.hasOwn(overrides, 'exec') ? overrides.exec : { agent }
  return { agent, agents, planMode, deps, exec }
}

await check('开放轮次投影折叠用户 / goal 消息并在轮次边界重置', () => {
  const def = PLAN_AUTO_ENTER_TURN_PROJECTION
  assert.equal(def.key, 'dshComfortPlanAutoEnterTurn')
  assert.equal(def.stateVersion, 1)
  assert.equal(def.init(), null)
  assert.equal(def.stateSchema.parse(null), null)
  assert.throws(() => def.stateSchema.parse({ directHuman: 1, goalMessage: false }), /turn state/)
  assert.throws(() => def.stateSchema.parse({ directHuman: false }), /turn state/)

  const start = { type: 'turn/start', data: {} }
  const end = { type: 'turn/end', data: {} }
  const user = (kind) => ({ type: 'user/message', data: { source: { kind } } })
  assert.equal(def.apply(null, user('user')), null)
  const state0 = def.apply(null, start)
  assert.deepEqual(state0, { directHuman: false, goalMessage: false })
  const state1 = def.apply(state0, user('user'))
  assert.deepEqual(state1, { directHuman: true, goalMessage: false })
  assert.equal(def.apply(state1, user('user')), state1)
  const state2 = def.apply(state1, user('goal'))
  assert.deepEqual(state2, { directHuman: true, goalMessage: true })
  assert.equal(def.apply(state2, user('goal')), state2)
  assert.equal(def.apply(state2, user('plugin:other')), state2)
  assert.equal(def.apply(state2, end), null)
  assert.deepEqual(def.apply(state2, start), { directHuman: false, goalMessage: false })
})

await check('工具定义满足契约：无必填参数、generic 卡片、结构化输出', () => {
  const def = createEnterPlanModeTool({})
  assert.equal(def.name, PLAN_AUTO_ENTER_TOOL_NAME)
  assert.equal(def.name, 'enter_plan_mode')
  assert.equal(def.host, 'independent')
  assert.equal(def.parameters.type, 'object')
  assert.equal(def.parameters.additionalProperties, false)
  assert.deepEqual(def.parameters.properties, {})
  assert.deepEqual(def.parameters.required, [])
  assert.equal(def.output.schema.additionalProperties, false)
  assert.ok(def.output.schema.properties.result.enum.includes('queued'))
  assert.ok(def.output.schema.properties.result.enum.includes('already'))
  assert.ok(def.output.schema.properties.result.enum.includes('rejected'))
  const view = def.presentCall()
  assert.equal(view.card, 'generic')
  assert.equal(view.title, 'Enter plan mode')
  assert.equal(typeof def.presentResult, 'function')
  const result = def.presentResult({}, { content: [{ type: 'text', text: 'x' }] })
  assert.equal(result.card, 'generic')
  assert.equal(result.title, 'Enter plan mode')
})

await check('设置开关关闭时工具调用被拒绝（disabled）', async () => {
  const def = createEnterPlanModeTool({ isEnabled: () => false })
  const result = await def.execute({}, {})
  assert.deepEqual(result, {
    ok: false,
    result: 'rejected',
    reason: 'disabled',
    error: 'enter_plan_mode is disabled in dsh-comfort settings.',
  })
  assertLossless(result)
  assert.match(def.output.render({}, result)[0].text, /disabled/)
})

await check('成功调用：进入 queued，只 set 一次并提示下一步生效', async () => {
  const planMode = makePlanMode({ outcome: 'queued', after: { active: false, pending: true } })
  const c = makeCase({ planMode })
  const result = await executePlanAutoEnter(c.exec, c.deps)
  assert.deepEqual(result, { ok: true, result: 'queued', active: false, pending: true })
  assert.equal(planMode.calls.length, 1)
  assert.equal(planMode.calls[0].agent, c.agent)
  assert.equal(planMode.calls[0].active, true)
  assertLossless(result)
  const text = renderPlanAutoEnterResult(result)
  assert.match(text, /queued/)
  assert.match(text, /next step/)
})

await check('已 active 或 pending：返回 already，不重复 set', async () => {
  const activeCase = makeCase({ planMode: makePlanMode({ before: { active: true } }) })
  const activeResult = await executePlanAutoEnter(activeCase.exec, activeCase.deps)
  assert.deepEqual(activeResult, { ok: true, result: 'already', active: true, pending: false })
  assert.equal(activeCase.planMode.calls.length, 0)
  assert.match(renderPlanAutoEnterResult(activeResult), /already active/)

  const pendingCase = makeCase({ planMode: makePlanMode({ before: { active: false, pending: true } }) })
  const pendingResult = await executePlanAutoEnter(pendingCase.exec, pendingCase.deps)
  assert.deepEqual(pendingResult, { ok: true, result: 'already', active: false, pending: true })
  assert.equal(pendingCase.planMode.calls.length, 0)
  assert.match(renderPlanAutoEnterResult(pendingResult), /already pending/)
  assert.match(renderPlanAutoEnterResult(pendingResult), /next step/)
})

await check('拒绝：缺少调用 agent 或不在活跃 driver', async () => {
  const noAgent = await executePlanAutoEnter({}, makeCase().deps)
  assert.equal(noAgent.ok, false)
  assert.equal(noAgent.reason, 'agent-required')

  const agent = makeAgent()
  const other = makeAgent({ id: 'agent-2' })
  const stale = makeCase({ agent, agents: makeAgents(agent, { live: other }) })
  assert.equal((await executePlanAutoEnter(stale.exec, stale.deps)).reason, 'driver-required')
  const idleAgent = makeAgent({ status: 'idle' })
  const idle = makeCase({ agent: idleAgent, agents: makeAgents(idleAgent) })
  assert.equal((await executePlanAutoEnter(idle.exec, idle.deps)).reason, 'driver-required')
  const wrongDriver = makeCase({ agent, agents: makeAgents(agent, { initiator: other }) })
  assert.equal((await executePlanAutoEnter(wrongDriver.exec, wrongDriver.deps)).reason, 'driver-required')
  assert.equal(wrongDriver.planMode.calls.length, 0)
})

await check('拒绝：subagent 来源', async () => {
  const agent = makeAgent({ session: { header: { origin: 'subagent' } } })
  const c = makeCase({ agent, agents: makeAgents(agent) })
  const result = await executePlanAutoEnter(c.exec, c.deps)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'subagent-not-allowed')
  assert.equal(c.planMode.calls.length, 0)
})

await check('拒绝：无开放轮次、非人类轮次、Goal Round', async () => {
  const noTurn = makeCase({ turnOf: () => null })
  assert.equal((await executePlanAutoEnter(noTurn.exec, noTurn.deps)).reason, 'no-open-turn')
  const nonHuman = makeCase({ turnOf: () => ({ directHuman: false, goalMessage: false }) })
  assert.equal((await executePlanAutoEnter(nonHuman.exec, nonHuman.deps)).reason, 'direct-human-required')
  const goalRound = makeCase({ turnOf: () => ({ directHuman: true, goalMessage: true }) })
  assert.equal((await executePlanAutoEnter(goalRound.exec, goalRound.deps)).reason, 'goal-round-not-allowed')
  const goalOnly = makeCase({ turnOf: () => ({ directHuman: false, goalMessage: true }) })
  assert.equal((await executePlanAutoEnter(goalOnly.exec, goalOnly.deps)).reason, 'goal-round-not-allowed')
  assert.equal(goalRound.planMode.calls.length, 0)
})

await check('拒绝 active goal；paused goal 与无 goals 服务仍可进入', async () => {
  const activeCase = makeCase({ getGoals: () => ({ get: () => ({ phase: 'active' }) }) })
  const activeResult = await executePlanAutoEnter(activeCase.exec, activeCase.deps)
  assert.equal(activeResult.ok, false)
  assert.equal(activeResult.reason, 'active-goal-not-allowed')
  assert.equal(activeCase.planMode.calls.length, 0)

  const pausedCase = makeCase({ getGoals: () => ({ get: () => ({ phase: 'paused' }) }) })
  const pausedResult = await executePlanAutoEnter(pausedCase.exec, pausedCase.deps)
  assert.equal(pausedResult.ok, true)
  assert.equal(pausedResult.result, 'queued')
  assert.equal(pausedCase.planMode.calls.length, 1)

  const missing = makeCase({ getGoals: () => undefined })
  assert.equal((await executePlanAutoEnter(missing.exec, missing.deps)).result, 'queued')
  const threw = makeCase({ getGoals: () => ({ get: () => { throw new Error('goal unavailable') } }) })
  assert.equal((await executePlanAutoEnter(threw.exec, threw.deps)).reason, 'goal-state-unavailable')
})

await check('Plan 服务缺失或异常时返回结构化拒绝', async () => {
  const missing = makeCase()
  missing.deps.planMode = undefined
  assert.equal((await executePlanAutoEnter(missing.exec, missing.deps)).reason, 'plan-mode-unavailable')
  const getFail = makeCase({ planMode: makePlanMode({ getError: 'read failed' }) })
  const getResult = await executePlanAutoEnter(getFail.exec, getFail.deps)
  assert.equal(getResult.reason, 'plan-state-unavailable')
  assert.match(getResult.error, /read failed/)
  const setFail = makeCase({ planMode: makePlanMode({ setError: 'write failed' }) })
  const setResult = await executePlanAutoEnter(setFail.exec, setFail.deps)
  assert.equal(setResult.reason, 'plan-mode-set-failed')
  assert.match(setResult.error, /write failed/)
  const weird = makeCase({ planMode: makePlanMode({ outcome: 'mystery' }) })
  assert.equal((await executePlanAutoEnter(weird.exec, weird.deps)).reason, 'plan-mode-set-failed')
})

await check('committed / cancelled 结果透传并读取 set 后状态', async () => {
  const committed = makeCase({ planMode: makePlanMode({ outcome: 'committed', after: { active: true } }) })
  const committedResult = await executePlanAutoEnter(committed.exec, committed.deps)
  assert.deepEqual(committedResult, { ok: true, result: 'committed', active: true, pending: false })
  const cancelled = makeCase({ planMode: makePlanMode({ outcome: 'cancelled', before: { active: false }, after: { active: true } }) })
  const cancelledResult = await executePlanAutoEnter(cancelled.exec, cancelled.deps)
  assert.equal(cancelledResult.result, 'cancelled')
  assert.equal(cancelledResult.active, true)
  assert.match(renderPlanAutoEnterResult(cancelledResult), /cancelled/)
})

await check('所有结果都是 lossless JSON 且渲染可读', async () => {
  const samples = [
    { ok: true, result: 'queued', active: false, pending: true },
    { ok: true, result: 'already', active: true, pending: false },
    { ok: false, result: 'rejected', reason: 'agent-required', error: 'no agent' },
  ]
  for (const sample of samples) {
    assertLossless(sample)
    assert.equal(typeof renderPlanAutoEnterResult(sample), 'string')
    assert.ok(renderPlanAutoEnterResult(sample).length > 0)
  }
})

await check('计划模式提示词：默认值、摘要与自定义覆盖', () => {
  const {
    DEFAULT_PLAN_AUTO_ENTER_PROMPT,
    effectivePlanPrompt,
    planPromptSummary,
  } = planPromptMod
  assert.ok(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('enter_plan_mode'))
  assert.ok(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('返工成本高'))
  assert.ok(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('不进入'))
  assert.equal(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('exit_plan_mode'), false, '默认提示词不应包含进入后的计划写法')
  assert.equal(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('Plan模式行动指南'), false, '默认提示词不应包含本机工程化指南')
  assert.equal(DEFAULT_PLAN_AUTO_ENTER_PROMPT.includes('5 个及以上文件'), false, '默认提示词不应保留旧的文件数阈值')
  assert.equal(effectivePlanPrompt({}), DEFAULT_PLAN_AUTO_ENTER_PROMPT)
  assert.equal(effectivePlanPrompt({ planAutoEnterPrompt: '自定义触发规则' }), '自定义触发规则')
  const custom = planPromptSummary({ planAutoEnterPrompt: '自定义触发规则' })
  assert.equal(custom.default, DEFAULT_PLAN_AUTO_ENTER_PROMPT)
  assert.equal(custom.effective, '自定义触发规则')
  assert.equal(custom.customized, true)
  assert.equal(custom.maxChars, planPromptMod.PLAN_PROMPT_MAX_CHARS)
  const plain = planPromptSummary({})
  assert.equal(plain.effective, DEFAULT_PLAN_AUTO_ENTER_PROMPT)
  assert.equal(plain.customized, false)
})

await check('子入口模块与 package.json exports 接线', async () => {
  assert.equal(entry.inject.includes('tools'), true)
  assert.equal(entry.inject.includes('planMode'), true)
  assert.equal(entry.inject.includes('agents'), true)
  assert.equal(entry.inject.includes('sessionProjections'), true)
  assert.equal(entry.inject.includes('systemPrompt'), true)
  assert.equal(typeof entry.apply, 'function')
  assert.equal(PKG.version, VERSION)
  assert.equal(PKG.exports['./plan-auto-enter'], './plan-auto-enter.js')
  assert.equal(PKG.files.includes('plan-auto-enter.js'), true)

  const previousHome = process.env.DSH_HOME
  const tempHome = mkdtempSync(join(tmpdir(), 'dsh-comfort-plan-'))
  const effects = []
  let registered = null
  let activeTool = null
  let registerCount = 0
  let disposedProjection = 0
  let disposedTool = 0
  let promptContext = null
  let disposedContext = 0
  try {
    process.env.DSH_HOME = tempHome
    writeFileSync(join(tempHome, 'dsh-comfort.json'), JSON.stringify({ enabled: true, planAutoEnterEnabled: true }))
    const ctx = {
      logger: () => ({ info () {}, warn () {} }),
      sessionProjections: {
        register: async (definition) => {
          assert.equal(definition.key, 'dshComfortPlanAutoEnterTurn')
          return {
            stateOf: () => ({ directHuman: true, goalMessage: false }),
            dispose: async () => { disposedProjection++ },
          }
        },
      },
      tools: {
        register: (definition) => {
          registered = definition
          activeTool = definition
          registerCount++
          return () => {
            if (activeTool === definition) activeTool = null
            disposedTool++
          }
        },
      },
      agents: { get: () => undefined },
      planMode: { get: () => ({ active: false }), set: () => 'queued' },
      get: (name) => (name === 'goals' ? { get: () => undefined } : undefined),
      systemPrompt: {
        context: (options) => {
          promptContext = options
          return () => { disposedContext++ }
        },
      },
      effect: (fn, name) => {
        const disposer = fn()
        effects.push({ name, disposer })
        return disposer
      },
    }
    await entry.apply(ctx)
    assert.equal(registered && registered.name, 'enter_plan_mode')
    assert.equal(activeTool && activeTool.name, 'enter_plan_mode')
    assert.equal(effects.length, 3)
    assert.ok(effects.some((e) => e.name === 'dsh-comfort-plan-auto-enter-projection'))
    assert.ok(effects.some((e) => e.name === 'dsh-comfort-plan-auto-enter-tool'))
    assert.ok(effects.some((e) => e.name === 'dsh-comfort-plan-auto-enter-context'))
    assert.equal(promptContext.name, planPromptMod.PLAN_PROMPT_CONTEXT_NAME)
    assert.equal(promptContext.order, planPromptMod.PLAN_PROMPT_CONTEXT_ORDER)
    assert.equal(promptContext.interpolate, false)
    assert.equal(promptContext.text(), planPromptMod.DEFAULT_PLAN_AUTO_ENTER_PROMPT)

    settingsMod.notifySettingsChanged({ enabled: true, planAutoEnterEnabled: false })
    assert.equal(activeTool, null, '关闭开关后应注销 enter_plan_mode')
    assert.equal(disposedTool, 1)
    assert.ok(promptContext.text().includes('自动进入计划模式当前已关闭'), '关闭自动进入时仍应保留计划习惯并提示工具已关闭')
    settingsMod.notifySettingsChanged({ enabled: true, planAutoEnterEnabled: true, planAutoEnterPrompt: '自定义触发规则' })
    assert.equal(activeTool && activeTool.name, 'enter_plan_mode', '重新开启后应注册 enter_plan_mode')
    assert.equal(registerCount, 2)
    assert.equal(promptContext.text(), '自定义触发规则', '提示词应随设置热更新')
    settingsMod.notifySettingsChanged({ enabled: false, planAutoEnterEnabled: true, planAutoEnterPrompt: '自定义触发规则' })
    assert.equal(activeTool, null, '页面总开关关闭也应注销')
    assert.equal(promptContext.text(), '', '页面总开关关闭时不应注入计划提示词')
    settingsMod.notifySettingsChanged({ enabled: true, planAutoEnterEnabled: true, planAutoEnterPrompt: '自定义触发规则' })
    assert.equal(registerCount, 3)
    assert.equal(promptContext.text(), '自定义触发规则')

    for (const effect of effects) {
      if (typeof effect.disposer === 'function') await effect.disposer()
    }
    assert.equal(disposedProjection, 1)
    assert.equal(disposedTool, 3)
    assert.equal(disposedContext, 1)
    assert.equal(activeTool, null)
    settingsMod.notifySettingsChanged({ enabled: true, planAutoEnterEnabled: true })
    assert.equal(registerCount, 3, '清理后不应再收到设置广播')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(tempHome, { recursive: true, force: true })
  }
})

await check('计划侧栏自动打开守卫：仅开关开启时拦截自动打开，手动点击放行', async () => {
  const previousWindow = globalThis.window
  const windowListeners = new Map()
  let loaded = null
  globalThis.window = {
    __ModuleLoader__: { load: (mod) => { loaded = mod } },
    addEventListener: (type, fn) => { windowListeners.set(type, fn) },
    removeEventListener: (type, fn) => { if (windowListeners.get(type) === fn) windowListeners.delete(type) },
  }
  try {
    await import(`${pathToFileURL(join(ROOT, 'client.plan-sidebar.js')).href}?t=${Date.now()}`)
    assert.ok(loaded, '守卫 chunk 未调用 __ModuleLoader__.load')
    assert.equal(loaded.chunk, 'client.plan-sidebar.js')
    const guard = loaded.factory(() => ({}))
    assert.equal(guard.isPlanResourceAddress('dsh-resource://plan/s/c'), true)
    assert.equal(guard.isPlanResourceAddress('dsh-resource://plan-review/s/r'), true)
    assert.equal(guard.isPlanResourceAddress('dsh-resource://other/x'), false)

    const opened = []
    const sidebar = { openResource: (address, options) => { opened.push({ address, options }) } }
    const original = sidebar.openResource
    const settings = { planSuppressSidebarOpen: true }
    let injectedCleanup = null
    const ctx = {
      inject: (deps, cb) => {
        assert.deepEqual(deps, ['sidebarRight'])
        injectedCleanup = cb({ sidebarRight: sidebar })
        return () => { if (typeof injectedCleanup === 'function') injectedCleanup() }
      },
    }
    const dispose = guard.mount(ctx, {
      setting: (key, fallback) => key in settings ? settings[key] : fallback,
    })
    assert.notEqual(sidebar.openResource, original, '未接管 sidebarRight.openResource')

    // 开关开启：没有用户点击时的计划自动打开被拦截
    sidebar.openResource('dsh-resource://plan/s/c', { auto: true })
    assert.equal(opened.length, 0)

    // 用户点击（捕获阶段标记）后的计划打开放行
    const onClick = windowListeners.get('click')
    assert.equal(typeof onClick, 'function')
    onClick()
    sidebar.openResource('dsh-resource://plan/s/c', { manual: true })
    assert.equal(opened.length, 1)
    assert.deepEqual(opened[0], { address: 'dsh-resource://plan/s/c', options: { manual: true } })
    await Promise.resolve()
    sidebar.openResource('dsh-resource://plan-review/s/r', { auto: true })
    assert.equal(opened.length, 1, '手动点击标记应在当前事件后清除')

    // 非计划资源不受开关影响
    sidebar.openResource('dsh-resource://other/x', {})
    assert.equal(opened.length, 2)

    // 开关关闭：自动打开原样放行
    settings.planSuppressSidebarOpen = false
    sidebar.openResource('dsh-resource://plan/s/c', { auto: true })
    assert.equal(opened.length, 3)

    // 清理后恢复原方法与事件监听
    dispose()
    assert.equal(sidebar.openResource, original)
    assert.equal(windowListeners.has('click'), false)
    if (typeof injectedCleanup === 'function') injectedCleanup()
    settings.planSuppressSidebarOpen = true
    sidebar.openResource('dsh-resource://plan/s/c', { auto: true })
    assert.equal(opened.length, 4)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

if (failures.length > 0) {
  console.log(`\n${failures.length} 项失败：${failures.join('；')}`)
  process.exit(1)
}
console.log(`\n${passed} 项自动进入 Plan 模式断言通过`)
