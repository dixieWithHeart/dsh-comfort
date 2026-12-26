// 双语契约测试：chunk 导出契约、字典中英齐全、界面文案随宿主 locale 切换、缺 locale 服务时退回中文。
// 用法：node plugins/dsh-comfort/tools/test-doom-loop-locale.mjs [client.doom-loop.js 路径]
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

const FILE = process.argv[2] || fileURLToPath(new URL('../client.doom-loop.js', import.meta.url))

const STATE = {
  version: '9.9.9',
  settings: { enabled: true, preset: 'standard', intervention: 'nudge', warnAbovePercent: 0, soundEnabled: true },
  events: [{
    at: '2026-11-09T05:00:00.000Z',
    kind: 'symbol',
    mode: 'nudge',
    inject: 'ok',
    sessionId: 'session-abcdef',
    title: 'Demo session',
    project: 'myDSH',
    percent: 42,
    chars: 1200,
    detail: 'Dash run 900 chars (threshold 800)',
    text: 'reminder text',
    excerpt: 'excerpt'
  }]
}

let loaded = null
function makeReact () {
  return {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: (fn) => { if (typeof fn === 'function') fn() },
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn()
  }
}

globalThis.window = { __ModuleLoader__: { load: (m) => { loaded = m } }, setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0 } }
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => STATE })
globalThis.document = { hidden: false, addEventListener: () => {}, removeEventListener: () => {} }
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let passed = 0
function check (name, fn) {
  try {
    fn()
    passed++
    console.log(`ok  ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    throw error
  }
}

/** 递归收集渲染树里的文本（函数组件就地执行；深度设上限防自引用）。 */
function texts (node, out = [], depth = 0) {
  if (node === null || node === undefined || depth > 30) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const c of node) texts(c, out, depth + 1); return out }
  if (typeof node.type === 'function') {
    const props = { ...(node.props || {}) }
    if (Array.isArray(node.children) && node.children.length > 0) {
      props.children = node.children.length === 1 ? node.children[0] : node.children
    }
    texts(node.type(props), out, depth + 1)
    return out
  }
  if (node.children) { for (const c of node.children) texts(c, out, depth + 1) }
  return out
}

/** 假 locale 服务：语义对齐宿主 translate（当前语言 → en → 键名，{name} 插值）。 */
function makeLocale () {
  const registry = new Map()
  let active = 'zh'
  let revision = 0
  return {
    get active () { return active },
    registry,
    register (ns, dicts) {
      assert.equal(typeof dicts, 'object', 'register 第二参必须是字典对象')
      registry.set(ns, dicts)
      return () => registry.delete(ns)
    },
    bind (ns) {
      return (key, params) => {
        const dicts = registry.get(ns) || {}
        const dict = dicts[active] || dicts.en || {}
        let tpl = dict[key] === undefined ? key : dict[key]
        if (params) tpl = tpl.replace(/\{(\w+)\}/g, (m, n) => (n in params ? String(params[n]) : m))
        return tpl
      }
    },
    getSnapshot: () => ({ active, revision }),
    subscribe: (cb) => { void cb; return () => {} },
    setLocale (next) { active = next; revision += 1 }
  }
}

await import(pathToFileURL(FILE).href)
const factory = loaded.factory
check('chunk id 为 dsh-comfort 且文件名正确', () => {
  assert.equal(loaded.id, 'dsh-comfort')
  assert.equal(loaded.chunk, 'client.doom-loop.js')
})
const plugin = factory((name) => {
  if (name === 'react') return makeReact()
  throw new Error('未预期的 require: ' + name)
})
check('chunk 导出 { SettingsPanel, mount } 且不再自带 apply/inject', () => {
  assert.equal(typeof plugin.SettingsPanel, 'function')
  assert.equal(typeof plugin.mount, 'function')
  assert.equal(plugin.apply, undefined)
  assert.equal(plugin.inject, undefined)
})

function makeCtx (locale) {
  const ctx = {
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} }
  }
  if (locale) ctx.locale = locale
  return ctx
}

// ---- 阶段 A：宿主没有 locale 服务（精简组合 / 测试替身）--------------------------------
{
  const ctx = makeCtx(null)
  let error = null
  try { plugin.mount(ctx) } catch (e) { error = e }
  check('无 locale 服务时 mount 不抛错', () => assert.equal(error, null))
  await sleep(10)
  const flat = texts(plugin.SettingsPanel({}))
  check('无 locale 服务时界面文案为中文', () => assert.ok(flat.includes('防护等级')))
  check('全局总开关关闭时显示禁用状态', () => {
    const textsOff = texts(plugin.SettingsPanel({ globalEnabled: false }))
    assert.ok(textsOff.includes('总开关已关闭'))
  })
}

// ---- 阶段 B：接入宿主 locale -----------------------------------------------------------
{
  const locale = makeLocale()
  const ctx = makeCtx(locale)
  plugin.mount(ctx)
  await sleep(10)

  const ns = [...locale.registry.keys()][0]
  check('向宿主注册了字典命名空间', () => assert.equal(typeof ns, 'string'))
  const dicts = locale.registry.get(ns)
  check('字典同时提供 zh 与 en', () => {
    assert.ok(dicts.zh, '缺 zh')
    assert.ok(dicts.en, '缺 en')
  })
  check('zh / en 键集合完全一致', () => {
    const zh = Object.keys(dicts.zh).sort()
    const en = Object.keys(dicts.en).sort()
    assert.deepEqual(en, zh)
  })
  check('每条译文都非空', () => {
    for (const lang of ['zh', 'en']) {
      for (const [k, v] of Object.entries(dicts[lang])) {
        assert.equal(typeof v, 'string', `${lang}.${k} 不是字符串`)
        assert.ok(v.trim().length > 0, `${lang}.${k} 为空`)
      }
    }
  })
  check('en 字典不是中文照抄', () => {
    const han = /[\u4e00-\u9fff]/
    const copied = Object.entries(dicts.en).filter(([, v]) => han.test(v)).map(([k]) => k)
    assert.deepEqual(copied, [], '这些键的英文值仍是中文：' + copied.join(', '))
  })

  const zhTexts = texts(plugin.SettingsPanel({}))
  check('中文界面：正文为中文', () => {
    assert.ok(zhTexts.includes('防护等级'))
    assert.ok(zhTexts.includes('防护记录'))
  })
  check('中文界面：显示六个音色', () => {
    for (const name of ['双脉冲', '三连', '急升', '刺音', '滴答', '交替']) {
      assert.ok(zhTexts.includes(name), name)
    }
  })
  check('中文界面：防护记录与统计', () => {
    const joined = zhTexts.join(' | ')
    assert.ok(joined.includes('防护记录'), '实际：' + joined)
    assert.ok(joined.includes('共 1 条'), '实际：' + joined)
    assert.ok(joined.includes('记录条数'), '实际：' + joined)
    assert.ok(joined.includes('提醒次数'), '实际：' + joined)
    assert.ok(joined.includes('myDSH / Demo session'), '实际：' + joined)
    assert.ok(joined.includes('生效门槛'), '实际：' + joined)
    assert.ok(zhTexts.includes('0%'), '实际：' + joined)
    assert.ok(joined.includes('符号填充'), '实际：' + joined)
  })

  locale.setLocale('en')
  const enTexts = texts(plugin.SettingsPanel({}))
  check('英文界面：正文切到英文', () => {
    assert.ok(enTexts.includes('Protection level'))
    assert.ok(enTexts.includes('Protection log'))
  })
  check('英文界面：不再残留中文正文', () => {
    const han = /[\u4e00-\u9fff]/
    const leftovers = enTexts.filter((s) => han.test(s))
    assert.deepEqual(leftovers, [], '仍显示中文：' + leftovers.join(' | '))
  })
  check('英文界面：数字插值生效', () => {
    const joined = enTexts.join(' | ')
    assert.ok(joined.includes('1 entries'), '实际：' + joined)
    assert.ok(joined.includes('Activation threshold'), '实际：' + joined)
    assert.ok(enTexts.includes('0%'), '实际：' + joined)
    assert.ok(joined.includes('Entries'), '实际：' + joined)
    assert.ok(joined.includes('myDSH / Demo session'), '实际：' + joined)
    assert.ok(joined.includes('Symbol padding'), '实际：' + joined)
  })
  check('英文界面：显示六个音色', () => {
    for (const name of ['Pulse', 'Triple', 'Rise', 'Sting', 'Ticks', 'Alarm']) {
      assert.ok(enTexts.includes(name), name)
    }
  })
  check('全局总开关关闭时显示英文禁用状态', () => {
    const textsOff = texts(plugin.SettingsPanel({ globalEnabled: false }))
    assert.ok(textsOff.includes('Master switch is off'))
  })
}

console.log(`\n${passed} checks passed`)
