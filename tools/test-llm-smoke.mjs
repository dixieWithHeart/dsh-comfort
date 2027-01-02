/**
 * LLM 体验优化并入 dsh-comfort 后的结构 / 迁移 / 路由 / 装配冒烟测试（离线）。
 * 运行：node tools/test-llm-smoke.mjs（工作目录为本插件根）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const load = (name) => import(pathToFileURL(join(ROOT, name)).href)

const constants = await load('src/constants.js')
const llmConstants = await load('src/llm/constants.js')
const settingsMod = await load('src/settings.js')
const promptsMod = await load('src/llm/prompts.js')
const { createSettingsRoutes } = await load('src/routes-settings.js')
const { createLlmRoutes } = await load('src/llm/routes.js')
const { apply, inject } = await load('index.js')

const {
  VERSION,
  DEFAULTS,
  SETTINGS_FILENAME,
  MAX_BODY_BYTES,
} = constants
const {
  FEATURES,
  SURGERY_TOOLS,
  SURGERY_SOURCE_KIND,
  LEGACY_LLM_SETTINGS_FILENAME,
  LEGACY_MODEL_KEY_MAP,
  MAX_PROMPT_CHARS,
  MAX_SURGERY_SEGMENTS,
  MAX_SURGERY_SUMMARY_CHARS,
  MAX_SURGERY_IMPACT_CHARS,
  featureState,
} = llmConstants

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

const silentLog = { info: () => {}, warn: () => {} }

function makeRes () {
  return {
    status: 0,
    headers: {},
    body: '',
    headersSent: false,
    writeHead (status, headers) { this.status = status; this.headers = headers || {}; this.headersSent = true },
    end (body) { if (body !== undefined) this.body += String(body) },
  }
}

async function callRoute (routes, pathname, method = 'GET', body = undefined, headers = {}) {
  const route = routes.find((item) => item.path === pathname)
  if (!route) throw new Error('route not found: ' + pathname)
  const req = {
    method,
    url: pathname,
    headers: { host: 'localhost:1', ...headers },
    async * [Symbol.asyncIterator] () {
      if (body !== undefined && body !== null) yield Buffer.from(String(body))
    },
  }
  const res = makeRes()
  await route.handler(req, res)
  let json = null
  try { json = res.body ? JSON.parse(res.body) : null } catch { /* 忽略非 JSON */ }
  return { status: res.status, json, headers: res.headers }
}

await check('合并后的 package.json / locale / patch / docs 清单一致', () => {
  const pkg = JSON.parse(fs.readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-comfort')
  assert.equal(pkg.version, VERSION)
  for (const file of ['client.js', 'client.llm.js', 'client.llm-assist.js', 'docs', 'plan-auto-enter.js']) {
    assert.ok(pkg.files.includes(file), `files 缺 ${file}`)
  }
  assert.ok(fs.existsSync(join(ROOT, 'docs', 'surgery-operations.md')), '缺少跨会话手术操作文档')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.dsh.engines.dsh === '>=0.2.2-rc.5')
  assert.ok(Array.isArray(pkg.dsh.client.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
  const patch = fs.readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.ok(patch.includes('id: dsh-comfort'))
  assert.ok(patch.includes("name: 'dsh-comfort'"))
  assert.ok(patch.includes('llmEnabled: true'))
  assert.ok(patch.includes('surgeryTrigger: user-only'))
  for (const lang of ['zh', 'en']) {
    const dict = JSON.parse(fs.readFileSync(join(ROOT, 'locale', lang + '.json'), 'utf8'))
    assert.ok(dict.meta && typeof dict.meta.title === 'string' && dict.meta.title.length > 0)
    assert.ok(typeof dict.meta.description === 'string' && dict.meta.description.length > 0)
  }
})

await check('设置白名单、枚举与 fail-loud 校验（合并 schema）', () => {
  const base = { ...DEFAULTS }
  assert.equal(settingsMod.sanitize({ surgeryTrigger: 'bogus' }, base).surgeryTrigger, 'user-only')
  assert.equal(settingsMod.sanitize({ surgeryTrigger: 'proactive' }, base).surgeryTrigger, 'proactive')
  assert.equal(settingsMod.sanitize({ llmEnabled: 'yes', unknownKey: 1 }, base).llmEnabled, true)
  assert.equal(settingsMod.sanitize({ llmEnabled: false }, base).llmEnabled, false)
  assert.equal(settingsMod.sanitize({ suggestPrompt: '自定义推荐' }, base).suggestPrompt, '自定义推荐')
  assert.equal(settingsMod.sanitize({ optimizePrompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }, base).optimizePrompt, '')
  assert.equal(settingsMod.sanitize({ surgeryPrompt: '' }, { ...base, surgeryPrompt: '旧值' }).surgeryPrompt, '', '空串是合法的恢复默认')
  assert.equal(settingsMod.sanitize({ suggestMaxChars: 48 }, base).suggestMaxChars, 48)
  assert.equal(settingsMod.sanitize({ suggestMaxChars: 999 }, base).suggestMaxChars, base.suggestMaxChars)
  assert.equal(settingsMod.sanitize({ suggestMaxChars: 1 }, base).suggestMaxChars, base.suggestMaxChars)
  assert.equal(settingsMod.sanitize({ suggestMaxChars: '32' }, base).suggestMaxChars, base.suggestMaxChars)
  assert.equal(settingsMod.sanitize({ suggestMode: 'cards' }, base).suggestMode, 'cards')
  assert.equal(settingsMod.sanitize({ suggestMode: 'inline' }, base).suggestMode, 'inline')
  assert.equal(settingsMod.sanitize({ suggestMode: 'bogus' }, base).suggestMode, base.suggestMode)
  assert.equal(settingsMod.resolveOptions({ suggestMode: 'cards' }).suggestMode, 'cards')
  assert.throws(() => settingsMod.resolveOptions({ suggestMode: 'bogus' }), /must be one of/)
  assert.throws(() => settingsMod.resolveOptions({ surgeryTrigger: 'bogus' }), /must be one of/)
  assert.throws(() => settingsMod.resolveOptions({ llmEnabled: 'yes' }), /must be a boolean/)
  assert.throws(() => settingsMod.resolveOptions({ enabled: 'yes' }), /must be a boolean/)
  assert.throws(() => settingsMod.resolveOptions({ optimizeModelSource: 'bogus' }), /must be one of/)
  assert.equal(
    Object.hasOwn(settingsMod.resolveOptions({ suggestModelSource: 'configured' }), 'suggestModelSource'),
    false,
    '推荐模型键已移除，应被忽略',
  )
  assert.equal(Object.hasOwn(settingsMod.resolveOptions({ suggestProvider: 'p' }), 'suggestProvider'), false)
  assert.equal(settingsMod.resolveOptions({ optimizeModel: 'm' }).optimizeModel, 'm')
  assert.throws(() => settingsMod.resolveOptions({ suggestMaxChars: 999 }), /must be an integer/)
  assert.equal(settingsMod.resolveOptions({ suggestMaxChars: 48 }).suggestMaxChars, 48)
  assert.throws(() => settingsMod.resolveOptions({ suggestPrompt: 1 }), /must be a string/)
  assert.throws(() => settingsMod.resolveOptions({ optimizePrompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }), /must be a string of at most/)
  assert.equal(settingsMod.resolveOptions({ surgeryTrigger: 'proactive' }).surgeryTrigger, 'proactive')
  assert.equal(settingsMod.resolveOptions({ surgeryPrompt: '自定义自压缩' }).surgeryPrompt, '自定义自压缩')
  assert.ok(MAX_BODY_BYTES > MAX_PROMPT_CHARS, 'POST 体上限需能容纳单条最长提示词')
  assert.ok(
    MAX_BODY_BYTES >= MAX_SURGERY_SEGMENTS * (MAX_SURGERY_SUMMARY_CHARS + MAX_SURGERY_IMPACT_CHARS) + 4096,
    'POST 体上限需能容纳满批 apply 的摘要与 impact',
  )
})

await check('LLM 客户端 chunk：单设置页标签分区 + 优化卡片内含模型配置', () => {
  const mainSrc = fs.readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(mainSrc.includes("require.async('./client.llm.js')"), '主客户端未加载 LLM chunk')
  assert.ok(mainSrc.includes("'tab.surgery'") && mainSrc.includes("'tab.llm'"), '主客户端缺内部标签文案')
  for (const key of ['feature.rewind.title', 'feature.turnChanges.title', 'feature.workspaceOrder.title', 'feature.openNative.title']) {
    assert.ok(mainSrc.includes(`'${key}'`), `主客户端缺拆分详情页标题键 ${key}`)
  }
  assert.ok(!mainSrc.includes('h(TabBar,') && mainSrc.includes("pagePanel('llm'") && mainSrc.includes("pagePanel('surgery'"), '主客户端缺 LLM / 自压缩详情面板或仍残留标签栏')
  assert.ok(mainSrc.includes("h(llmPanel.Component, { view: 'surgery' })") && mainSrc.includes("h(llmPanel.Component, { view: 'llm' })"), '主客户端未按视图拆分 LLM 面板')
  assert.equal(mainSrc.includes("tab === 'llm' ?"), false, 'LLM 面板仍按条件渲染，未常驻')
  const src = fs.readFileSync(join(ROOT, 'client.llm.js'), 'utf8')
  for (const needle of [
    'optimizeModelSource',
    'OPTIMIZE_MODEL_KEYS',
    'data-comfort-model-group',
    'optimizeModelSection',
    'feature.optimize.modelTitle',
    "promptEditor('optimizePrompt'",
    'llmEnabled',
    "require.async('./client.llm-assist.js')",
  ]) {
    assert.ok(src.includes(needle), `client.llm.js 缺少 ${needle}`)
  }
  for (const removed of [
    'llmModelCard',
    'assist-llm-model',
    'assist.llm.cardTitle',
    'assist.llm.cardDesc',
    'assist.llm.group.suggest',
    'assist.llm.group.optimize',
    'assist.llm.group.surgery',
    'suggestModelGroup',
    'surgeryModelGroup',
    'MODEL_CONFIG_FEATURES',
  ]) {
    assert.equal(src.includes(removed), false, `client.llm.js 仍保留独立模型卡片残留：${removed}`)
  }
  for (const removed of ['suggestModelSource', 'suggestProvider', 'suggestReasoningEffort', 'suggestModel:']) {
    assert.equal(src.includes(removed), false, `client.llm.js 仍引用已移除的推荐模型键 ${removed}`)
  }
  for (const legacy of ['assistModelSource', 'assistProvider', 'assistModel', 'assistReasoningEffort']) {
    assert.equal(src.includes(legacy), false, `client.llm.js 仍引用旧共用键 ${legacy}`)
  }
  const optimizeCard = src.indexOf("key: 'optimize',")
  const modelSection = src.indexOf('optimizeModelSection,', optimizeCard)
  const promptEditor = src.indexOf("promptEditor('optimizePrompt'", optimizeCard)
  assert.ok(optimizeCard !== -1 && modelSection > optimizeCard && promptEditor > modelSection,
    '优化卡片应依次包含开关、模型配置与提示词编辑区')
  assert.ok(src.includes("id: 'dsh-comfort'") && src.includes("chunk: 'client.llm.js'"))
  const assist = fs.readFileSync(join(ROOT, 'client.llm-assist.js'), 'utf8')
  assert.ok(assist.includes("const API = '/api/dsh-comfort/llm'"))
  assert.ok(assist.includes("id: 'dsh-comfort'") && assist.includes("chunk: 'client.llm-assist.js'"))
})

await check('旧 dsh-comfort-by-llm.json 迁移到 dsh-comfort.json（llmEnabled 重命名）', () => {
  const previous = process.env.DSH_HOME
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfort-llm-migrate-'))
  try {
    process.env.DSH_HOME = tempHome
    const ownFile = join(tempHome, SETTINGS_FILENAME)
    const legacyFile = join(tempHome, LEGACY_LLM_SETTINGS_FILENAME)
    fs.writeFileSync(ownFile, JSON.stringify({ enabled: true, rewindEnabled: true, findEnabled: false }, null, 2))
    const legacy = {
      enabled: false,
      suggestEnabled: false,
      suggestAuto: false,
      suggestMaxChars: 48,
      optimizeEnabled: true,
      optimizeModelSource: 'configured',
      optimizeProvider: 'opencode-go',
      optimizeModel: 'deepseek-v4.1-flash',
      optimizeReasoningEffort: 'high',
      surgeryEnabled: true,
      surgeryTrigger: 'proactive',
      suggestPrompt: '自定义推荐提示词',
      optimizePrompt: '',
      surgeryPrompt: '',
    }
    fs.writeFileSync(legacyFile, JSON.stringify(legacy, null, 2))
    const loaded = settingsMod.loadSettings(silentLog, { ...DEFAULTS })
    assert.equal(loaded.enabled, true, '基础总开关不能被旧 LLM 的 enabled 覆盖')
    assert.equal(loaded.rewindEnabled, true)
    assert.equal('findEnabled' in loaded, false, '已移除的查找设置键应在迁移时被清理')
    assert.equal(loaded.llmEnabled, false, '旧 LLM enabled 应改名为 llmEnabled 迁移')
    assert.equal(loaded.suggestEnabled, false)
    assert.equal(loaded.suggestAuto, false)
    assert.equal(loaded.suggestMaxChars, 48)
    assert.equal(loaded.optimizeModelSource, 'configured')
    assert.equal(loaded.optimizeProvider, 'opencode-go')
    assert.equal(loaded.optimizeModel, 'deepseek-v4.1-flash')
    assert.equal(loaded.optimizeReasoningEffort, 'high')
    assert.equal(loaded.surgeryTrigger, 'proactive')
    assert.equal(loaded.suggestPrompt, '自定义推荐提示词')
    const saved = JSON.parse(fs.readFileSync(ownFile, 'utf8'))
    assert.equal(saved.llmEnabled, false)
    assert.equal(saved.optimizeModel, 'deepseek-v4.1-flash')
    assert.equal(saved.enabled, true)
    assert.equal(Object.hasOwn(saved, 'assistModelSource'), false)
    assert.deepEqual(JSON.parse(fs.readFileSync(legacyFile, 'utf8')), legacy, '旧设置文件保留原样')
    // 第二次加载读自己的文件，不再看旧文件
    fs.writeFileSync(ownFile, JSON.stringify({ ...saved, suggestAuto: true }, null, 2))
    const again = settingsMod.loadSettings(silentLog, { ...DEFAULTS })
    assert.equal(again.suggestAuto, true)
    assert.equal(again.llmEnabled, false)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
})

await check('旧共用模型键（assist*）在现有 dsh-comfort.json 中迁移到优化独立键', () => {
  const previous = process.env.DSH_HOME
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfort-llm-modelkeys-'))
  try {
    process.env.DSH_HOME = tempHome
    const ownFile = join(tempHome, SETTINGS_FILENAME)
    fs.writeFileSync(ownFile, JSON.stringify({
      enabled: true,
      suggestEnabled: true,
      suggestAuto: false,
      suggestModelSource: 'session',
      optimizeEnabled: true,
      surgeryEnabled: true,
      surgeryTrigger: 'user-only',
      assistModelSource: 'configured',
      assistProvider: 'opencode-go',
      assistModel: 'deepseek-v4.1-flash',
      assistReasoningEffort: 'max',
      suggestPrompt: '',
      optimizePrompt: '',
      surgeryPrompt: '',
    }, null, 2))
    const loaded = settingsMod.loadSettings(silentLog, { ...DEFAULTS })
    assert.equal(Object.hasOwn(loaded, 'suggestModelSource'), false, '推荐旧模型键应被忽略')
    assert.equal(Object.hasOwn(loaded, 'suggestProvider'), false)
    assert.equal(loaded.optimizeModelSource, 'configured')
    assert.equal(loaded.optimizeProvider, 'opencode-go')
    assert.equal(loaded.optimizeModel, 'deepseek-v4.1-flash')
    assert.equal(loaded.optimizeReasoningEffort, 'max')
    assert.equal(Object.hasOwn(loaded, 'assistModelSource'), false)
    assert.equal(loaded.llmEnabled, true)
    const saved = JSON.parse(fs.readFileSync(ownFile, 'utf8'))
    assert.equal(Object.hasOwn(saved, 'suggestModelSource'), false)
    assert.equal(Object.hasOwn(saved, 'suggestProvider'), false)
    assert.equal(Object.hasOwn(saved, 'assistModelSource'), false)
    assert.equal(Object.hasOwn(saved, 'assistProvider'), false)
    assert.equal(saved.optimizeProvider, 'opencode-go')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
})

await check('共享 state/set 路由：规范路径 + 旧前缀别名、onSettingsChange 与持久化失败保护', async () => {
  let current = { ...DEFAULTS }
  const changes = []
  let persisted = null
  let persistOk = true
  const routes = createSettingsRoutes({
    getSettings: () => current,
    setSettings: (next) => { current = next },
    persist: (next) => {
      if (!persistOk) return false
      persisted = next
      return true
    },
    summary: () => ({
      features: featureState(current),
      settingsPath: '/tmp/x.json',
      prompts: promptsMod.promptSummary(current),
    }),
    pins: { list: () => [] },
    onSettingsChange: (next, prev) => changes.push({ next, prev }),
    log: silentLog,
  })
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort/state'))
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort/set'))
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort-by-llm/state'))
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort-by-llm/set'))
  const state = await callRoute(routes, '/api/dsh-comfort/state')
  assert.equal(state.status, 200)
  assert.equal(state.json.ok, true)
  assert.equal(state.json.version, VERSION)
  assert.equal(state.json.settings.surgeryTrigger, 'user-only')
  assert.equal(state.json.settings.llmEnabled, true)
  assert.equal(state.json.settings.suggestMaxChars, 32)
  assert.equal(state.json.features.surgery, true)
  assert.equal(state.json.settingsPath, '/tmp/x.json')
  assert.equal(state.json.prompts.customized.suggestPrompt, false)
  assert.equal(state.json.prompts.effective.suggestPrompt, promptsMod.DEFAULT_SUGGEST_PROMPT)
  assert.equal(state.json.prompts.maxChars, MAX_PROMPT_CHARS)
  const legacyState = await callRoute(routes, '/api/dsh-comfort-by-llm/state')
  assert.equal(legacyState.status, 200)
  assert.equal(legacyState.json.version, VERSION)

  const set = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ surgeryTrigger: 'proactive' }))
  assert.equal(set.status, 200)
  assert.equal(set.json.ok, true)
  assert.equal(set.json.changed, true)
  assert.equal(current.surgeryTrigger, 'proactive')
  assert.equal(persisted.surgeryTrigger, 'proactive')
  assert.equal(changes.length, 1)
  assert.equal(changes[0].prev.surgeryTrigger, 'user-only')
  const unchanged = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ surgeryTrigger: 'proactive' }))
  assert.equal(unchanged.json.changed, false)
  assert.equal(changes.length, 1)

  const legacySet = await callRoute(routes, '/api/dsh-comfort-by-llm/set', 'POST', JSON.stringify({ llmEnabled: false }))
  assert.equal(legacySet.status, 200)
  assert.equal(current.llmEnabled, false)
  const restored = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ llmEnabled: true }))
  assert.equal(restored.status, 200)
  assert.equal(current.llmEnabled, true)

  assert.equal((await callRoute(routes, '/api/dsh-comfort/set', 'GET')).status, 405)
  assert.equal((await callRoute(routes, '/api/dsh-comfort/set', 'POST', '{bad')).status, 400)
  const xorigin = await callRoute(routes, '/api/dsh-comfort/set', 'POST', '{}', { origin: 'https://evil.example' })
  assert.equal(xorigin.status, 403)
  assert.equal(xorigin.json.reason, 'cross-origin')
  const custom = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ suggestPrompt: '自定义推荐提示词' }))
  assert.equal(custom.status, 200)
  assert.equal(current.suggestPrompt, '自定义推荐提示词')
  assert.equal(custom.json.prompts.customized.suggestPrompt, true)
  const promptRestored = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ suggestPrompt: '' }))
  assert.equal(promptRestored.status, 200)
  assert.equal(promptRestored.json.prompts.customized.suggestPrompt, false)
  const widened = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ suggestMaxChars: 48 }))
  assert.equal(widened.status, 200)
  assert.equal(current.suggestMaxChars, 48)
  assert.ok(widened.json.prompts.defaults.suggestPrompt.includes('约 72 个字'), 'inline 默认：48×1.5=72')
  const cardsSet = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ suggestMode: 'cards' }))
  assert.equal(cardsSet.status, 200)
  assert.equal(cardsSet.json.settings.suggestMode, 'cards')
  assert.ok(cardsSet.json.prompts.defaults.suggestPrompt.includes('约 48 个字'), 'cards 模式用设置值 48')

  const changesBeforeFailure = changes.length
  persistOk = false
  const failedSet = await callRoute(routes, '/api/dsh-comfort/set', 'POST', JSON.stringify({ surgeryTrigger: 'user-only' }))
  assert.equal(failedSet.status, 500)
  assert.equal(failedSet.json.reason, 'write-failed')
  assert.equal(current.surgeryTrigger, 'proactive', '持久化失败不能提前改内存设置')
  assert.equal(changes.length, changesBeforeFailure, '持久化失败不能触发设置变更钩子')
  persistOk = true
})

await check('LLM 路由：新前缀 + 旧前缀别名、同源校验与状态码映射', async () => {
  const calls = []
  const fakeSurgery = {
    sessions: async () => ({
      ok: true,
      count: 1,
      sessions: [{ sessionId: 's1', title: null, cwd: null, current: false, busy: false, openTurn: null, surfaceNodes: 2 }],
    }),
    list: async (payload) => {
      calls.push(['list', payload])
      if (payload.sessionId === 'busy') return { ok: false, reason: 'target-busy', error: '目标忙' }
      if (payload.sessionId === 'gone') return { ok: false, reason: 'session-not-live', error: '不在活会话' }
      if (payload.sessionId === 'applied') return { ok: false, reason: 'already-applied', error: '已压缩替换' }
      return { ok: true, sessionId: payload.sessionId, segments: [] }
    },
    read: async (payload) => {
      calls.push(['read', payload])
      return { ok: true, sessionId: payload.sessionId, text: 'x', totalChars: 1, offset: 0, maxChars: 200, truncated: false, nextOffset: null }
    },
    apply: async (payload) => {
      calls.push(['apply', payload])
      return { ok: true, sessionId: payload.sessionId, appendedCount: 1 }
    },
  }
  const routes = createLlmRoutes({ surgery: fakeSurgery, log: silentLog })
  assert.equal(routes.length, 12)
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort/llm/suggest'))
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort/llm/optimize'))
  assert.ok(routes.some((r) => r.path === '/api/dsh-comfort-by-llm/surgery/apply'))

  const sessions = await callRoute(routes, '/api/dsh-comfort/llm/surgery/sessions')
  assert.equal(sessions.status, 200)
  assert.equal(sessions.json.count, 1)
  assert.equal((await callRoute(routes, '/api/dsh-comfort/llm/surgery/read', 'GET')).status, 405)
  const cross = await callRoute(routes, '/api/dsh-comfort/llm/surgery/list', 'POST',
    JSON.stringify({ sessionId: 's1' }), { origin: 'https://evil.example' })
  assert.equal(cross.status, 403)
  assert.equal(cross.json.reason, 'cross-origin')
  assert.equal((await callRoute(routes, '/api/dsh-comfort/llm/surgery/list', 'POST', JSON.stringify({ sessionId: 'busy' }))).status, 409)
  assert.equal((await callRoute(routes, '/api/dsh-comfort/llm/surgery/list', 'POST', JSON.stringify({ sessionId: 'gone' }))).status, 404)
  const applied = await callRoute(routes, '/api/dsh-comfort/llm/surgery/list', 'POST', JSON.stringify({ sessionId: 'applied' }))
  assert.equal(applied.status, 409)
  assert.equal(applied.json.reason, 'already-applied')
  const read = await callRoute(routes, '/api/dsh-comfort/llm/surgery/read', 'POST',
    JSON.stringify({ sessionId: 's1', start_seq: 6, end_seq: 8, max_chars: 200 }))
  assert.equal(read.status, 200)
  assert.deepEqual(calls.find(([name]) => name === 'read')[1], {
    sessionId: 's1', callerSession: null, startSeq: 6, endSeq: 8, offset: undefined, maxChars: 200,
  })
  const applyRes = await callRoute(routes, '/api/dsh-comfort/llm/surgery/apply', 'POST', JSON.stringify({
    sessionId: 's1', callId: 'call-1', segments: [{ start_seq: 6, end_seq: 8, summary: '摘要' }], confirm: true, impact: '可移除',
  }))
  assert.equal(applyRes.status, 200)
  assert.deepEqual(calls.find(([name]) => name === 'apply')[1], {
    sessionId: 's1', callerSession: null, segments: [{ start_seq: 6, end_seq: 8, summary: '摘要' }],
    startSeq: undefined, endSeq: undefined, summary: undefined, confirm: true, impact: '可移除', callId: 'call-1',
  })
  const legacyApply = await callRoute(routes, '/api/dsh-comfort-by-llm/surgery/apply', 'POST', JSON.stringify({
    sessionId: 's1', segments: [{ start_seq: 6, end_seq: 8, summary: '摘要' }], confirm: true, impact: '可移除',
  }))
  assert.equal(legacyApply.status, 200)
  const noSurgery = createLlmRoutes({ log: silentLog })
  const unavailable = await callRoute(noSurgery, '/api/dsh-comfort/llm/surgery/sessions')
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.json.reason, 'surgery-unavailable')
})

await check('index.apply：LLM 工具动态注册/注销、systemPrompt.context 与合并后的路由', async () => {
  const previous = process.env.DSH_HOME
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfort-llm-apply-'))
  try {
    process.env.DSH_HOME = tempHome
    fs.writeFileSync(join(tempHome, SETTINGS_FILENAME), JSON.stringify({ ...DEFAULTS }))
    const registeredTools = new Map()
    const disposedToolNames = []
    const contexts = []
    const webRoutes = []
    const services = {
      tools: {
        register (definition) {
          registeredTools.set(definition.name, definition)
          return () => {
            if (registeredTools.get(definition.name) === definition) registeredTools.delete(definition.name)
            disposedToolNames.push(definition.name)
          }
        },
      },
      systemPrompt: {
        context (options) {
          contexts.push(options)
          return () => {}
        },
      },
      webServer: {
        register (route) {
          webRoutes.push(route)
          return () => {}
        },
      },
      sessionProjections: {
        register () { return () => {} },
      },
      sessionTitle: {
        rename () { return {} },
        get () { return undefined },
        refresh () {},
      },
      sessions: {
        list () { return [] },
      },
    }
    const noop = () => () => {}
    const makeCtx = (scoped) => ({
      logger: () => silentLog,
      effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
      get: (name) => (scoped ? services[name] : (name === 'connection' ? undefined : services[name])),
      inject: (deps, callback) => {
        if (deps.includes('webServer')) {
          callback({
            webServer: services.webServer,
            get: (name) => (name === 'connection' ? undefined : services[name]),
            effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
          })
        } else if (deps.includes('remote')) {
          // 客户端才用；宿主装配不触发
        } else {
          callback({
            ...ctx,
            logger: ctx.logger,
            effect: ctx.effect,
            on: ctx.on,
            get: ctx.get,
            inject: ctx.inject,
            tools: services.tools,
            systemPrompt: services.systemPrompt,
            sessionProjections: services.sessionProjections,
            sessionTitle: services.sessionTitle,
            sessions: services.sessions,
          })
        }
        return noop
      },
      on: () => () => {},
    })
    const ctx = {
      ...makeCtx(true),
      get: (name) => services[name],
      tools: services.tools,
      systemPrompt: services.systemPrompt,
    }
    apply(ctx, {})
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.deepEqual(
      [...registeredTools.keys()].sort(),
      [
        SURGERY_TOOLS.sessions, SURGERY_TOOLS.list, SURGERY_TOOLS.read,
        SURGERY_TOOLS.apply, SURGERY_TOOLS.search, SURGERY_TOOLS.original,
        'session_title', 'cond_inject',
      ].sort(),
    )
    assert.ok(registeredTools.get(SURGERY_TOOLS.list).description.includes('仅用户点名'))
    assert.ok(registeredTools.get(SURGERY_TOOLS.apply).description.includes('confirm'))
    assert.ok(registeredTools.get(SURGERY_TOOLS.search).description.includes('已被压缩'))
    assert.ok(registeredTools.get(SURGERY_TOOLS.original).description.includes('原范围'))
    assert.equal(contexts.length, 4)
    const contextNames = contexts.map((item) => item.name).sort()
    assert.deepEqual(contextNames, ['conditional-inject', 'conditional-inject-notice', 'dsh-comfort:surgery', 'session-title-guidance'])
    const contextsByName = Object.fromEntries(contexts.map((item) => [item.name, item]))
    assert.equal(contextsByName['session-title-guidance'].order, 120)
    assert.equal(contextsByName['conditional-inject-notice'].order, 121)
    assert.equal(contextsByName['conditional-inject'].order, 122)
    assert.equal(contextsByName['dsh-comfort:surgery'].order, 130)
    const surgeryContext = contexts.find((item) => item.name === 'dsh-comfort:surgery')
    assert.equal(surgeryContext.text(), '')
    assert.equal(webRoutes.length, 40)
    for (const route of webRoutes) {
      assert.equal(route.auth, 'required')
      assert.ok(route.path.startsWith('/api/dsh-comfort/') || route.path.startsWith('/api/dsh-comfort-by-llm/'))
    }
    assert.ok(webRoutes.some((route) => route.path === '/api/dsh-comfort/llm/surgery/apply'))
    assert.ok(webRoutes.some((route) => route.path === '/api/dsh-comfort-by-llm/surgery/apply'))
    assert.ok(webRoutes.some((route) => route.path === '/api/dsh-comfort-by-llm/state'))

    const setRoute = webRoutes.find((route) => route.path === '/api/dsh-comfort/set')
    assert.ok(setRoute, '缺少合并后的 /api/dsh-comfort/set 路由')
    const setReq = (patch) => ({
      method: 'POST',
      url: '/api/dsh-comfort/set',
      headers: { host: 'localhost:1' },
      async * [Symbol.asyncIterator] () { yield Buffer.from(JSON.stringify(patch)) },
    })
    const proactiveRes = makeRes()
    await setRoute.handler(setReq({ surgeryTrigger: 'proactive' }), proactiveRes)
    assert.equal(proactiveRes.status, 200)
    assert.equal(registeredTools.size, 8)
    assert.ok(registeredTools.get(SURGERY_TOOLS.list).description.includes('允许 Agent 主动'))
    assert.ok(disposedToolNames.length >= 6, '旧工具应先注销再重注册')
    assert.ok(surgeryContext.text().includes('context_compact_list'))
    assert.ok(surgeryContext.text().includes('我刚刚做了'), '主动模式提示应带默认自压缩提示词')
    assert.ok(registeredTools.get(SURGERY_TOOLS.apply).description.includes('我刚刚做了'))

    const customPromptRes = makeRes()
    await setRoute.handler(setReq({ surgeryPrompt: '把每段压缩为三条要点。' }), customPromptRes)
    assert.equal(customPromptRes.status, 200)
    assert.ok(registeredTools.get(SURGERY_TOOLS.apply).description.includes('把每段压缩为三条要点。'))
    assert.ok(surgeryContext.text().includes('把每段压缩为三条要点。'))
    const resetPromptRes = makeRes()
    await setRoute.handler(setReq({ surgeryPrompt: '' }), resetPromptRes)
    assert.equal(resetPromptRes.status, 200)
    assert.ok(registeredTools.get(SURGERY_TOOLS.apply).description.includes('我刚刚做了'))

    const offRes = makeRes()
    await setRoute.handler(setReq({ surgeryEnabled: false }), offRes)
    assert.equal(offRes.status, 200)
    assert.equal(registeredTools.size, 2)
    assert.ok(registeredTools.has('session_title') && registeredTools.has('cond_inject'))
    assert.equal(surgeryContext.text(), '')
    const onRes = makeRes()
    await setRoute.handler(setReq({ surgeryEnabled: true }), onRes)
    assert.equal(onRes.status, 200)
    assert.equal(registeredTools.size, 8)

    // LLM 段总开关关闭：只停推荐 / 优化，不再影响独立的上下文自压缩工具
    const llmOffRes = makeRes()
    await setRoute.handler(setReq({ llmEnabled: false }), llmOffRes)
    assert.equal(llmOffRes.status, 200)
    assert.equal(registeredTools.size, 8)
    assert.ok(surgeryContext.text().includes('context_compact_list'))
    const llmOffFeatures = featureState(JSON.parse(fs.readFileSync(join(tempHome, SETTINGS_FILENAME), 'utf8')))
    assert.equal(llmOffFeatures.suggest, false)
    assert.equal(llmOffFeatures.optimize, false)
    assert.equal(llmOffFeatures.surgery, true)
    const llmOnRes = makeRes()
    await setRoute.handler(setReq({ llmEnabled: true }), llmOnRes)
    assert.equal(llmOnRes.status, 200)
    assert.equal(registeredTools.size, 8)

    // 页面总开关关闭同样停用全部（含自压缩）
    const globalOffRes = makeRes()
    await setRoute.handler(setReq({ enabled: false }), globalOffRes)
    assert.equal(globalOffRes.status, 200)
    assert.equal(registeredTools.size, 2)
    assert.equal(surgeryContext.text(), '')
    assert.ok(registeredTools.has('session_title') && registeredTools.has('cond_inject'))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
})

await check('常量：LLM 功能注册表、来源标识与默认值', () => {
  assert.deepEqual(FEATURES.map((item) => item.id), ['suggest', 'optimize', 'surgery'])
  assert.equal(SURGERY_SOURCE_KIND, 'dsh-comfort-by-llm-surgery')
  assert.notEqual(SURGERY_SOURCE_KIND, 'user')
  assert.equal(DEFAULTS.llmEnabled, true)
  assert.equal(DEFAULTS.surgeryTrigger, 'user-only')
  assert.equal(DEFAULTS.surgeryEnabled, true)
  assert.equal(DEFAULTS.suggestPrompt, '')
  assert.equal(DEFAULTS.optimizePrompt, '')
  assert.equal(DEFAULTS.surgeryPrompt, '')
  assert.equal(DEFAULTS.suggestMaxChars, 32)
  assert.equal(DEFAULTS.suggestMode, 'inline')
  assert.deepEqual([...inject].sort(), ['systemPrompt', 'tools'], '冷启动必须等待 tools / systemPrompt 服务 active')
  assert.equal(Object.keys(LEGACY_MODEL_KEY_MAP).includes('assistModelSource'), true)
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
