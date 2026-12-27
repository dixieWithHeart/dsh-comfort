/**
 * LLM 体验优化面板 chunk（client.llm.js）的结构与渲染冒烟测试。
 * 运行：node tools/test-llm-panel.mjs（工作目录为本插件根）
 */
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
let loaded = null
globalThis.window = {
  __ModuleLoader__: { load: (mod) => { loaded = mod } },
  setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0 },
  matchMedia: () => ({ matches: false }),
}
globalThis.document = { hidden: false, addEventListener: () => {}, removeEventListener: () => {} }
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

await import(pathToFileURL(join(ROOT, 'client.llm.js')).href)
assert.ok(loaded, 'chunk 未调用 window.__ModuleLoader__.load')
assert.equal(loaded.id, 'dsh-comfort')
assert.equal(loaded.chunk, 'client.llm.js')

function makeReact () {
  return {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

const asyncCalls = []
let assistMountArgs = null
const requireStub = (name) => {
  if (name === 'react') return makeReact()
  throw new Error('未预期的 require: ' + name)
}
requireStub.async = (path) => {
  asyncCalls.push(path)
  return Promise.resolve({
    mount: (ctx, deps) => {
      assistMountArgs = { ctx, deps }
      return () => {}
    },
  })
}
const plugin = loaded.factory(requireStub)
assert.equal(typeof plugin.mount, 'function', 'chunk 未导出 mount')
assert.equal(typeof plugin.SettingsPanel, 'function', 'chunk 未导出 SettingsPanel')

let tree = null
let renderError = null
try {
  tree = plugin.SettingsPanel({})
} catch (error) {
  renderError = error
}
assert.equal(renderError, null, renderError ? String(renderError.message) : '')
assert.ok(tree && tree.type, 'SettingsPanel 未返回元素')

const errors = []
const texts = []
function walk (node, depth = 0) {
  if (!node || depth > 40) return
  if (typeof node === 'string' || typeof node === 'number') {
    texts.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child, depth + 1)
    return
  }
  if (typeof node.type === 'function') {
    try {
      walk(node.type(node.props || {}), depth + 1)
    } catch (error) {
      errors.push(`${node.type.name || 'Anonymous'}: ${error && error.message ? error.message : error}`)
    }
    return
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) walk(child, depth + 1)
  }
}
walk(tree)
assert.deepEqual(errors, [], '子组件渲染失败：' + errors.slice(0, 3).join(' | '))
const allText = texts.join('\n')
assert.ok(allText.includes('LLM 体验优化'), '面板未渲染 LLM 体验优化标题')
assert.ok(allText.includes('推荐继续提示词'), '面板未渲染推荐继续提示词卡片')
assert.ok(allText.includes('优化输入提示词'), '面板未渲染优化输入提示词卡片')
assert.ok(allText.includes('上下文自压缩'), '面板未渲染上下文自压缩卡片')
assert.ok(allText.includes('llmEnabled') === false, '界面不应直接暴露设置键名')

// ── 按视图拆分：llm 只渲染推荐 / 优化，surgery 只渲染上下文自压缩 ──
errors.length = 0
texts.length = 0
walk(plugin.SettingsPanel({ view: 'llm' }))
assert.deepEqual(errors, [], 'LLM 视图渲染失败：' + errors.slice(0, 3).join(' | '))
const llmText = texts.join('\n')
assert.ok(llmText.includes('推荐继续提示词'), 'LLM 视图缺推荐卡片')
assert.ok(llmText.includes('优化输入提示词'), 'LLM 视图缺优化卡片')
assert.equal(llmText.includes('上下文自压缩（Agent 主动压缩）'), false, 'LLM 视图不应渲染自压缩卡片')
errors.length = 0
texts.length = 0
walk(plugin.SettingsPanel({ view: 'surgery' }))
assert.deepEqual(errors, [], '自压缩视图渲染失败：' + errors.slice(0, 3).join(' | '))
const surgeryText = texts.join('\n')
assert.ok(surgeryText.includes('上下文自压缩（Agent 主动压缩）'), '自压缩视图缺自压缩卡片')
assert.equal(surgeryText.includes('推荐继续提示词'), false, '自压缩视图不应渲染推荐卡片')
assert.equal(surgeryText.includes('优化输入提示词'), false, '自压缩视图不应渲染优化卡片')

// ── mount(ctx)：locale 注册 / 远程模型注入 / 轮询 / 加载提示词助手 chunk ──
const effects = []
let localeRegistration = null
const remoteInjectDeps = []
const fetched = []
globalThis.fetch = async (url) => {
  fetched.push(String(url))
  return {
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      version: '0.29.2',
      settings: { enabled: true, llmEnabled: true, suggestEnabled: true, suggestAuto: true, optimizeEnabled: true, surgeryEnabled: true, surgeryTrigger: 'user-only' },
      features: { suggest: true, optimize: true, surgery: true },
      settingsPath: '/tmp/x.json',
      prompts: null,
    }),
  }
}
const ctx = {
  locale: {
    register (ns, dicts) {
      localeRegistration = { ns, dicts }
      return () => {}
    },
    bind () {
      return (key) => key
    },
  },
  inject (deps, cb) {
    remoteInjectDeps.push(deps)
    const cleanup = cb({ remote: { models: { catalog: async () => ({ ok: true, value: { groups: [] } }) } } })
    if (typeof cleanup === 'function') effects.push({ name: 'remote', dispose: cleanup })
  },
  effect (fn, name) {
    const dispose = fn()
    effects.push({ name, dispose })
    return () => {}
  },
}
plugin.mount(ctx)
await Promise.resolve()
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(localeRegistration.ns, 'comfortLlm')
assert.deepEqual(Object.keys(localeRegistration.dicts.zh).sort(), Object.keys(localeRegistration.dicts.en).sort(), 'LLM 面板中英词典键集合不一致')
for (const [key, value] of Object.entries(localeRegistration.dicts.en)) {
  assert.equal(typeof value, 'string', `英文词典 ${key} 不是字符串`)
  assert.ok(value.length > 0, `英文词典 ${key} 为空`)
}
assert.ok(remoteInjectDeps.some((deps) => JSON.stringify(deps) === JSON.stringify(['remote', 'remote:models'])), '0.4 冒号键注入缺失')
assert.ok(remoteInjectDeps.some((deps) => JSON.stringify(deps) === JSON.stringify(['remote', 'remote.models'])), '0.3 点号键注入缺失')
assert.ok(asyncCalls.includes('./client.llm-assist.js'), '未加载提示词助手 chunk')
assert.ok(effects.some((item) => item.name === 'dsh-comfort-llm-dicts'))
assert.ok(effects.some((item) => item.name === 'dsh-comfort-llm-poll'))
assert.ok(effects.some((item) => item.name === 'dsh-comfort-llm-assist'))
assert.ok(fetched.some((url) => url === '/api/dsh-comfort/state'), '面板未轮询合并后的 /api/dsh-comfort/state')
assert.ok(assistMountArgs && typeof assistMountArgs.deps.featureOn === 'function', '助手 chunk 未收到 featureOn')
assert.equal(assistMountArgs.deps.featureOn('suggest'), true)
assert.equal(assistMountArgs.deps.setting('llmEnabled', false), true)

console.log('LLM 面板 chunk 渲染断言通过')
