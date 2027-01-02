/**
 * dsh-comfort 的 LLM 提示词助手 chunk（client.llm-assist.js）行为测试。
 *
 * 没有浏览器：用一个最小 React hooks 渲染器在 Node 里真实执行组件，
 * 覆盖：槽位注册、按模式拉取建议、点击填入输入框、优化按钮禁用态、
 * 优化成功/撤销/竞态/失败、开关关闭隐藏、输入/运行时保留占位、
 * 对话区滚动淡出与回到底部淡入。
 *
 * 运行：node tools/test-assist-client.mjs（工作目录为本插件根）
 */

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

// ── 迷你 React（足够支持本 chunk 用到的 useState / useRef / useEffect）──────
let activeHooks = null
let activeEffects = null
let activeHookIndex = 0

const ReactMock = {
  createElement (type, props, ...children) {
    const flat = []
    const push = (value) => {
      if (value === null || value === undefined || value === false || value === true) return
      if (Array.isArray(value)) { for (const item of value) push(item) } else flat.push(value)
    }
    for (const child of children) push(child)
    return { type, props: props || {}, children: flat }
  },
  useState (initial) {
    const hooks = activeHooks
    const index = activeHookIndex++
    if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
    const setState = (value) => {
      const next = typeof value === 'function' ? value(hooks[index]) : value
      if (Object.is(next, hooks[index])) return
      hooks[index] = next
      if (hooks.owner) hooks.owner.schedule()
    }
    return [hooks[index], setState]
  },
  useRef (initial) {
    const hooks = activeHooks
    const index = activeHookIndex++
    if (!(index in hooks)) hooks[index] = { current: initial }
    return hooks[index]
  },
  useEffect (fn, deps) {
    const hooks = activeHooks
    const index = activeHookIndex++
    const prev = hooks[index]
    const nextDeps = Array.isArray(deps) ? deps.slice() : null
    const changed = !prev
      || !nextDeps
      || !prev.deps
      || nextDeps.length !== prev.deps.length
      || nextDeps.some((value, i) => !Object.is(value, prev.deps[i]))
    if (changed) activeEffects.push({ hooks, index, fn, deps: nextDeps, prev })
  },
}

function createHarness () {
  const hooksByPath = new Map()
  const roots = []
  let rendering = false

  const harness = {
    roots,
    schedule () {
      if (rendering) return
      queueMicrotask(() => { renderAll() })
    },
    addRoot (key, Component, props) {
      const root = { key, Component, props, tree: null }
      roots.push(root)
      return root
    },
    updateProps (root, props) {
      root.props = props
      renderAll()
    },
    render () { renderAll() },
    unmount () {
      for (const hooks of hooksByPath.values()) {
        for (const hook of hooks) {
          if (hook && typeof hook.cleanup === 'function') {
            try { hook.cleanup() } catch { /* 忽略 */ }
          }
        }
      }
    },
  }

  function renderNode (node, path, pendingEffects) {
    if (node === null || node === undefined || node === false || node === true) return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((child, i) => renderNode(child, `${path}.${i}`, pendingEffects))
    if (!node || !node.type) return null
    if (typeof node.type === 'function') {
      let hooks = hooksByPath.get(path)
      if (!hooks) {
        hooks = []
        hooks.owner = harness
        hooksByPath.set(path, hooks)
      }
      const savedHooks = activeHooks
      const savedEffects = activeEffects
      const savedIndex = activeHookIndex
      activeHooks = hooks
      activeEffects = []
      activeHookIndex = 0
      let out
      try {
        out = node.type(node.props || {})
      } finally {
        const produced = activeEffects
        activeHooks = savedHooks
        activeEffects = savedEffects
        activeHookIndex = savedIndex
        for (const effect of produced) pendingEffects.push(effect)
      }
      return renderNode(out, `${path}/${node.type.name || 'anon'}`, pendingEffects)
    }
    const children = (node.children || []).map((child, i) => renderNode(child, `${path}/${i}`, pendingEffects))
    return { type: node.type, props: node.props || {}, children }
  }

  function renderAll () {
    if (rendering) return
    rendering = true
    try {
      const pendingEffects = []
      for (const root of roots) {
        root.tree = renderNode(ReactMock.createElement(root.Component, root.props), root.key, pendingEffects)
      }
      for (const effect of pendingEffects) {
        if (effect.prev && typeof effect.prev.cleanup === 'function') {
          try { effect.prev.cleanup() } catch { /* 忽略 */ }
        }
        const cleanup = effect.fn()
        effect.hooks[effect.index] = { deps: effect.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
      }
    } finally {
      rendering = false
    }
  }

  renderAll()
  return harness
}

function walk (tree, fn) {
  if (Array.isArray(tree)) { for (const child of tree) walk(child, fn); return }
  if (!tree || typeof tree !== 'object') return
  if (tree.type) fn(tree)
  if (Array.isArray(tree.children)) for (const child of tree.children) walk(child, fn)
}

function findAll (tree, predicate) {
  const out = []
  walk(tree, (node) => { if (predicate(node)) out.push(node) })
  return out
}

function byAttr (tree, attr) {
  return findAll(tree, (node) => node.props && Object.prototype.hasOwnProperty.call(node.props, attr))
}

function textOf (tree) {
  if (tree === null || tree === undefined) return ''
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree.children)) return tree.children.map(textOf).join('')
  return ''
}

async function settle (rounds = 12) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** 模拟宿主滚动容器：给 dock 根节点的 ref 传一个能 closest 到假滚动容器的元素。 */
function attachScrollStub (h, { scrollHeight, clientHeight, scrollTop }) {
  const listeners = new Map()
  const scroller = {
    scrollHeight,
    clientHeight,
    scrollTop,
    addEventListener (type, fn) { listeners.set(type, fn) },
    removeEventListener (type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
  }
  const dockEl = {
    closest (selector) { return selector === '[data-conversation-scroll]' ? scroller : null },
  }
  const dockNode = byAttr(h.dockRoot.tree, 'data-comfort-assist-dock')[0]
  assert.ok(dockNode && typeof dockNode.props.ref === 'function', 'dock 缺少 ref 绑定')
  dockNode.props.ref(dockEl)
  return {
    scroller,
    listeners,
    scrollTo (top) {
      scroller.scrollTop = top
      const listener = listeners.get('scroll')
      if (listener) listener()
    },
  }
}

// ── 加载 chunk ─────────────────────────────────────────────────────────────
let loaded = null
globalThis.window = { __ModuleLoader__: { load: (mod) => { loaded = mod } } }
// inline 幽灵的 keydown 监听挂在 document 上（捕获阶段）；测试用最小桩手工派发。
const docListeners = new Map()
globalThis.document = {
  addEventListener (type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, new Set())
    docListeners.get(type).add(fn)
  },
  removeEventListener (type, fn) {
    const set = docListeners.get(type)
    if (set) set.delete(fn)
  },
  fire (type, event) {
    const set = docListeners.get(type)
    if (!set) return
    for (const fn of [...set]) fn(event)
  },
  listenerCount (type) {
    const set = docListeners.get(type)
    return set ? set.size : 0
  },
}
globalThis.document.clear = () => { docListeners.clear() }
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
let importError = null
try {
  await import(pathToFileURL(join(ROOT, 'client.llm-assist.js')).href)
} catch (error) {
  importError = error
}

let passed = 0
const failures = []
async function check (name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL  ${name}\n      ${error && error.message ? error.message : error}`)
  }
}

await check('client.llm-assist.js 可被模块加载器加载并导出 mount', () => {
  assert.equal(importError, null, importError ? String(importError.message) : '')
  assert.ok(loaded && loaded.id === 'dsh-comfort' && loaded.chunk === 'client.llm-assist.js')
  const plugin = loaded.factory((name) => {
    if (name === 'react') return ReactMock
    throw new Error(`未预期的 require: ${name}`)
  })
  assert.equal(typeof plugin.mount, 'function')
})

const plugin = loaded.factory((name) => {
  if (name === 'react') return ReactMock
  throw new Error(`未预期的 require: ${name}`)
})

// ── fetch 桩 ───────────────────────────────────────────────────────────────
let fetchState = { requests: [], responder: null }

globalThis.fetch = async (url, init) => {
  let body = null
  try { body = init && init.body ? JSON.parse(init.body) : null } catch { /* 忽略 */ }
  const request = { url: String(url), method: init && init.method, body, hasSignal: Boolean(init && init.signal) }
  fetchState.requests.push(request)
  if (!fetchState.responder) throw new Error('测试未配置 fetch responder')
  return fetchState.responder(request)
}

const jsonResponse = (payload, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => payload,
})

function deferred () {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setup (options = {}) {
  const state = {
    features: { suggest: true, optimize: true, ...(options.features || {}) },
    settings: {
      suggestAuto: options.suggestAuto === undefined ? true : options.suggestAuto,
      // 旧用例都按卡片模式断言；inline 新用例显式传 suggestMode: 'inline'
      suggestMode: options.suggestMode === undefined ? 'cards' : options.suggestMode,
      suggestMaxChars: options.suggestMaxChars === undefined ? 32 : options.suggestMaxChars,
    },
  }
  const deps = {
    t: (key) => key,
    featureOn: (id) => state.features[id] !== false,
    setting: (key, fallback) => (state.settings[key] === undefined ? fallback : state.settings[key]),
  }
  const registered = []
  const ctx = {
    slots: {
      inject (name, callback) {
        const dispose = callback()
        return () => { if (typeof dispose === 'function') dispose() }
      },
      register (opts, Component) {
        const entry = { opts, Component }
        registered.push(entry)
        return () => {
          const index = registered.indexOf(entry)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    },
  }
  const dispose = plugin.mount(ctx, deps)
  const dockEntry = registered.find((entry) => entry.opts.name === 'conversation.input.dock')
  const rightEntry = registered.find((entry) => entry.opts.name === 'conversation.input.right')

  const input = {
    draft: options.draft || '',
    phase: options.phase || 'plain',
    occurrences: options.occurrences || [],
  }
  const session = { sessionId: options.sessionId || 's1', running: Boolean(options.running) }
  const turns = options.turns || [1]
  const chat = {
    timeline: {
      turnOrder: turns.slice(),
      turns: new Map(turns.map((turn) => [turn, { status: 'closed' }])),
    },
  }
  const draftCalls = []
  const harness = createHarness()
  const inputActions = {
    setDraft (text) {
      draftCalls.push(text)
      input.draft = text
      harness.schedule()
    },
  }
  const dockProps = {
    session,
    input,
    inputActions,
    sessionId: session.sessionId,
    useChat: (selector) => selector(chat),
  }
  const rightProps = {
    sessionId: session.sessionId,
    inputActions,
    useInput: (selector) => selector(input),
  }
  const dockRoot = dockEntry ? harness.addRoot('dock', dockEntry.Component, dockProps) : null
  const rightRoot = rightEntry ? harness.addRoot('right', rightEntry.Component, rightProps) : null
  harness.render()

  return {
    state,
    registered,
    dispose,
    harness,
    input,
    session,
    chat,
    draftCalls,
    dockRoot,
    rightRoot,
    dockEntry,
    rightEntry,
    inputActions,
    setTurns (nextTurns) {
      chat.timeline.turnOrder = nextTurns.slice()
      chat.timeline.turns = new Map(nextTurns.map((turn) => [turn, { status: 'closed' }]))
      harness.schedule()
    },
    rerender () {
      harness.updateProps(dockRoot, dockProps)
      harness.updateProps(rightRoot, rightProps)
      harness.schedule()
    },
    cleanup () {
      harness.unmount()
      try { dispose() } catch { /* 忽略 */ }
    },
  }
}

// ── 槽位注册 ───────────────────────────────────────────────────────────────
await check('mount 注册输入框上方与发送按钮前两个 list 槽位，dispose 时撤销', () => {
  const h = setup()
  assert.equal(h.registered.length, 2)
  const dock = h.registered.find((entry) => entry.opts.name === 'conversation.input.dock')
  const right = h.registered.find((entry) => entry.opts.name === 'conversation.input.right')
  assert.ok(dock && right)
  assert.equal(dock.opts.id, 'dsh-comfort-llm-suggest')
  assert.equal(right.opts.id, 'dsh-comfort-llm-optimize')
  assert.equal(dock.opts.locale, 'comfortLlm')
  assert.equal(right.opts.locale, 'comfortLlm')
  h.cleanup()
  assert.equal(h.registered.length, 0)
})

// ── 推荐继续提示词 ─────────────────────────────────────────────────────────
await check('手动模式：显示“推荐下一步”，点击生成 3 条，点一条填入输入框', async () => {
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['建议A', '建议B', '建议C'], turn: 1, cached: false }),
  }
  const h = setup({ suggestAuto: false })
  const dock = byAttr(h.dockRoot.tree, 'data-comfort-assist-dock')[0]
  assert.ok(dock, '缺少输入框上方容器')
  assert.equal(dock.props.style.margin, '0 auto')
  assert.ok(String(dock.props.style.width).includes('--dsh-composer-side-clearance'), '未按输入框两侧 clearance 对齐')
  assert.ok(String(dock.props.style.width).includes('--dsh-composer-card-max-width'), '未按输入框卡片最大宽约束')
  const manual = byAttr(h.dockRoot.tree, 'data-comfort-suggest-manual')
  assert.equal(manual.length, 1)
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip').length, 0)
  assert.equal(fetchState.requests.length, 0)

  manual[0].props.onClick()
  await settle()
  assert.equal(fetchState.requests.length, 1)
  assert.equal(fetchState.requests[0].url, '/api/dsh-comfort/llm/suggest')
  assert.deepEqual(fetchState.requests[0].body, { sessionId: 's1', force: false })
  assert.equal(fetchState.requests[0].hasSignal, true)

  const chips = byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip')
  assert.equal(chips.length, 3)
  assert.equal(textOf(chips[0]), '建议A')
  assert.equal(chips[0].props.title, '建议A')
  assert.equal(chips[0].props.style.whiteSpace, 'nowrap')
  assert.ok(String(chips[0].props.style.maxWidth).includes('444'), '默认 32 字应放大药丸最大宽度')
  chips[0].props.onClick()
  await settle()
  assert.deepEqual(h.draftCalls, ['建议A'])
  assert.equal(h.input.draft, '建议A')
  h.cleanup()
})

await check('自动模式：挂载即生成一次，不重复请求；新回合结束再生成', async () => {
  fetchState = {
    requests: [],
    responder: (request) => jsonResponse({
      ok: true,
      suggestions: request.body.force ? ['刷新A'] : ['甲', '乙', '丙'],
      turn: 1,
    }),
  }
  const h = setup({ suggestAuto: true, turns: [1] })
  await settle()
  assert.equal(fetchState.requests.length, 1)
  assert.deepEqual(fetchState.requests[0].body, { sessionId: 's1', force: false })
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip').length, 3)

  // 同一回合内再次触发重渲染不应重复请求
  h.rerender()
  await settle()
  assert.equal(fetchState.requests.length, 1)

  // 新回合结束
  h.setTurns([1, 2])
  await settle()
  assert.equal(fetchState.requests.length, 2)
  assert.equal(fetchState.requests[1].body.force, false)

  // 换一批强制刷新
  const refresh = byAttr(h.dockRoot.tree, 'data-comfort-suggest-refresh')
  assert.equal(refresh.length, 1)
  refresh[0].props.onClick()
  await settle()
  assert.equal(fetchState.requests.length, 3)
  assert.equal(fetchState.requests[2].body.force, true)
  assert.equal(textOf(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip')[0]), '刷新A')
  h.cleanup()
})

await check('输入框非空或回合运行中：建议区只隐藏不卸载、保留占位，也不自动请求', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['甲'], turn: 1 }) }
  const draftH = setup({ draft: '我正在输入' })
  await settle()
  assert.equal(fetchState.requests.length, 0)
  const draftSurface = byAttr(draftH.dockRoot.tree, 'data-comfort-suggest-surface')
  assert.equal(draftSurface.length, 1, '输入框非空时建议区应保留占位')
  assert.equal(draftSurface[0].props.style.visibility, 'hidden')
  assert.equal(draftSurface[0].props.style.opacity, 0)
  assert.equal(draftSurface[0].props['aria-hidden'], 'true')
  assert.ok(byAttr(draftH.dockRoot.tree, 'data-comfort-assist-dock').length === 1)

  // 清空输入框后恢复可见并开始自动生成
  draftH.input.draft = ''
  draftH.rerender()
  await settle()
  assert.equal(fetchState.requests.length, 1)
  const shownSurface = byAttr(draftH.dockRoot.tree, 'data-comfort-suggest-surface')[0]
  assert.equal(shownSurface.props.style.visibility, 'visible')
  assert.equal(shownSurface.props.style.opacity, 1)
  assert.equal(shownSurface.props['aria-hidden'], undefined)
  draftH.cleanup()

  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['甲'], turn: 1 }) }
  const runningH = setup({ running: true })
  await settle()
  assert.equal(fetchState.requests.length, 0)
  const runningSurface = byAttr(runningH.dockRoot.tree, 'data-comfort-suggest-surface')
  assert.equal(runningSurface.length, 1, '回合运行中建议区应保留占位')
  assert.equal(runningSurface[0].props.style.visibility, 'hidden')
  runningH.cleanup()
})

await check('手动按钮在输入后隐藏时保留同一占位，清空后恢复，不重新请求', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['甲'], turn: 1 }) }
  const h = setup({ suggestAuto: false, turns: [1] })
  await settle()
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-manual').length, 1)
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-surface')[0].props.style.visibility, 'visible')

  h.input.draft = '在输入'
  h.rerender()
  await settle()
  const hidden = byAttr(h.dockRoot.tree, 'data-comfort-suggest-surface')
  assert.equal(hidden.length, 1, '输入后建议区仍应占位')
  assert.equal(hidden[0].props.style.visibility, 'hidden')
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-manual').length, 1, '隐藏时保留同一手动按钮 DOM')
  assert.equal(fetchState.requests.length, 0)

  h.input.draft = ''
  h.rerender()
  await settle()
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-surface')[0].props.style.visibility, 'visible')
  h.cleanup()
})

await check('滚动淡出：离开底部建议区淡出，回到底部淡入；找不到滚动容器时保持可见', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['甲'], turn: 1 }) }
  const h = setup({ suggestAuto: false, turns: [1] })
  await settle()
  const stub = attachScrollStub(h, { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 })
  await settle()
  const surface = () => byAttr(h.dockRoot.tree, 'data-comfort-suggest-surface')[0]
  assert.equal(surface().props.style.visibility, 'visible', '在底部（floor=601 范围内）应可见')

  stub.scrollTo(575) // 距底部 25px > 24px
  await settle()
  assert.equal(surface().props.style.visibility, 'hidden')
  assert.equal(surface().props.style.opacity, 0)
  assert.equal(surface().props['aria-hidden'], 'true')

  stub.scrollTo(576) // 距底部 24px，阈值内
  await settle()
  assert.equal(surface().props.style.visibility, 'visible')
  assert.equal(surface().props.style.opacity, 1)

  stub.scrollTo(120) // 向上滚动到上方对话内容
  await settle()
  assert.equal(surface().props.style.visibility, 'hidden')

  h.cleanup()
  assert.equal(stub.listeners.size, 0, '卸载后应移除滚动监听')

  const plain = setup({ suggestAuto: false, turns: [1] })
  await settle()
  const dockNode = byAttr(plain.dockRoot.tree, 'data-comfort-assist-dock')[0]
  dockNode.props.ref({ closest: () => null })
  await settle()
  assert.equal(byAttr(plain.dockRoot.tree, 'data-comfort-suggest-surface')[0].props.style.visibility, 'visible')
  plain.cleanup()
})

await check('滚动淡出只作用于建议区，优化状态 / 撤销入口仍可见', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, text: '优化后的文本' }) }
  const h = setup({ suggestAuto: false, draft: '原始草稿' })
  byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.onClick()
  await settle()
  h.input.draft = ''
  h.rerender()
  await settle()
  const stub = attachScrollStub(h, { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 })
  await settle()
  stub.scrollTo(100)
  await settle()
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-surface')[0].props.style.visibility, 'hidden')
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-undo-button').length, 1)
  h.cleanup()
})

await check('建议字数上限设置决定药丸最大宽度并夹在 8–64', async () => {
  const chipWidthFor = async (value) => {
    fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['长建议'], turn: 1 }) }
    const h = setup({ suggestAuto: false, turns: [1], suggestMaxChars: value })
    await settle()
    byAttr(h.dockRoot.tree, 'data-comfort-suggest-manual')[0].props.onClick()
    await settle()
    const width = String(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip')[0].props.style.maxWidth)
    h.cleanup()
    return width
  }
  assert.ok((await chipWidthFor(32)).includes('444'), '32 字 → 444px')
  assert.ok((await chipWidthFor(48)).includes('652'), '48 字 → 652px')
  assert.ok((await chipWidthFor(999)).includes('860'), '超过 64 夹到 64 字 → 860px')
  assert.ok((await chipWidthFor(1)).includes('220'), '低于 8 夹到 8 字 → 最小 220px')
  assert.ok((await chipWidthFor('abc')).includes('444'), '非数字回退 32 字')
})

await check('推荐失败显示错误与重试；重试带 force:true 后成功', async () => {
  let attempt = 0
  fetchState = {
    requests: [],
    responder: () => {
      attempt += 1
      if (attempt === 1) {
        return jsonResponse({ ok: false, reason: 'llm-failed', error: '模型挂了' }, false, 502)
      }
      return jsonResponse({ ok: true, suggestions: ['重试成功'], turn: 1 })
    },
  }
  const h = setup({ suggestAuto: true, turns: [1] })
  await settle()
  assert.equal(attempt, 1)
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-error').length, 1)
  const retry = byAttr(h.dockRoot.tree, 'data-comfort-suggest-retry')
  assert.equal(retry.length, 1)
  retry[0].props.onClick()
  await settle()
  assert.equal(attempt, 2)
  assert.equal(fetchState.requests[1].body.force, true)
  assert.equal(textOf(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip')[0]), '重试成功')
  h.cleanup()
})

await check('推荐功能关闭时输入框上方不显示任何内容', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, suggestions: ['甲'], turn: 1 }) }
  const h = setup({ features: { suggest: false } })
  await settle()
  assert.equal(fetchState.requests.length, 0)
  assert.equal(h.dockRoot.tree, null)
  h.cleanup()
})

// ── 优化输入提示词 ─────────────────────────────────────────────────────────
await check('优化按钮禁用态：空草稿 / 含 @引用 / 提交中', () => {
  const empty = setup({ draft: '' })
  let button = byAttr(empty.rightRoot.tree, 'data-comfort-optimize')
  assert.equal(button.length, 1)
  assert.equal(button[0].props.disabled, true)
  assert.equal(button[0].props.title, 'assist.optimize.empty')
  empty.cleanup()

  const refs = setup({ draft: '看看文件', occurrences: [{ offset: 0 }] })
  button = byAttr(refs.rightRoot.tree, 'data-comfort-optimize')
  assert.equal(button[0].props.disabled, true)
  assert.equal(button[0].props.title, 'assist.optimize.hasRefs')
  refs.cleanup()

  const busy = setup({ draft: '看看文件', phase: 'sending' })
  button = byAttr(busy.rightRoot.tree, 'data-comfort-optimize')
  assert.equal(button[0].props.disabled, true)
  assert.equal(button[0].props.title, 'assist.optimize.notReady')
  busy.cleanup()
})

await check('优化成功替换草稿并显示撤销；撤销恢复原文', async () => {
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, text: '优化后的文本' }),
  }
  const h = setup({ draft: '原始草稿' })
  const button = byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0]
  assert.equal(button.props.disabled, false)
  button.props.onClick()
  await settle()
  assert.equal(fetchState.requests.length, 1)
  assert.equal(fetchState.requests[0].url, '/api/dsh-comfort/llm/optimize')
  assert.deepEqual(fetchState.requests[0].body, { sessionId: 's1', text: '原始草稿' })
  assert.deepEqual(h.draftCalls, ['优化后的文本'])
  assert.equal(h.input.draft, '优化后的文本')

  // 撤销入口出现在输入框上方
  const undo = byAttr(h.dockRoot.tree, 'data-comfort-undo-button')
  assert.equal(undo.length, 1)
  assert.equal(byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.disabled, false, '替换后的新草稿可再次优化')

  undo[0].props.onClick()
  await settle()
  assert.deepEqual(h.draftCalls, ['优化后的文本', '原始草稿'])
  assert.equal(h.input.draft, '原始草稿')
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-undo-button').length, 0)
  assert.ok(textOf(h.dockRoot.tree).includes('assist.optimize.undoDone'))
  h.cleanup()
})

await check('优化后用户又改了草稿：撤销提示“无法撤销”，不覆盖用户输入', async () => {
  fetchState = { requests: [], responder: () => jsonResponse({ ok: true, text: '优化后的文本' }) }
  const h = setup({ draft: '原始草稿' })
  byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.onClick()
  await settle()
  h.input.draft = '用户又改了一句'
  h.rerender()
  await settle()
  const undo = byAttr(h.dockRoot.tree, 'data-comfort-undo-button')
  assert.equal(undo.length, 1)
  undo[0].props.onClick()
  await settle()
  assert.deepEqual(h.draftCalls, ['优化后的文本'])
  assert.ok(textOf(h.dockRoot.tree).includes('assist.optimize.undoChanged'))
  h.cleanup()
})

await check('优化请求返回前草稿已变化：丢弃结果不覆盖，并提示草稿已变化', async () => {
  const gate = deferred()
  fetchState = {
    requests: [],
    responder: () => gate.promise,
  }
  const h = setup({ draft: '原始草稿' })
  byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.onClick()
  await settle(3)
  assert.equal(fetchState.requests.length, 1)
  assert.equal(byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.disabled, true, '请求期间按钮应忙碌禁用')

  h.input.draft = '用户抢先改了'
  h.rerender()
  gate.resolve(jsonResponse({ ok: true, text: '优化后的文本' }))
  await settle()
  assert.deepEqual(h.draftCalls, [])
  assert.equal(h.input.draft, '用户抢先改了')
  assert.ok(textOf(h.dockRoot.tree).includes('assist.optimize.changed'))
  h.cleanup()
})

await check('优化失败显示本地化错误，不替换草稿；按钮恢复可用', async () => {
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: false, reason: 'llm-failed', error: '模型挂了' }, false, 502),
  }
  const h = setup({ draft: '原始草稿' })
  byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0].props.onClick()
  await settle()
  assert.deepEqual(h.draftCalls, [])
  assert.equal(h.input.draft, '原始草稿')
  assert.ok(textOf(h.dockRoot.tree).includes('assist.optimize.failed'))
  const button = byAttr(h.rightRoot.tree, 'data-comfort-optimize')[0]
  assert.equal(button.props.disabled, false)
  assert.equal(textOf(button), 'assist.optimize.button')
  h.cleanup()
})

await check('优化功能关闭时按钮不渲染', () => {
  const h = setup({ draft: '原始草稿', features: { optimize: false } })
  assert.equal(h.rightRoot.tree, null)
  h.cleanup()
})

// ── 输入框内预测（inline 模式）─────────────────────────────────────────────
function inlineSetup (extra = {}) {
  return setup({ suggestAuto: true, turns: [1], suggestMode: 'inline', ...extra })
}

function findPlaceholderEntry (h) {
  return h.registered.find((entry) => entry.opts.name === 'conversation.input.placeholder')
}

/** 模拟宿主把 placeholder 链式条目 elect 进输入框（owner = { sessionId }）。 */
function mountGhost (h) {
  const entry = findPlaceholderEntry(h)
  assert.ok(entry, '未注册 conversation.input.placeholder 链式条目')
  const matched = entry.opts.select({ sessionId: 's1' })
  const root = h.harness.addRoot('ghost', entry.Component, { sessionId: 's1', matched, inputActions: h.inputActions })
  h.harness.render()
  return { entry, root }
}

function keyEvent (key, overrides = {}) {
  return {
    key,
    target: { closest: (selector) => (selector === '[data-composer-input]' ? {} : null) },
    defaultPrevented: false,
    isComposing: false,
    keyCode: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    prevented: 0,
    stopped: 0,
    preventDefault () { this.prevented += 1 },
    stopPropagation () { this.stopped += 1 },
    ...overrides,
  }
}

await check('inline 模式：不渲染建议卡片；注册 placeholder 链式槽位并只命中当前会话', async () => {
  globalThis.document.clear()
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['先跑一遍测试', '第二条'], turn: 1, cached: false }),
  }
  const h = inlineSetup()
  await settle()
  assert.equal(fetchState.requests.length, 1)
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-chip').length, 0, 'inline 不应渲染卡片')
  assert.equal(byAttr(h.dockRoot.tree, 'data-comfort-suggest-strip').length, 0)
  const entry = findPlaceholderEntry(h)
  assert.ok(entry, '缺少占位链式条目')
  assert.deepEqual(entry.opts.select({ sessionId: 's1' }), { text: '先跑一遍测试' })
  assert.equal(entry.opts.select({ sessionId: 's2' }), null, '其他会话不应命中')
  h.cleanup()
})

await check('inline 幽灵：输入框占位渲染预测与提示；按 Tab 填入草稿', async () => {
  globalThis.document.clear()
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['先跑一遍测试'], turn: 1, cached: false }),
  }
  const h = inlineSetup()
  await settle()
  const { root } = mountGhost(h)
  assert.equal(byAttr(root.tree, 'data-comfort-inline-ghost').length, 1)
  const text = textOf(root.tree)
  assert.ok(text.includes('先跑一遍测试'), '幽灵应显示预测文本')
  assert.ok(text.includes('assist.suggest.inlineHint'), '幽灵应带 Tab / → 提示')
  assert.equal(globalThis.document.listenerCount('keydown'), 1)

  const event = keyEvent('Tab')
  globalThis.document.fire('keydown', event)
  assert.equal(event.prevented, 1)
  assert.equal(event.stopped, 1)
  assert.deepEqual(h.draftCalls, ['先跑一遍测试'])
  await settle()
  assert.equal(h.input.draft, '先跑一遍测试')
  h.cleanup()
})

await check('inline 幽灵：→ 可填入；Shift / 组合输入 / 框外按键不拦截', async () => {
  globalThis.document.clear()
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['下一句预测'], turn: 1, cached: false }),
  }
  const h = inlineSetup()
  await settle()
  mountGhost(h)

  const shiftTab = keyEvent('Tab', { shiftKey: true })
  globalThis.document.fire('keydown', shiftTab)
  assert.equal(shiftTab.prevented, 0, 'Shift+Tab 不应被拦截')
  const ctrlRight = keyEvent('ArrowRight', { ctrlKey: true })
  globalThis.document.fire('keydown', ctrlRight)
  assert.equal(ctrlRight.prevented, 0, 'Ctrl+→ 不应被拦截')
  const composing = keyEvent('Tab', { isComposing: true })
  globalThis.document.fire('keydown', composing)
  assert.equal(composing.prevented, 0, '输入法组合中不应拦截')
  const outside = keyEvent('ArrowRight', { target: { closest: () => null } })
  globalThis.document.fire('keydown', outside)
  assert.equal(outside.prevented, 0, '输入框外的按键不应拦截')
  assert.deepEqual(h.draftCalls, [])

  const right = keyEvent('ArrowRight')
  globalThis.document.fire('keydown', right)
  assert.equal(right.prevented, 1)
  assert.deepEqual(h.draftCalls, ['下一句预测'])
  h.cleanup()
})

await check('inline：草稿非空后注销占位条目；清空后预测重新出现', async () => {
  globalThis.document.clear()
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['回到空输入时的预测'], turn: 1, cached: false }),
  }
  const h = inlineSetup()
  await settle()
  assert.ok(findPlaceholderEntry(h), '空输入时应注册占位条目')

  h.input.draft = '用户开始打字'
  h.rerender()
  await settle()
  assert.equal(findPlaceholderEntry(h), undefined, '草稿非空后应注销占位条目')

  h.input.draft = ''
  h.rerender()
  await settle()
  const entry = findPlaceholderEntry(h)
  assert.ok(entry, '清空后又应出现预测')
  assert.deepEqual(entry.opts.select({ sessionId: 's1' }), { text: '回到空输入时的预测' })
  h.cleanup()
})

await check('inline 模式关闭或卸载后不残留占位注册与键盘监听', async () => {
  globalThis.document.clear()
  fetchState = {
    requests: [],
    responder: () => jsonResponse({ ok: true, suggestions: ['预测'], turn: 1, cached: false }),
  }
  const h = inlineSetup()
  await settle()
  mountGhost(h)
  assert.equal(globalThis.document.listenerCount('keydown'), 1)
  h.cleanup()
  assert.equal(findPlaceholderEntry(h), undefined, '卸载后占位注册应撤销')
  assert.equal(globalThis.document.listenerCount('keydown'), 0, '卸载后 keydown 监听应撤销')
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
