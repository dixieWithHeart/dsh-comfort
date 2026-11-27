/**
 * dsh-comfort 结构契约冒烟测试。
 *
 * 覆盖四类：
 *   1. manifest：包名、导出、bundle patch、client inject、files 白名单；
 *   2. 入口：name / inject / apply 形状，以及 apply 在 mock ctx 下完成路由注册；
 *   3. 设置：白名单只收已知布尔键（未知键与错类型都不落盘）；
 *   4. 路由：state 往返、set 持久化、400 / 405 / 413；
 *   5. 客户端静态：模块 id 与包名一致、locale 接线、`S.` / `C.` 引用都有定义、
 *      客户端功能表与宿主 FEATURES 的 id 集合一致。
 *
 * 运行：node tools/smoke-test.mjs（工作目录为本插件根）
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

// 测试独占一个 DSH_HOME：设置落盘走临时目录，不碰用户真实配置。
const HOME = mkdtempSync(join(tmpdir(), 'dsh-comfort-test-'))
process.env.DSH_HOME = HOME

const read = (name) => readFileSync(join(ROOT, name), 'utf8')
const pkg = JSON.parse(read('package.json'))
const src = read('client.js')
const entry = read('index.js')

let passed = 0
const failures = []
function check (name, fn) {
  try {
    fn()
    passed++
    console.log(`ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL  ${name}\n      ${error && error.message ? error.message : error}`)
  }
}

// ── 1. manifest ────────────────────────────────────────────────────────────
check('包名为 dsh-comfort', () => assert.equal(pkg.name, 'dsh-comfort'))
check('description 是中文', () => assert.match(pkg.description, /[\u4e00-\u9fa5]/))
check('exports 暴露 client 入口', () => assert.equal(pkg.exports['./client'], './client.js'))
check('dsh.bundle.patch 指向同目录 patch', () => assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml'))
check('client inject 含 session controller', () =>
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-session-controller')))
check('client inject 含 locale 包', () =>
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale')))
check('files 白名单含运行所需文件', () => {
  for (const name of ['index.js', 'src', 'client.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg']) {
    assert.ok(pkg.files.includes(name), `files 缺 ${name}`)
  }
})

// ── 2. 入口 ────────────────────────────────────────────────────────────────
check('入口导出 name 且等于包名', () => {
  const m = entry.match(/export const name\s*=\s*'([^']+)'/)
  assert.ok(m, '缺少 export const name')
  assert.equal(m[1], pkg.name)
})
check('入口显式声明 inject 数组', () => assert.match(entry, /export const inject\s*=\s*\[/))
check('入口使用 ctx.effect 注册生命周期', () => assert.ok(entry.includes('ctx.effect(')))

// ── 3. 设置白名单 ─────────────────────────────────────────────────────────
const { sanitize, resolveOptions, settingsPath, loadSettings } = await import(pathToFileURL(join(ROOT, 'src', 'settings.js')).href)
const { FEATURES, DEFAULTS, VERSION } = await import(pathToFileURL(join(ROOT, 'src', 'constants.js')).href)

check('VERSION 与 package.json 一致', () => assert.equal(VERSION, pkg.version))
check('默认值五个键齐全', () =>
  assert.deepEqual(DEFAULTS, {
    enabled: true,
    openNative: true,
    findEnabled: true,
    rewindEnabled: true,
    rewindRestoreFiles: false,
  }))
check('sanitize 接受已知布尔键', () => {
  const allOff = {
    enabled: false,
    openNative: false,
    findEnabled: false,
    rewindEnabled: false,
    rewindRestoreFiles: true,
  }
  const next = sanitize(allOff, DEFAULTS)
  assert.deepEqual(next, allOff)
})
check('sanitize 丢弃未知键', () => {
  const next = sanitize({ evil: true, enabled: false }, DEFAULTS)
  assert.deepEqual(next, { ...DEFAULTS, enabled: false })
})
check('sanitize 拒绝错误类型（回退原值）', () => {
  const next = sanitize({ enabled: 'yes', openNative: 1 }, DEFAULTS)
  assert.deepEqual(next, DEFAULTS)
})
check('resolveOptions 填默认值', () => assert.deepEqual(resolveOptions(undefined), DEFAULTS))
check('resolveOptions 类型错误 fail-loud', () => {
  assert.throws(() => resolveOptions({ enabled: 'yes' }), /must be a boolean/)
  assert.throws(() => resolveOptions([]), /must be a mapping/)
})

// ── 4. apply + 路由 ────────────────────────────────────────────────────────
const registered = []
const logs = []
const ctx = {
  logger: () => ({
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
  }),
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  inject: (deps, cb) => {
    assert.deepEqual(deps, ['webServer'])
    cb({
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
      webServer: { register: (route) => { registered.push(route); return () => {} } },
    })
  },
}

const { apply } = await import(pathToFileURL(join(ROOT, 'index.js')).href)
let applyError = null
try { apply(ctx, undefined) } catch (error) { applyError = error }
check('apply 在 mock ctx 下不抛错', () => assert.equal(applyError, null))

check('注册了五条路由', () => assert.equal(registered.length, 5))
check('路由路径符合前缀约定', () => {
  assert.deepEqual(registered.map((r) => r.path).sort(), [
    '/api/dsh-comfort/rewind',
    '/api/dsh-comfort/rewind/candidates',
    '/api/dsh-comfort/rewind/cuts',
    '/api/dsh-comfort/set',
    '/api/dsh-comfort/state',
  ])
})

function makeRes () {
  return {
    status: 0,
    headers: {},
    body: '',
    headersSent: false,
    writeHead (status, headers) {
      this.status = status
      this.headers = headers || {}
      this.headersSent = true
    },
    end (chunk) {
      if (chunk !== undefined) this.body += String(chunk)
    },
  }
}

async function call (path, method, body, query) {
  const route = registered.find((r) => r.path === path)
  assert.ok(route, `缺少路由 ${path}`)
  const req = {
    method,
    url: path + (query === undefined ? '' : `?${query}`),
    async * [Symbol.asyncIterator] () {
      if (body !== undefined) yield body
    },
  }
  const res = makeRes()
  await route.handler(req, res)
  let json = null
  try { json = res.body ? JSON.parse(res.body) : null } catch { /* 非 JSON 响应 */ }
  return { status: res.status, headers: res.headers, json }
}

const stateRes = await call('/api/dsh-comfort/state', 'GET')
check('GET state 返回 200', () => assert.equal(stateRes.status, 200))
check('GET state 带 version', () => assert.equal(stateRes.json.version, pkg.version))
check('GET state 带 settingsPath', () => assert.equal(stateRes.json.settingsPath, settingsPath()))
check('GET state 带功能生效状态', () =>
  assert.deepEqual(stateRes.json.features, {
    'open-native': true,
    find: true,
    rewind: true,
    'rewind-restore': false,
  }))
check('响应带 no-store', () => assert.equal(stateRes.headers['cache-control'], 'no-store'))

const offRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ openNative: false }))
check('POST set 返回 changed=true', () => assert.equal(offRes.json.changed, true))
check('POST set 后功能状态变化', () =>
  assert.deepEqual(offRes.json.features, {
    'open-native': false,
    find: true,
    rewind: true,
    'rewind-restore': false,
  }))
check('POST set 已落盘', () => {
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal(onDisk.openNative, false)
})

const unknownRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ evil: true }))
check('未知键不改变设置', () => {
  assert.equal(unknownRes.json.changed, false)
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal('evil' in onDisk, false)
})

const masterOff = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ enabled: false, openNative: true }))
check('总开关关闭时功能全部停用', () =>
  assert.deepEqual(masterOff.json.features, {
    'open-native': false,
    find: false,
    rewind: false,
    'rewind-restore': false,
  }))

const badMaster = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ enabled: 'nope' }))
check('错误类型被忽略且不落盘', () => {
  assert.equal(badMaster.json.changed, false)
  assert.equal(JSON.parse(readFileSync(settingsPath(), 'utf8')).enabled, false)
})

const badJson = await call('/api/dsh-comfort/set', 'POST', '{oops')
check('非法 JSON 返回 400 且带 ok:false', () => {
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.ok, false)
  assert.equal(badJson.json.reason, 'bad-json')
})

const wrongMethod = await call('/api/dsh-comfort/set', 'GET')
check('GET set 返回 405', () => assert.equal(wrongMethod.status, 405))

const tooBig = await call('/api/dsh-comfort/set', 'POST', 'x'.repeat(17000))
check('超大请求体返回 413', () => assert.equal(tooBig.status, 413))

// ── 撤回路由（mock ctx 没有 agents 服务，预期 409 not-live）─────────────────
const rewindNoSession = await call('/api/dsh-comfort/rewind', 'POST', JSON.stringify({ seq: 6 }))
check('POST rewind 缺 sessionId 返回 400', () => {
  assert.equal(rewindNoSession.status, 400)
  assert.equal(rewindNoSession.json.reason, 'bad-request')
})

const rewindNotLive = await call('/api/dsh-comfort/rewind', 'POST', JSON.stringify({ sessionId: 's-1', seq: 6 }))
check('POST rewind 无 agents 时返回 409 not-live', () => {
  assert.equal(rewindNotLive.status, 409)
  assert.equal(rewindNotLive.json.reason, 'not-live')
})

const rewindGet = await call('/api/dsh-comfort/rewind', 'GET')
check('GET rewind 返回 405', () => assert.equal(rewindGet.status, 405))

const cutsNoSession = await call('/api/dsh-comfort/rewind/cuts', 'GET')
check('cuts 缺 sessionId 返回 400', () => {
  assert.equal(cutsNoSession.status, 400)
  assert.equal(cutsNoSession.json.reason, 'missing-session')
})

const candidatesNoSession = await call('/api/dsh-comfort/rewind/candidates', 'GET')
check('candidates 缺 sessionId 返回 400', () => assert.equal(candidatesNoSession.status, 400))

// 恢复可读的默认值，避免后续断言受上一次 set 影响
await call('/api/dsh-comfort/set', 'POST', JSON.stringify(DEFAULTS))

// 旧设置结构迁移：contextMenuOpen 的关闭状态并入 openNative，旧键被丢弃并写回
check('旧设置结构迁移到新键集', () => {
  writeFileSync(settingsPath(), JSON.stringify({
    enabled: true,
    openNative: true,
    modifierPreview: true,
    contextMenuOpen: false,
    findEnabled: true,
  }))
  const loaded = loadSettings({ warn: () => {} }, DEFAULTS)
  assert.equal(loaded.openNative, false, '任一旧入口关闭时新开关应为关')
  assert.equal('contextMenuOpen' in loaded, false)
  assert.equal('modifierPreview' in loaded, false)
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal(onDisk.openNative, false)
  assert.equal('contextMenuOpen' in onDisk, false)
})

// ── 5. 客户端静态 ─────────────────────────────────────────────────────────
check('客户端模块 id 等于包名', () => assert.ok(src.includes(`id: '${pkg.name}'`)))
check('客户端声明 API 前缀', () => assert.ok(src.includes("const API = '/api/dsh-comfort'")))
check('客户端接入 locale 字典', () => assert.ok(src.includes('locale.register')))
check('slot 注册带 locale 命名空间', () => assert.ok(src.includes('locale: NS')))
check('注册设置页导航图标', () => assert.ok(src.includes("'settings.section.icon'")))
check('使用 Page + Card 页面骨架', () => {
  assert.ok(src.includes('return h(Page,'))
  assert.ok(src.includes('h(Card, {'))
})
check('客户端功能表与宿主 FEATURES id 集合一致', () => {
  for (const feature of FEATURES) {
    assert.ok(src.includes(`id: '${feature.id}'`), `客户端缺功能 ${feature.id}`)
  }
})
check('改动卡右键钩子存在', () => {
  assert.ok(src.includes("'contextmenu'"), '缺少 contextmenu 监听')
  assert.ok(src.includes("const CHANGES_SELECTOR = '[data-changed-files]'"), '缺少改动卡选择器')
  assert.ok(src.includes('aria-describedby'), '缺少从 aria-describedby 取路径的逻辑')
})
check('查找 chunk 声明正确', () => {
  assert.ok(existsSync(join(ROOT, 'client.find.js')), '缺少 client.find.js')
  const chunk = read('client.find.js')
  assert.ok(chunk.includes(`id: '${pkg.name}'`), 'chunk id 与包名不一致')
  assert.ok(chunk.includes("chunk: 'client.find.js'"), 'chunk 名与文件名不一致')
  assert.ok(chunk.includes('return { mount }'), 'chunk 未导出 mount')
  assert.ok(chunk.includes("'shell.overlay'"), 'chunk 未注册 shell.overlay 槽位')
  assert.ok(chunk.includes('TreeWalker'), 'chunk 未使用 TreeWalker 收集文本')
})
check('查找支持正则模式', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes('new RegExp(query'), '未编译用户正则')
  assert.ok(chunk.includes('find.badRegex'), '正则错误没有提示键')
  assert.ok(chunk.includes('localStorage'), '正则偏好未持久化')
  assert.ok(chunk.includes('match[0].length === 0'), '缺少零宽匹配保护')
})
check('非会话页不接管 Ctrl+F', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes('hasConversation()'), '缺少会话页判定')
})
check('Ctrl+F 是开关语义', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes('if (state.open) close()'), 'Ctrl+F 未实现再次按下关闭')
})
check('chunk 在 files 白名单里', () => {
  assert.ok(pkg.files.includes('client.find.js'))
  assert.ok(pkg.files.includes('client.rewind.js'))
})
check('撤回 chunk 声明正确', () => {
  assert.ok(existsSync(join(ROOT, 'client.rewind.js')), '缺少 client.rewind.js')
  const chunk = read('client.rewind.js')
  assert.ok(chunk.includes(`id: '${pkg.name}'`), 'chunk id 与包名不一致')
  assert.ok(chunk.includes("chunk: 'client.rewind.js'"), 'chunk 名与文件名不一致')
  assert.ok(chunk.includes('return { mount }'), 'chunk 未导出 mount')
  assert.ok(chunk.includes("'conversation.chat.turnTail'"), '缺少 session 桥')
  assert.ok(chunk.includes('MutationObserver'), '缺少 DOM 观察')
  assert.ok(chunk.includes('data-composer-input'), '缺少输入框回填')
  assert.ok(chunk.includes('data-comfort-rewind-btn'), '缺少按钮幂等标记')
  assert.ok(chunk.includes('data-confirm'), '缺少二次确认状态')
  assert.ok(chunk.includes('rewind.confirmHint'), '缺少撤回范围提示')
  assert.ok(chunk.includes('reference.className'), '未对齐宿主按钮样式')
  assert.ok(chunk.includes('requestSession'), '缺少会话切换保护')
})
check('主模块用 require.async 加载 chunk', () =>
  assert.ok(src.includes("require.async('./client.find.js')")))
check('chunk 加载失败有兜底', () => assert.ok(src.includes('查找功能加载失败')))

/** 取 `const X = { ... }` 外层块的键名集合。 */
function keysOf (name) {
  const m = src.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n    \\}`))
  assert.ok(m, `找不到 ${name} 定义`)
  return new Set([...m[1].matchAll(/^\s+([A-Za-z_][\w]*):/gm)].map((x) => x[1]))
}
const sKeys = new Set([...keysOf('S_BASE'), ...keysOf('S')])
const cKeys = keysOf('C')

check('S. 引用都有定义', () => {
  const used = new Set([...src.matchAll(/\bS\.([A-Za-z_][\w]*)/g)].map((m) => m[1]))
  const missing = [...used].filter((key) => !sKeys.has(key))
  assert.deepEqual(missing, [], '未定义：' + missing.join(', '))
})
check('C. 引用都有定义', () => {
  const used = new Set([...src.matchAll(/\bC\.([A-Za-z_][\w]*)/g)].map((m) => m[1]))
  const missing = [...used].filter((key) => !cKeys.has(key))
  assert.deepEqual(missing, [], '未定义：' + missing.join(', '))
})
check('基座段版本标注存在', () => assert.ok(src.includes('// @ui-kit v')))
check('未引用 Harness 客户端包', () => assert.equal(/require\(['"]@deepseek-ai\/dsh-client-/.test(src), false))
// 片段拼接：本文件自身不能出现被禁样式的连续字面量，否则契约检查会把它当作本机路径
const LOCAL_PATH_TOKENS = ['0_code', 'codes'].join('_')
const WIN_USER_PATH = 'C:' + '\\Users'
check('无本机绝对路径', () => {
  for (const text of [src, entry]) {
    assert.equal(text.includes(LOCAL_PATH_TOKENS), false, '含本机路径片段')
    assert.equal(text.includes(WIN_USER_PATH), false, '含本机用户目录')
  }
})

// ── 收尾 ───────────────────────────────────────────────────────────────────
rmSync(HOME, { recursive: true, force: true })
assert.equal(existsSync(HOME), false)

const total = passed + failures.length
console.log(`\n${passed}/${total} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
