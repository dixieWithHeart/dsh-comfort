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
import vm from 'node:vm'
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
check('client inject 含 workspace-files（desktopFiles）', () =>
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-workspace-files')))
check('client inject 含 locale 包', () =>
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale')))
check('files 白名单含运行所需文件', () => {
  for (const name of ['index.js', 'plan-auto-enter.js', 'src', 'client.js', 'client.llm.js', 'client.llm-assist.js', 'client.notify.js', 'client.title.js', 'client.conditional.js', 'client.doom-loop.js', 'assets', 'docs', 'cordis.patch.yml', 'locale/*.json', 'icon.svg']) {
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
const { FEATURES, DEFAULTS, VERSION, NUMBER_LIMITS, STRING_LIMITS } = await import(pathToFileURL(join(ROOT, 'src', 'constants.js')).href)

check('VERSION 与 package.json 一致', () => assert.equal(VERSION, pkg.version))
check('整数默认值都有范围', () => {
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (Number.isInteger(value)) {
      assert.ok(NUMBER_LIMITS[key] !== undefined, `${key} 是整数默认值但缺 NUMBER_LIMITS（会静默存不进去）`)
    }
  }
})
check('chunk 与设置页的兜底值跟 DEFAULTS 一致', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes(`const DEFAULT_LIST_LIMIT = ${DEFAULTS.findListLimit}`), '列表条数兜底值与 DEFAULTS 不一致')
  assert.ok(chunk.includes(`const DEFAULT_CONTEXT_CHARS = ${DEFAULTS.findContextChars}`), '上下文兜底值与 DEFAULTS 不一致')
  assert.ok(src.includes(`const DEFAULT_FIND_LIST_LIMIT = ${DEFAULTS.findListLimit}`), '设置页条数默认值与 DEFAULTS 不一致')
  assert.ok(src.includes(`const DEFAULT_FIND_CONTEXT_CHARS = ${DEFAULTS.findContextChars}`), '设置页上下文默认值与 DEFAULTS 不一致')
  assert.ok(src.includes(`const DEFAULT_MAX_FILE_MB = ${DEFAULTS.rewindMaxFileMB}`), '设置页文件上限默认值与 DEFAULTS 不一致')
})
check('默认值键集齐全', () =>
  assert.deepEqual(DEFAULTS, {
    enabled: true,
    openNative: true,
    turnChangesEnabled: true,
    planAutoEnterEnabled: true,
    planAutoEnterPrompt: '',
    planSuppressSidebarOpen: false,
    findEnabled: true,
    findList: true,
    findListLimit: 100,
    findContextChars: 50,
    rewindEnabled: true,
    rewindConfirm: true,
    rewindRestoreFiles: false,
    rewindMaxFileMB: 16,
    autoOrderWorkspaces: true,
    autoOrderTurnEndOnly: false,
    autoOrderPauseOnHover: true,
    continueEnabled: true,
    continueMaxRetries: 20,
    continueFilterMode: 'whitelist',
    continueWhitelist: 'TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED',
    continueBlacklist: 'QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR',
    continueMaxTokens: true,
    continueMessage: 'continue',
    llmEnabled: true,
    suggestEnabled: true,
    suggestAuto: true,
    suggestMaxChars: 32,
    optimizeEnabled: true,
    optimizeModelSource: 'session',
    optimizeProvider: '',
    optimizeModel: '',
    optimizeReasoningEffort: '',
    surgeryEnabled: true,
    surgeryTrigger: 'user-only',
    suggestPrompt: '',
    optimizePrompt: '',
    surgeryPrompt: '',
    notify: DEFAULTS.notify,
    title: DEFAULTS.title,
    conditional: DEFAULTS.conditional,
    doomLoop: DEFAULTS.doomLoop,
  }))
check('sanitize 接受已知布尔键', () => {
  const allOff = {
    enabled: false,
    openNative: false,
    turnChangesEnabled: false,
    planAutoEnterEnabled: false,
    planAutoEnterPrompt: '自定义计划提示词',
    planSuppressSidebarOpen: true,
    findEnabled: false,
    findList: false,
    findListLimit: 200,
    findContextChars: 80,
    rewindEnabled: false,
    rewindConfirm: false,
    rewindRestoreFiles: true,
    rewindMaxFileMB: 32,
    autoOrderWorkspaces: false,
    autoOrderTurnEndOnly: true,
    autoOrderPauseOnHover: false,
    continueEnabled: false,
    continueMaxRetries: 40,
    continueFilterMode: 'blacklist',
    continueWhitelist: 'custom_code',
    continueBlacklist: 'quota',
    continueMaxTokens: false,
    continueMessage: 'keep going',
    llmEnabled: false,
    suggestEnabled: false,
    suggestAuto: false,
    suggestMaxChars: 48,
    optimizeEnabled: false,
    optimizeModelSource: 'configured',
    optimizeProvider: 'p',
    optimizeModel: 'm',
    optimizeReasoningEffort: 'high',
    surgeryEnabled: false,
    surgeryTrigger: 'proactive',
    suggestPrompt: 's',
    optimizePrompt: 'o',
    surgeryPrompt: 'u',
    notify: DEFAULTS.notify,
    title: DEFAULTS.title,
    conditional: DEFAULTS.conditional,
    doomLoop: DEFAULTS.doomLoop,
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
check('sanitize 接受范围内数值、拒绝越界与错类型', () => {
  assert.equal(sanitize({ rewindMaxFileMB: 64 }, DEFAULTS).rewindMaxFileMB, 64)
  assert.equal(sanitize({ rewindMaxFileMB: 1 }, DEFAULTS).rewindMaxFileMB, 1)
  assert.equal(sanitize({ rewindMaxFileMB: 256 }, DEFAULTS).rewindMaxFileMB, 256)
  assert.equal(sanitize({ rewindMaxFileMB: 0 }, DEFAULTS).rewindMaxFileMB, DEFAULTS.rewindMaxFileMB)
  assert.equal(sanitize({ rewindMaxFileMB: 999 }, DEFAULTS).rewindMaxFileMB, DEFAULTS.rewindMaxFileMB)
  assert.equal(sanitize({ rewindMaxFileMB: '64' }, DEFAULTS).rewindMaxFileMB, DEFAULTS.rewindMaxFileMB)
})
check('resolveOptions 填默认值', () => assert.deepEqual(resolveOptions(undefined), DEFAULTS))
check('resolveOptions 类型错误 fail-loud', () => {
  assert.throws(() => resolveOptions({ enabled: 'yes' }), /must be a boolean/)
  assert.throws(() => resolveOptions({ rewindMaxFileMB: 0 }), /rewindMaxFileMB/)
  assert.throws(() => resolveOptions({ rewindMaxFileMB: 257 }), /rewindMaxFileMB/)
  assert.throws(() => resolveOptions([]), /must be a mapping/)
})

// ── 4. apply + 路由 ────────────────────────────────────────────────────────
const registered = []
const logs = []
/** 测试用连接服务：undefined = 宿主没有该服务；对象 = requestRejection 桩。 */
let connectionStub
const ctx = {
  logger: () => ({
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
  }),
  on: () => () => {},
  get: () => undefined,
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  inject: (deps, cb) => {
    if (Array.isArray(deps) && deps.includes('webServer')) {
      cb({
        effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
        get: (name) => (name === 'connection' ? connectionStub : undefined),
        webServer: { register: (route) => { registered.push(route); return () => {} } },
      })
      return
    }
    cb({
      ...ctx,
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
      get: (name) => (name === 'connection' ? connectionStub : undefined),
    })
  },
}

const { apply } = await import(pathToFileURL(join(ROOT, 'index.js')).href)
let applyError = null
try { apply(ctx, undefined) } catch (error) { applyError = error }
check('apply 在 mock ctx 下不抛错', () => assert.equal(applyError, null))

check('注册了合并后的全部路由', () => assert.equal(registered.length, 40))
check('路由显式声明 auth required', () => {
  for (const route of registered) {
    assert.equal(route.auth, 'required', `route ${route.path} 缺 auth: required`)
  }
})
check('路由路径符合前缀约定', () => {
  assert.deepEqual(registered.map((r) => r.path).sort(), [
    '/api/dsh-comfort-by-llm/optimize',
    '/api/dsh-comfort-by-llm/set',
    '/api/dsh-comfort-by-llm/state',
    '/api/dsh-comfort-by-llm/suggest',
    '/api/dsh-comfort-by-llm/surgery/apply',
    '/api/dsh-comfort-by-llm/surgery/list',
    '/api/dsh-comfort-by-llm/surgery/read',
    '/api/dsh-comfort-by-llm/surgery/sessions',
    '/api/dsh-comfort/changes',
    '/api/dsh-comfort/llm/optimize',
    '/api/dsh-comfort/llm/suggest',
    '/api/dsh-comfort/llm/surgery/apply',
    '/api/dsh-comfort/llm/surgery/list',
    '/api/dsh-comfort/llm/surgery/read',
    '/api/dsh-comfort/llm/surgery/sessions',
    '/api/dsh-comfort/rewind',
    '/api/dsh-comfort/rewind/candidates',
    '/api/dsh-comfort/rewind/cuts',
    '/api/dsh-comfort/rewind/file',
    '/api/dsh-comfort/set',
    '/api/dsh-comfort/state',
    '/api/dsh-comfort/workspace/hold',
    '/api/dsh-comfort/workspace/pin',
    '/api/dsh-comfort/notify/state',
    '/api/dsh-comfort/notify/set',
    '/api/dsh-comfort/notify/preview',
    '/api/dsh-comfort/notify/sound',
    '/api/dsh-comfort/title/state',
    '/api/dsh-comfort/title/set',
    '/api/dsh-comfort/title/rename',
    '/api/dsh-comfort/title/locale',
    '/api/dsh-comfort/rules/state',
    '/api/dsh-comfort/rules/set',
    '/api/dsh-comfort/rules/preview',
    '/api/dsh-comfort/rules/trace/clear',
    '/api/dsh-comfort/rules/stats/clear',
    '/api/dsh-comfort/doom-loop/state',
    '/api/dsh-comfort/doom-loop/set',
    '/api/dsh-comfort/doom-loop/sound',
    '/api/dsh-comfort/doom-loop/events/clear',
  ].sort())
})

// ── 历史改动摘要（宿主侧持久化）────────────────────────────────────────
const { createTurnChanges, changesPath } = await import(pathToFileURL(join(ROOT, 'src', 'turn-changes.js')).href)
let changeHandler = null
const turnChanges = createTurnChanges({ log: { warn: () => {}, info: () => {} } })
turnChanges.wire({
  on: (event, fn) => { if (event === 'session/event') changeHandler = fn },
  get: (name) => name === 'workspaceChanges'
    ? {
        summary: () => ({
          turn: 2,
          cwd: '/w',
          files: [
            { path: '/w/a.js', display: 'a.js', added: 3, deleted: 1 },
            { path: '/w/b.bin', display: 'b.bin', added: 0, deleted: 0, binary: true },
            { path: '/w/c.bin', display: 'c.bin', added: 0, deleted: 0, oversized: true },
          ],
          total: 3,
          added: 3,
          deleted: 1,
        }),
      }
    : undefined,
})
changeHandler({ id: 'session-turn-changes' }, { type: 'workspace/changes', seq: 42, data: { turn: 2 } })
await new Promise((resolve) => setTimeout(resolve, 30))
const storedChange = turnChanges.list('session-turn-changes', 42)
check('历史改动摘要可读回', () => {
  assert.ok(storedChange && storedChange.files.length === 3 && storedChange.files[0].display === 'a.js', JSON.stringify(storedChange))
  assert.equal(storedChange.files[1].binary, true, '二进制标志应保留')
  assert.equal(storedChange.files[2].oversized, true, '超大文件标志应保留')
})
check('未知轮次返回 null', () => assert.equal(turnChanges.list('session-turn-changes', 99), null))
changeHandler({ id: 'session-turn-changes' }, { type: 'workspace/changes', seq: 45, data: { turn: 2 } })
await new Promise((resolve) => setTimeout(resolve, 30))
check('历史改动摘要按 turn 取该轮最新一条', () => {
  assert.equal(turnChanges.list('session-turn-changes', undefined, 2)?.seq, 45)
  assert.equal(turnChanges.list('session-turn-changes', 42)?.seq, 42, '只给 seq 时仍精确匹配')
})
turnChanges.close()

// 损坏记录容错：非数组的会话值、null/非对象/缺整数 seq 的元素在加载时丢弃
writeFileSync(changesPath(), JSON.stringify({
  version: 1,
  sessions: {
    broken: 'oops',
    mixed: [
      null,
      42,
      { seq: 1, turn: 1, cwd: '', files: [], total: 0, added: 0, deleted: 0, at: 1 },
      { seq: 'x' },
      {
        seq: 2,
        turn: 1,
        cwd: '',
        files: [
          null,
          { path: '/w/x.js', display: 'x.js', added: 1, deleted: 2 },
          { path: '' },
          { path: '/w/y.bin', binary: 'yes', oversized: true },
          { path: '/w/z.bin', binary: true },
        ],
        total: 3,
        added: 1,
        deleted: 2,
        at: 2,
      },
      { seq: 3, turn: 1, cwd: '', files: 'not-array' },
    ],
  },
}), 'utf8')
const recoveredChanges = createTurnChanges({ log: { warn: () => {}, info: () => {} } })
check('损坏的历史改动记录被清洗', () => {
  assert.equal(recoveredChanges.list('broken', 2), null)
  assert.equal(recoveredChanges.list('mixed', 1)?.seq, 1)
  assert.equal(recoveredChanges.list('mixed', 99), null)
  const recovered = recoveredChanges.list('mixed', 2)
  assert.equal(recovered.files.length, 3, '坏文件项应被过滤')
  assert.equal(recovered.files[0].path, '/w/x.js')
  assert.equal(recovered.files[1].binary, undefined, '非布尔 binary 应丢弃')
  assert.equal(recovered.files[1].oversized, true)
  assert.equal(recovered.files[2].binary, true)
  assert.equal(recoveredChanges.list('mixed', 3), null, 'files 非数组的条目应丢弃')
})
recoveredChanges.close()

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
check('GET state 带计划模式提示词摘要', () => {
  const planPrompt = stateRes.json.planPrompt
  assert.equal(typeof planPrompt.default, 'string'), '缺默认计划提示词'
  assert.ok(planPrompt.default.includes('enter_plan_mode'), '默认计划提示词未覆盖 enter_plan_mode')
  assert.ok(planPrompt.default.includes('返工成本高'), '默认计划提示词缺返工成本条件')
  assert.equal(planPrompt.default.includes('exit_plan_mode'), false, '默认提示词不应包含进入后的计划写法')
  assert.equal(planPrompt.default.includes('Plan模式行动指南'), false, '默认提示词不应包含本机工程化指南')
  assert.equal(planPrompt.effective, planPrompt.default)
  assert.equal(planPrompt.customized, false)
  assert.equal(planPrompt.maxChars, 8000)
})
check('GET state 带功能生效状态', () =>
  assert.deepEqual(stateRes.json.features, {
    suggest: true,
    optimize: true,
    surgery: true,
    'open-native': true,
    'turn-changes': true,
    'plan-auto-enter': true,
    find: true,
    rewind: true,
    'rewind-restore': false,
    'workspace-order': true,
    'interrupt-continue': true,
  }))
check('GET state 带置顶列表', () => assert.deepEqual(stateRes.json.pinnedWorkspaces, []))
check('GET state 带中断继续状态', () => {
  const cont = stateRes.json.continue
  assert.equal(cont.enabled, true)
  assert.equal(cont.retryCount, 0)
  assert.equal(cont.maxRetries, 20)
  assert.equal(cont.last, null)
})
check('GET state 返回名单模式与默认名单', () => {
  assert.equal(stateRes.json.settings.continueFilterMode, 'whitelist')
  assert.equal(stateRes.json.settings.continueWhitelist, DEFAULTS.continueWhitelist)
  assert.equal(stateRes.json.settings.continueBlacklist, DEFAULTS.continueBlacklist)
})

// /changes 路由：无记录 404、缺 sessionId 400；有记录时响应字段完整（独立 routes 实例喂数据）
const changesMissing = await call('/api/dsh-comfort/changes', 'GET', undefined, 'sessionId=session-unknown&seq=1')
check('GET changes 无记录返回 404', () => assert.equal(changesMissing.status, 404))
const changesNoSession = await call('/api/dsh-comfort/changes', 'GET', undefined, 'seq=1')
check('GET changes 缺 sessionId 返回 400', () => assert.equal(changesNoSession.status, 400))
{
  const { createRoutes } = await import(pathToFileURL(join(ROOT, 'src', 'routes.js')).href)
  const entry = { seq: 7, turn: 2, cwd: '/w', files: [{ path: '/w/a.js', display: 'a.js', added: 3, deleted: 1 }], total: 1, added: 3, deleted: 1 }
  const routes = createRoutes({
    getSettings: () => DEFAULTS,
    setSettings: () => {},
    persist: () => true,
    summary: () => ({}),
    changes: (sessionId, seq, turn) => (sessionId === 'sess-1' && (seq === 7 || turn === 2) ? entry : null),
    log: { info: () => {}, warn: () => {} },
  })
  const route = routes.find((item) => item.path === '/api/dsh-comfort/changes')
  const res = makeRes()
  await route.handler({ method: 'GET', url: '/api/dsh-comfort/changes?sessionId=sess-1&seq=7' }, res)
  check('GET changes 有记录返回完整字段', () => {
    assert.equal(res.status, 200)
    const json = JSON.parse(res.body)
    assert.equal(json.ok, true)
    assert.equal(json.seq, 7)
    assert.equal(json.turn, 2)
    assert.deepEqual(json.files, entry.files)
  })
  const resTurn = makeRes()
  await route.handler({ method: 'GET', url: '/api/dsh-comfort/changes?sessionId=sess-1&turn=2' }, resTurn)
  check('GET changes 支持按 turn 查询并回传 seq', () => {
    assert.equal(resTurn.status, 200)
    const json = JSON.parse(resTurn.body)
    assert.equal(json.seq, 7)
    assert.equal(json.turn, 2)
  })
  const resBad = makeRes()
  await route.handler({ method: 'GET', url: '/api/dsh-comfort/changes?sessionId=sess-1' }, resBad)
  check('GET changes 缺 seq 与 turn 返回 400', () => assert.equal(resBad.status, 400))
}
check('响应带 no-store', () => assert.equal(stateRes.headers['cache-control'], 'no-store'))

const offRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ openNative: false }))
check('POST set 返回 changed=true', () => assert.equal(offRes.json.changed, true))
check('POST set 后功能状态变化', () =>
  assert.deepEqual(offRes.json.features, {
    suggest: true,
    optimize: true,
    surgery: true,
    'open-native': false,
    'turn-changes': true,
    'plan-auto-enter': true,
    find: true,
    rewind: true,
    'rewind-restore': false,
    'workspace-order': true,
    'interrupt-continue': true,
  }))
check('POST set 已落盘', () => {
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal(onDisk.openNative, false)
})

const listRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({
  continueFilterMode: 'blacklist',
  continueWhitelist: 'TIMEOUT, QUOTA',
  continueBlacklist: 'QUOTA, CUSTOM',
}))
check('POST set 支持名单模式与白/黑名单', () => {
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.changed, true)
  assert.equal(listRes.json.settings.continueFilterMode, 'blacklist')
  assert.equal(listRes.json.settings.continueWhitelist, 'TIMEOUT, QUOTA')
  assert.equal(listRes.json.settings.continueBlacklist, 'QUOTA, CUSTOM')
})
const badModeRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ continueFilterMode: 'bogus' }))
check('POST set 拒绝非法名单模式', () => {
  assert.equal(badModeRes.json.changed, false)
  assert.equal(badModeRes.json.settings.continueFilterMode, 'blacklist')
})

const unknownRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ evil: true }))
check('未知键不改变设置', () => {
  assert.equal(unknownRes.json.changed, false)
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal('evil' in onDisk, false)
})

// 统一 /set 的嵌套命名空间补丁必须同步到三个并入模块，否则“显示已关、实际仍开”
const nestedSync = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({
  notify: { enabled: false },
  title: { injectGuidance: false },
  conditional: { enabled: false },
  doomLoop: { enabled: false },
}))
check('统一 /set 嵌套补丁落到摘要', () =>
  assert.deepEqual(nestedSync.json.modules, { notify: false, title: true, conditional: false, doomLoop: false }))
const syncedNotify = await call('/api/dsh-comfort/notify/state', 'GET')
const syncedTitle = await call('/api/dsh-comfort/title/state', 'GET')
const syncedRules = await call('/api/dsh-comfort/rules/state', 'GET')
const syncedDoom = await call('/api/dsh-comfort/doom-loop/state', 'GET')
check('统一 /set 嵌套补丁同步到提示音模块', () =>
  assert.equal(syncedNotify.json.settings.enabled, false))
check('统一 /set 嵌套补丁同步到会话标题模块', () =>
  assert.equal(syncedTitle.json.settings.injectGuidance, false))
check('统一 /set 嵌套补丁同步到条件规则模块', () =>
  assert.equal(syncedRules.json.settings.enabled, false))
check('统一 /set 嵌套补丁同步到死循环防护模块', () =>
  assert.equal(syncedDoom.json.settings.enabled, false))
await call('/api/dsh-comfort/set', 'POST', JSON.stringify({
  notify: { enabled: true },
  title: { injectGuidance: true },
  conditional: { enabled: true },
  doomLoop: { enabled: true },
}))
const restoredNotify = await call('/api/dsh-comfort/notify/state', 'GET')
const restoredTitle = await call('/api/dsh-comfort/title/state', 'GET')
const restoredRules = await call('/api/dsh-comfort/rules/state', 'GET')
const restoredDoom = await call('/api/dsh-comfort/doom-loop/state', 'GET')
check('嵌套补丁恢复后三个模块同步回开启', () => {
  assert.equal(restoredNotify.json.settings.enabled, true)
  assert.equal(restoredTitle.json.settings.injectGuidance, true)
  assert.equal(restoredRules.json.settings.enabled, true)
  assert.equal(restoredDoom.json.settings.enabled, true)
})

const doomSet = await call('/api/dsh-comfort/doom-loop/set', 'POST', JSON.stringify({ warnAbovePercent: 75, intervention: 'cut' }))
check('死循环防护 /set 落盘并返回新设置', () => {
  assert.equal(doomSet.status, 200)
  assert.equal(doomSet.json.ok, true)
  assert.equal(doomSet.json.changed, true)
  assert.equal(doomSet.json.settings.warnAbovePercent, 75)
  assert.equal(doomSet.json.settings.intervention, 'cut')
})
const doomState = await call('/api/dsh-comfort/doom-loop/state', 'GET')
check('死循环防护 /state 返回版本、设置与记录数组', () => {
  assert.equal(doomState.status, 200)
  assert.equal(doomState.json.version, pkg.version)
  assert.equal(doomState.json.settings.intervention, 'cut')
  assert.ok(Array.isArray(doomState.json.events))
})
const doomClear = await call('/api/dsh-comfort/doom-loop/events/clear', 'POST')
check('死循环防护 /events/clear 返回 ok 与事件数组', () => {
  assert.equal(doomClear.status, 200)
  assert.equal(doomClear.json.ok, true)
  assert.ok(Array.isArray(doomClear.json.events))
})
const doomNull = await call('/api/dsh-comfort/doom-loop/set', 'POST', 'null')
check('死循环防护 /set 拒绝 JSON null', () => {
  assert.equal(doomNull.status, 400)
  assert.equal(doomNull.json.ok, false)
})
const doomSoundBad = await call('/api/dsh-comfort/doom-loop/sound', 'POST', '{oops')
check('死循环防护 /sound 拒绝非法 JSON 且不播放', () => {
  assert.equal(doomSoundBad.status, 400)
  assert.equal(doomSoundBad.json.ok, false)
})
const doomSoundBig = await call('/api/dsh-comfort/doom-loop/sound', 'POST', 'x'.repeat(65537))
check('死循环防护 /sound 拒绝超大请求体', () => assert.equal(doomSoundBig.status, 413))
await call('/api/dsh-comfort/doom-loop/set', 'POST', JSON.stringify({ warnAbovePercent: 50, intervention: 'nudge' }))

const masterOff = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ enabled: false, openNative: true }))
check('总开关关闭时功能全部停用', () =>
  assert.deepEqual(masterOff.json.features, {
    suggest: false,
    optimize: false,
    surgery: false,
    'open-native': false,
    'turn-changes': false,
    'plan-auto-enter': false,
    find: false,
    rewind: false,
    'rewind-restore': false,
    'workspace-order': false,
    'interrupt-continue': false,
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

const tooBig = await call('/api/dsh-comfort/set', 'POST', 'x'.repeat(524289))
check('超大请求体返回 413', () => assert.equal(tooBig.status, 413))

// ── 连接准入（D36）：入口 guard 统一调用宿主 connection.requestRejection ──
connectionStub = undefined
const noServiceRes = await call('/api/dsh-comfort/state', 'GET')
check('宿主无 connection 服务时放行（兼容旧宿主）', () => assert.equal(noServiceRes.status, 200))

connectionStub = { requestRejection: () => 401 }
const unauthRes = await call('/api/dsh-comfort/state', 'GET')
check('未认证请求返回 401', () => assert.equal(unauthRes.status, 401))
check('401 带机器码与 no-store', () => {
  assert.equal(unauthRes.json.reason, 'unauthenticated')
  assert.equal(unauthRes.headers['cache-control'], 'no-store')
})

const beforeStored = JSON.parse(readFileSync(settingsPath(), 'utf8')).openNative
connectionStub = { requestRejection: () => 403 }
const forbiddenRes = await call('/api/dsh-comfort/set', 'POST', JSON.stringify({ openNative: !beforeStored }))
check('不可信来源返回 403 且不写设置', () => {
  assert.equal(forbiddenRes.status, 403)
  assert.equal(forbiddenRes.json.reason, 'forbidden')
  assert.equal(JSON.parse(readFileSync(settingsPath(), 'utf8')).openNative, beforeStored)
})

connectionStub = { requestRejection: () => undefined }
const admittedRes = await call('/api/dsh-comfort/state', 'GET')
check('准入通过后正常响应', () => assert.equal(admittedRes.status, 200))

connectionStub = undefined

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

const fileNoSession = await call('/api/dsh-comfort/rewind/file', 'GET', undefined, 'seq=6&index=0')
check('rewind/file 缺 sessionId 返回 400', () => {
  assert.equal(fileNoSession.status, 400)
  assert.equal(fileNoSession.json.reason, 'missing-session')
})

const fileBadIndex = await call('/api/dsh-comfort/rewind/file', 'GET', undefined, 'sessionId=s-1&seq=6')
check('rewind/file 缺 index 返回 400', () => {
  assert.equal(fileBadIndex.status, 400)
  assert.equal(fileBadIndex.json.reason, 'bad-request')
})

const fileNoService = await call('/api/dsh-comfort/rewind/file', 'GET', undefined, 'sessionId=s-1&seq=6&index=0')
check('rewind/file 无会话时返回 404 或 503', () => {
  assert.ok(fileNoService.status === 404 || fileNoService.status === 503, `意外状态 ${fileNoService.status}`)
})

const pinBad = await call('/api/dsh-comfort/workspace/pin', 'POST', JSON.stringify({ workspaceId: 'w-1' }))
check('workspace/pin 缺 pinned 返回 400', () => assert.equal(pinBad.status, 400))

const pinOk = await call('/api/dsh-comfort/workspace/pin', 'POST', JSON.stringify({ workspaceId: 'w-1', pinned: true }))
check('workspace/pin 置顶后返回列表', () => {
  assert.equal(pinOk.status, 200)
  assert.deepEqual(pinOk.json.pinnedWorkspaces, ['w-1'])
})

const unpinOk = await call('/api/dsh-comfort/workspace/pin', 'POST', JSON.stringify({ workspaceId: 'w-1', pinned: false }))
check('workspace/pin 取消置顶', () => assert.deepEqual(unpinOk.json.pinnedWorkspaces, []))
const holdBad = await call('/api/dsh-comfort/workspace/hold', 'POST', JSON.stringify({}))
check('workspace/hold 缺 held 返回 400', () => assert.equal(holdBad.status, 400))
const holdOn = await call('/api/dsh-comfort/workspace/hold', 'POST', JSON.stringify({ held: true, ttlMs: 5000 }))
check('workspace/hold 接受 held', () => {
  assert.equal(holdOn.status, 200)
  assert.equal(holdOn.json.held, true)
})
const holdOff = await call('/api/dsh-comfort/workspace/hold', 'POST', JSON.stringify({ held: false }))
check('workspace/hold 释放挂起', () => {
  assert.equal(holdOff.status, 200)
  assert.equal(holdOff.json.held, false)
})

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

check('旧 continueErrorCodes 合并进白名单并删除旧键', () => {
  writeFileSync(settingsPath(), JSON.stringify({
    continueEnabled: true,
    continueErrorCodes: 'custom_code, QUOTA',
  }))
  const loaded = loadSettings({ warn: () => {} }, DEFAULTS)
  assert.equal(loaded.continueFilterMode, 'whitelist')
  assert.equal(loaded.continueWhitelist.includes('TIMEOUT'), true)
  assert.equal(loaded.continueWhitelist.includes('custom_code'), true)
  assert.equal(loaded.continueWhitelist.includes('QUOTA'), true)
  assert.equal(loaded.continueBlacklist, DEFAULTS.continueBlacklist)
  assert.equal('continueErrorCodes' in loaded, false)
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  assert.equal('continueErrorCodes' in onDisk, false)
  assert.equal(onDisk.continueFilterMode, 'whitelist')
  assert.equal(onDisk.continueWhitelist.includes('custom_code'), true)
})

check('旧 continueErrorCodes 很长时合并结果不超上限且不回退默认丢旧码', () => {
  const legacy = Array.from({ length: 60 }, (_, i) => `legacy_${i}_` + 'x'.repeat(55)).join(', ')
  writeFileSync(settingsPath(), JSON.stringify({
    continueEnabled: true,
    continueErrorCodes: legacy,
  }))
  const loaded = loadSettings({ warn: () => {} }, DEFAULTS)
  assert.ok(loaded.continueWhitelist.length <= STRING_LIMITS.continueWhitelist, '合并后白名单超长')
  assert.ok(loaded.continueWhitelist.includes('TIMEOUT'), '默认白名单被整份丢弃')
  assert.ok(loaded.continueWhitelist.includes('legacy_0_'), '首条旧错误码被整份丢弃')
  assert.ok(!loaded.continueWhitelist.includes('legacy_59_'), '超限项不应塞入')
  assert.equal('continueErrorCodes' in loaded, false)
})

// ── 5. 客户端静态 ─────────────────────────────────────────────────────────
check('客户端模块 id 等于包名', () => assert.ok(src.includes(`id: '${pkg.name}'`)))
check('客户端声明 API 前缀', () => assert.ok(src.includes("const API = '/api/dsh-comfort'")))
check('客户端设置写入串行化（防失焦保存与模式切换并发覆盖）', () => {
  assert.ok(src.includes('let saveQueue = Promise.resolve()'), '缺少设置写入队列')
  assert.ok(src.includes('const result = saveQueue.then(run, run)'), 'save 未串行排队')
})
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
check('查找跳转有兜底与诊断', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes('scrollMarkIntoView'), '缺少按滚动容器定位')
  assert.ok(chunk.includes('diagnoseJump'), '缺少跳转失败诊断')
  assert.ok(chunk.includes('runSearch(state.query, state.regex, false)'), '高亮被重渲染擦除后未重扫')
})
check('折叠块命中先展开再跳转', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes("getAttribute('hidden') === 'until-found'"), '未识别宿主可展开的折叠块')
  assert.ok(chunk.includes("value !== 'until-found'"), '其它 hidden 未继续跳过（会搜到真正隐藏的内容）')
  assert.ok(chunk.includes('[aria-hidden="true"]'), '装饰性 aria-hidden 内容未跳过')
  assert.ok(chunk.includes("new Event('beforematch'"), '未派发宿主监听的 beforematch')
  assert.ok(chunk.includes('foldLayersOf'), '缺少折叠层收集')
  assert.ok(chunk.includes('recoverMark'), '展开后未重新定位命中')
  assert.ok(chunk.includes('find.expandFailed'), '展开失败没有提示')
  assert.ok(chunk.includes('高亮切分失败，跳过该节点'), '单个节点切分失败未隔离（会拖垮整次搜索）')
})
check('查找结果列表与过滤', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes('LIST_LIMIT'), '缺少结果列表条数上限')
  assert.ok(chunk.includes('CONTEXT_CHARS'), '缺少上下文截取长度')
  assert.ok(chunk.includes('previousSibling'), '上下文未从切分前的兄弟节点取')
  assert.ok(chunk.includes('data-comfort-find-item'), '缺少结果列表项标记')
  assert.ok(chunk.includes('roleOf'), '缺少角色判定')
  assert.ok(chunk.includes(`el.closest('[data-variant="think"]')`), '思维链未按思维链容器判定')
  assert.ok(chunk.includes('data-chat-flow-kind'), '未区分消息流类型')
  assert.ok(chunk.includes('ROLE_FILTERS'), '缺少角色过滤选项')
  assert.ok(chunk.includes('wordBoundary'), '缺少全词匹配')
  assert.ok(chunk.includes("caseSensitive ? 'g' : 'gi'"), '正则模式未跟随大小写开关')
  assert.ok(chunk.includes("key === 'arrowdown'"), '缺少列表键盘导航')
  assert.ok(chunk.includes('find.outsideList'), '激活项超出列表时没有提示')
  assert.ok(chunk.includes('width: BAR_WIDTH'), '查找条宽度未固定（内容变化会让条宽与位置跳动）')
  assert.ok(chunk.includes("boxSizing: 'border-box'"), '固定宽度未含内边距，会溢出计算')
  assert.ok(chunk.includes('scrollbarGutter'), '结果列表未预留滚动条槽位，会出现横向抖动')
  assert.ok(chunk.includes("gridTemplateColumns: '52px 64px"), '结果行前两列未定宽，摘要起点会跳')
  assert.ok(/function close \(\) \{[\s\S]*?entries: \[\]/.test(chunk), '关闭查找未清空结果条目（重开时列表与计数会矛盾）')
  assert.ok(/function close \(\) \{[\s\S]*?clearTimeout\(debounce\)/.test(chunk), '关闭查找未取消防抖（关闭后仍会插高亮）')
  assert.ok(/function runSearch \([\s\S]*?diagnosedJump = false/.test(chunk), '重扫未重置跳转诊断')
})
check('查找 chunk 总是加载且 deps 收敛', () => {
  const chunk = read('client.find.js')
  assert.ok(!/if \(featureOn\('find'\) && typeof require\.async/.test(src), '查找 chunk 仍按开关加载（首次关闭时启用需刷新页面）')
  assert.ok(src.includes("mod.mount(ctx, { t, featureOn, setting })"), '查找 chunk deps 未收敛')
  assert.ok(!src.includes('mod.mount(ctx, { h, S, C, t, featureOn, setting })'), '查找 chunk 仍在传未使用的样式依赖')
  assert.ok(chunk.includes('let featureOn = () => true'), 'chunk 缺少 featureOn 兜底')
  assert.ok(chunk.includes("if (typeof deps.featureOn === 'function') featureOn = deps.featureOn"), 'chunk 未接收 featureOn')
})
check('客户端初始设置键集完整', () => {
  for (const key of [
    'findList', 'findListLimit', 'findContextChars', 'rewindConfirm', 'rewindMaxFileMB',
    'autoOrderWorkspaces', 'autoOrderTurnEndOnly', 'autoOrderPauseOnHover',
    'continueFilterMode', 'continueWhitelist', 'continueBlacklist',
  ]) {
    assert.ok(src.includes(`        ${key}:`), `初始 settings 缺 ${key}`)
  }
})
check('客户端名单默认值与 DEFAULTS 一致', () => {
  assert.ok(src.includes(`continueFilterMode: '${DEFAULTS.continueFilterMode}'`), '客户端默认名单模式与 DEFAULTS 不一致')
  assert.ok(src.includes(`continueWhitelist: '${DEFAULTS.continueWhitelist}'`), '客户端默认白名单与 DEFAULTS 不一致')
  assert.ok(src.includes(`continueBlacklist: '${DEFAULTS.continueBlacklist}'`), '客户端默认黑名单与 DEFAULTS 不一致')
})
check('工作区排序支持悬停挂起与回合结束模式', () => {
  assert.ok(src.includes('installWorkspaceHoverHold'), '缺少侧栏悬停控制器')
  assert.ok(src.includes('data-sidebar-list-area'), '缺少侧栏列表锚点')
  assert.ok(src.includes('/workspace/hold'), '缺少悬停挂起路由调用')
  assert.ok(src.includes('autoOrderPauseOnHover'), '缺少悬停暂停设置键')
  assert.ok(src.includes('autoOrderTurnEndOnly'), '缺少回合结束设置键')
  assert.ok(src.includes('feature.workspaceOrder.pauseOnHover'), '缺少悬停暂停文案')
  assert.ok(src.includes('feature.workspaceOrder.turnEndOnly'), '缺少回合结束文案')
})
check('置顶标记卸载后不再插回', () => {
  assert.ok(src.includes('let pinsAlive = false'), '缺少置顶标记存活标志')
  assert.ok(src.includes('if (!pinsAlive) return'), '同步函数未检查存活标志')
  assert.ok(src.includes('if (pinObserver === null) return'), '微任务未检查 observer 是否已断开')
})
check('chunk 在 files 白名单里', () => {
  assert.ok(pkg.files.includes('client.find.js'))
  assert.ok(pkg.files.includes('client.rewind.js'))
  assert.ok(pkg.files.includes('client.turn-changes.js'))
})
check('历史改动 chunk 声明正确', () => {
  assert.ok(existsSync(join(ROOT, 'client.turn-changes.js')), '缺少 client.turn-changes.js')
  const chunk = read('client.turn-changes.js')
  assert.ok(chunk.includes(`id: '${pkg.name}'`), 'chunk id 与包名不一致')
  assert.ok(chunk.includes("chunk: 'client.turn-changes.js'"), 'chunk 名与文件名不一致')
  assert.ok(chunk.includes('return { mount }'), 'chunk 未导出 mount')
  assert.ok(chunk.includes("'conversation.chat.turnTail'"), '缺少 turnTail 槽位')
  assert.ok(chunk.includes('/api/dsh-comfort/changes'), '缺少插件改动列表路由')
  assert.ok(chunk.includes('/api/changes.summary'), '缺少宿主摘要探测')
  assert.ok(chunk.includes('TurnChangesTailWithSession'), '缺少 useSession 分流组件')
  assert.ok(chunk.includes('deliverables'), '未读取 TurnLocation deliverables 的 changes seq')
  assert.ok(chunk.includes('changeSeqOf'), '缺少 changeSeq 解析')
  assert.ok(chunk.includes('const target = absolutePath(cwd, filePath)'), '历史改动卡未按记录 cwd 还原绝对路径')
  assert.ok(chunk.includes('hostHasSummary(sessionId, changeSeq)'), '未用本轮 changes seq 探测宿主摘要')
  assert.ok(chunk.includes('if (entry !== null) cache.set(key, entry)'), '失败响应不应写入缓存')
  assert.ok(chunk.includes('turnNumber'), 'data-turn 应只取数字')
  assert.ok(chunk.includes('dcc-header'), '缺少原生卡片头部结构')
  assert.ok(chunk.includes('dcc-tile'), '缺少原生卡片图标块')
  assert.ok(chunk.includes('COLLAPSED_ROWS = 4'), '折叠行数与原生不一致')
  assert.ok(chunk.includes('turnChanges.all'), '缺少“全部 N 个文件”折叠按钮文案')
  assert.ok(chunk.includes("'data-changed-files': ''"), '缺少改动卡 DOM 契约（右键打开依赖）')
  assert.ok(chunk.includes('dsh-comfort-changes-style'), '缺少原生样式注入')
  assert.ok(chunk.includes("translate('turnChanges.binary')"), '缺少二进制文件文案')
  assert.ok(chunk.includes("translate('turnChanges.oversized')"), '缺少超大文件文案')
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
  assert.ok(chunk.includes('inputActions.setDraft'), '缺少宿主 setDraft 回填通道')
  assert.ok(chunk.includes('props.inputActions'), 'session 桥未读取宿主 inputActions')
  assert.ok(chunk.includes('remote.session'), '缺少远程会话通道')
  assert.ok(chunk.includes('session.attachment'), '图片回填未走宿主 remote 通道')
  assert.ok(chunk.includes('refillAttachments'), '缺少附件回填')
  assert.ok(chunk.includes('new DataTransfer()'), '缺少附件粘贴通道')
  assert.ok(chunk.includes('restoreNoticeOf'), '缺少恢复结果文案')
  assert.ok(chunk.includes('showToast'), '缺少恢复结果提示')
  assert.ok(chunk.includes('ensureCandidatesForTurn'), '缺少新回合的候选补拉')
  assert.ok(chunk.includes('lastTailSeq'), '缺少回合结束时的候选补拉')
  assert.ok(chunk.includes("attributeFilter: ['data-chat-turn']"), '未监听回合号属性变化')
  assert.ok(chunk.includes('scheduleUnmappedRetry'), '缺少回合号缺失时的重扫')
  assert.ok(chunk.includes('diagnoseUnmappedRow'), '缺少回合号缺失时的诊断')
  assert.ok(chunk.includes('pairUnmappedRow'), '缺少无回合号消息的唯一配对')
  assert.ok(chunk.includes('all[all.length - 1] !== rows[0]'), '配对未限制为最后一条用户行')
  assert.ok(chunk.includes('rewind.actionLatest'), '缺少“撤回最新一条”提示')
  assert.ok(chunk.includes('rewindFailureReason'), '缺少撤回失败原因映射')
  assert.ok(chunk.includes('rewind.attachmentSkipped'), '缺少过大文件跳过提示')
  assert.ok(chunk.includes('void refreshCuts()'), '缺少并发撤回后的全量校正')
  assert.ok(chunk.includes('res.status === 413'), '未处理文件超限响应')
  assert.ok(chunk.includes('data-comfort-rewind-btn'), '缺少按钮幂等标记')
  assert.ok(chunk.includes('data-confirm'), '缺少二次确认状态')
  assert.ok(chunk.includes('rewind.confirmHint'), '缺少撤回范围提示')
  assert.ok(chunk.includes('reference.className'), '未对齐宿主按钮样式')
  assert.ok(chunk.includes('requestSession'), '缺少会话切换保护')
  assert.ok(chunk.includes('messageIdToSeq.has(messageId)'), 'user-actions 按钮未按候选可用性过滤')
  assert.ok(chunk.includes('notifyCandidatesChanged'), '缺少候选刷新通知')
  assert.ok(chunk.includes('slotDeclared'), '缺少槽位已声明标志（双按钮根因）')
  assert.ok(chunk.includes('slotHandlesSeq'), '缺少槽位接管判定')
  assert.ok(chunk.includes('if (slotHandlesSeq(turnSeq)) return false'), 'DOM 注入未按槽位互斥')
  assert.ok(chunk.includes('if (slotHandlesSeq(seq)) return'), '无回合号配对未按槽位互斥')
  assert.ok(chunk.includes('data-comfort-rewind-dom'), '缺少 DOM 注入专属标记')
})
check('卡片右键打开走 desktopFiles 且保留旧宿主回退', () => {
  assert.ok(src.includes('remote.desktopFiles'), '缺少 remote.desktopFiles 注入')
  assert.ok(src.includes('desktopFiles.open({ path })'), '缺少 desktopFiles.open 调用')
  assert.ok(src.includes('session.openWorkspacePath({ path })'), '缺少旧宿主回退通道')
  assert.ok(src.includes("ctx.inject(['remote', 'remote.desktopFiles']"), '未做可选注入（旧宿主仍要能激活）')
})
check('主模块用 require.async 加载 chunk', () =>
  assert.ok(src.includes("require.async('./client.find.js')")))
check('chunk 加载失败有兜底', () => assert.ok(src.includes('查找功能加载失败')))
check('设置页提供数值滑条与预览', () => {
  assert.ok(src.includes('feature.rewindRestore.maxSize'), '缺少上限标签')
  assert.ok(src.includes('DEFAULT_MAX_FILE_MB'), '缺少默认上限常量')
  assert.ok(src.includes('rewindMaxFileMB'), '缺少上限设置键')
  assert.ok(src.includes('Slider'), '缺少滑条组件')
  assert.ok(src.includes('numberSlider'), '缺少数值滑条工厂')
  assert.ok(src.includes('const [preview'), '缺少拖动中的本地值')
  assert.ok(src.includes('flashTimer'), '提示条定时器未单例化（拖动会抖）')
  assert.ok(src.includes('scheduleSave'), '滑条未防抖保存')
  assert.ok(src.includes('pendingSaves'), '滑条拖拽值未记录')
})
check('设置页暴露查找外观与撤回确认', () => {
  assert.ok(src.includes("'findListLimit'"), '缺少列表条数设置')
  assert.ok(src.includes("'findContextChars'"), '缺少上下文长度设置')
  assert.ok(src.includes("featureToggle('findList'"), '缺少结果列表开关')
  assert.ok(src.includes("featureToggle('rewindConfirm'"), '缺少撤回二次确认开关')
  assert.ok(src.includes('DEFAULT_FIND_LIST_LIMIT'), '缺少条数默认值')
  assert.ok(src.includes('DEFAULT_FIND_CONTEXT_CHARS'), '缺少上下文默认值')
  assert.ok(src.includes('function setting ('), '缺少配置读取器')
  assert.ok(src.includes('setting })'), '配置读取器未传给 chunk')
})
check('查找 chunk 读设置而不是快照', () => {
  const chunk = read('client.find.js')
  assert.ok(chunk.includes("readSetting('findListLimit'"), '列表条数未读设置')
  assert.ok(chunk.includes("readSetting('findContextChars'"), '上下文长度未读设置')
  assert.ok(chunk.includes("readSetting('findList'"), '结果列表开关未读设置')
  assert.ok(chunk.includes('deps.setting'), 'mount 未接收配置读取器')
})
check('撤回二次确认受设置控制', () => {
  const chunk = read('client.rewind.js')
  assert.ok(chunk.includes('confirmEnabled'), '缺少二次确认开关读取')
  assert.ok(chunk.includes("readSetting('rewindConfirm'"), '未读 rewindConfirm')
  assert.ok(chunk.includes('deps.setting'), 'mount 未接收配置读取器')
})
check('数值配置范围与设置页一致', () => {
  assert.deepEqual(NUMBER_LIMITS.findListLimit, { min: 20, max: 500 })
  assert.deepEqual(NUMBER_LIMITS.findContextChars, { min: 20, max: 200 })
  assert.deepEqual(NUMBER_LIMITS.continueMaxRetries, { min: 1, max: 100 })
  assert.ok(src.includes('20, 500, DEFAULT_FIND_LIST_LIMIT'), '条数滑条范围与宿主不一致')
  assert.ok(src.includes('20, 200, DEFAULT_FIND_CONTEXT_CHARS'), '上下文滑条范围与宿主不一致')
  assert.ok(src.includes('1, 100, 20'), '中断继续滑条范围与宿主不一致')
})
check('设置页提供中断继续卡片', () => {
  assert.ok(src.includes("featureCard('interrupt-continue'"), '缺少中断继续卡片')
  assert.ok(src.includes('h(ChipGroup'), '缺少白名单/黑名单模式切换')
  assert.ok(src.includes('continueFilterMode'), '缺少名单模式设置键')
  assert.ok(src.includes('continueWhitelist'), '缺少白名单输入')
  assert.ok(src.includes('continueBlacklist'), '缺少黑名单输入')
  assert.ok(src.includes('maxLength: MAX_CONTINUE_LIST_CHARS'), '名单输入缺长度上限')
  assert.ok(src.includes('continueMaxTokens'), '缺少截断续跑开关')
  assert.ok(src.includes('feature.continue.last'), '缺少最近一次续跑显示')
})
check('设置页首页模式：3 组 14 张功能卡与入口映射', () => {
  const groupsMatch = src.match(/const HOME_GROUPS = \[([\s\S]*?)\n    \]/)
  assert.ok(groupsMatch, '找不到 HOME_GROUPS')
  const groups = [...groupsMatch[1].matchAll(/\{\s*id: '(simple|llm|other)',\s*titleKey: '([^']+)',\s*cards: \[([\s\S]*?)\],\s*\}/g)]
    .map((m) => ({
      id: m[1],
      titleKey: m[2],
      cards: [...m[3].matchAll(/id: '([^']+)', titleKey: '([^']+)', descKey: '([^']+)', page: '([^']+)', source: '([^']+)', stateKey: '([^']+)'/g)]
        .map((c) => ({ id: c[1], titleKey: c[2], descKey: c[3], page: c[4], source: c[5], stateKey: c[6] })),
    }))
  assert.deepEqual(groups.map((g) => g.id), ['simple', 'llm', 'other'], '首页分组应为简单功能 / 调用 LLM 的功能 / 其他功能')
  assert.deepEqual(groups.map((g) => g.titleKey), ['home.group.simple', 'home.group.llm', 'home.group.other'], '首页分组标题键顺序错误')
  assert.deepEqual(groups.map((g) => g.cards.length), [5, 3, 6], '首页卡片数应为 5 / 3 / 6（共 14）')
  const expected = [
    ['simple', ['open-native', 'turn-changes', 'find', 'rewind', 'workspace-order']],
    ['llm', ['suggest', 'optimize', 'surgery']],
    ['other', ['plan-mode', 'interrupt-continue', 'notify', 'title', 'conditional', 'doomLoop']],
  ]
  for (let i = 0; i < expected.length; i++) {
    assert.deepEqual(groups[i].cards.map((c) => c.id), expected[i][1], `${expected[i][0]} 组卡片缺漏或顺序错误`)
  }
  const byId = Object.fromEntries(groups.flatMap((g) => g.cards.map((c) => [c.id, c])))
  const pageMap = {
    'open-native': 'simple',
    'turn-changes': 'simple',
    find: 'simple',
    rewind: 'simple',
    'workspace-order': 'simple',
    suggest: 'llm',
    optimize: 'llm',
    surgery: 'surgery',
    'plan-mode': 'plan-mode',
    'interrupt-continue': 'interrupt-continue',
    notify: 'notify',
    title: 'title',
    conditional: 'conditional',
    doomLoop: 'doomLoop',
  }
  for (const [id, page] of Object.entries(pageMap)) assert.equal(byId[id].page, page, `${id} 卡片目标页错误`)
  for (const id of ['notify', 'title', 'conditional', 'doomLoop']) assert.equal(byId[id].source, 'module', `${id} 状态应取 modules`)
  for (const id of ['open-native', 'turn-changes', 'find', 'rewind', 'workspace-order', 'suggest', 'optimize', 'surgery', 'plan-mode', 'interrupt-continue']) {
    assert.equal(byId[id].source, 'feature', `${id} 状态应取 features`)
  }
  assert.equal([byId.suggest.stateKey, byId.optimize.stateKey, byId.surgery.stateKey, byId['plan-mode'].stateKey].join(','), 'suggest,optimize,surgery,plan-auto-enter', 'LLM / 计划模式状态键错误')
  for (const card of Object.values(byId)) {
    for (const key of [card.titleKey, card.descKey]) {
      const pattern = new RegExp(`'${key.replace(/\./g, '\\.')}':`, 'g')
      assert.ok((src.match(pattern) || []).length >= 2, `主语字典缺少中英文案 ${key}`)
    }
  }
  for (const key of ['home.nav', 'home.group.simple', 'home.group.llm', 'home.group.other', 'home.back', 'home.enter', 'home.open', 'home.statusOn', 'home.statusOff', 'home.count']) {
    const pattern = new RegExp(`'${key.replace(/\./g, '\\.')}':`, 'g')
    assert.ok((src.match(pattern) || []).length >= 2, `主页字典缺少中英文案 ${key}`)
  }
  assert.ok(src.includes("'home.group.llm': '调用 LLM 的功能'") && src.includes("'home.group.llm': 'Features that call an LLM'"), 'LLM 分组标题缺中英文案')
  assert.ok(src.includes("id: 'suggest', titleKey: 'home.card.suggest.title'") && src.includes("id: 'optimize', titleKey: 'home.card.optimize.title'"), 'LLM 卡片标题键错误')
  const cardStart = src.indexOf('const homeCard =')
  const cardEnd = src.indexOf('const groupCount =')
  assert.ok(cardStart > 0 && cardEnd > cardStart, '找不到 homeCard 渲染函数')
  const cardSlice = src.slice(cardStart, cardEnd)
  assert.ok(cardSlice.includes("h('button', {") && cardSlice.includes("type: 'button'"), '首页卡片应为原生 button')
  assert.ok(cardSlice.includes("'data-comfort-home-card'") && cardSlice.includes("onClick: () => setView(card.page)"), '首页卡片缺入口标记或点击切换')
  assert.equal(cardSlice.includes('Toggle'), false, '首页卡片不应包含开关')
  assert.ok(src.includes("gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))'"), '首页网格应为两列自适应布局')
  assert.ok(src.includes("gridTemplateRows: 'auto 1fr auto'") && !src.includes("alignContent: 'start'"), '首页卡片应把底部操作栏固定到底部')
  assert.ok(src.includes("homeCardFoot: { display: 'flex', alignItems: 'center'"), '首页卡片底部栏应垂直居中')
  assert.ok(src.includes("h('h4', { style: S.homeGroupTitle }") && src.includes('cardStatusText(card)'), '首页分组小标题或状态渲染缺失')
  assert.ok(src.includes("const [view, setView] = useState('home')") && src.includes('function DetailNav') && src.includes('function DetailShell') && src.includes("'data-comfort-detail-nav'") && src.includes('pageLabel(view)'), '详情页返回首页导航或共用详情壳缺失')
  assert.equal((src.match(/'data-comfort-home-back'/g) || []).length, 1, '返回首页按钮应只在 DetailNav 中渲染一次')
  assert.ok(src.includes('function BackArrowIcon') && src.includes("stroke: 'currentColor'"), '返回按钮应为跟随主题色的左箭头图标')
  const navStart = src.indexOf('function DetailNav')
  const navEnd = src.indexOf('function DetailShell')
  assert.ok(navStart > 0 && navEnd > navStart, '找不到 DetailNav')
  const navSlice = src.slice(navStart, navEnd)
  assert.ok(navSlice.includes("'aria-label': t('home.back')") && navSlice.includes("title: t('home.back')"), '返回箭头按钮缺少无障碍名称或悬停提示')
  assert.ok(navSlice.includes('h(BackArrowIcon, { size: 16 })') && !navSlice.includes("}, t('home.back'))"), '返回按钮不应再显示文字')
  const shellStart = src.indexOf('function DetailShell')
  const settingsStart = src.indexOf('function SettingsCard')
  assert.ok(shellStart > 0 && settingsStart > shellStart, '找不到 DetailShell / SettingsCard')
  const shellSlice = src.slice(shellStart, settingsStart)
  assert.ok(shellSlice.includes('h(DetailNav, { title, onBack })') && shellSlice.includes('notice || null'), 'DetailShell 未渲染返回栏或提示槽位')
  assert.ok(shellSlice.indexOf('h(DetailNav, { title, onBack })') < shellSlice.indexOf('notice || null'), 'DetailShell 应把提示条放在返回栏之后')
  assert.ok(shellSlice.includes('hidden: !active') && shellSlice.includes('children,'), 'DetailShell 应常驻面板并用 hidden 切换')
  const detailUse = src.slice(settingsStart)
  const shellUseAt = detailUse.indexOf('h(DetailShell, {')
  const simpleAt = detailUse.indexOf("pagePanel('simple'")
  const conditionalAt = detailUse.indexOf("pagePanel('conditional'")
  const doomLoopAt = detailUse.indexOf("pagePanel('doomLoop'")
  assert.ok(shellUseAt > 0 && simpleAt > shellUseAt && conditionalAt > simpleAt && doomLoopAt > conditionalAt, '详情面板未包进共用 DetailShell')
  assert.ok(detailUse.includes('notice: noticeNode') && detailUse.includes("view === 'home' ? noticeNode : null"), '页面级保存提示未接入详情壳或首页')
  assert.ok(src.includes('ensureExtraPanel(view)'), '懒加载未改为按 view 触发')
})
check('设置页详情页保留 9 个面板且无标签栏残留', () => {
  const pagesMatch = src.match(/const SETTINGS_PAGES = \[([\s\S]*?)\n    \]/)
  assert.ok(pagesMatch, '找不到 SETTINGS_PAGES')
  const pages = [...pagesMatch[1].matchAll(/\['([^']+)',\s*'([^']+)'\]/g)].map((m) => [m[1], m[2]])
  assert.deepEqual(pages, [
    ['simple', 'tab.simple'],
    ['plan-mode', 'tab.plan'],
    ['interrupt-continue', 'tab.continue'],
    ['surgery', 'tab.surgery'],
    ['llm', 'tab.llm'],
    ['notify', 'tab.notify'],
    ['title', 'tab.title'],
    ['conditional', 'tab.conditional'],
    ['doomLoop', 'tab.doomLoop'],
  ], 'SETTINGS_PAGES 应为九详情页且顺序固定')
  for (const key of ['tab.simple', 'tab.plan', 'tab.continue', 'tab.surgery', 'tab.llm', 'tab.notify', 'tab.title', 'tab.conditional', 'tab.doomLoop']) {
    assert.ok(src.includes(`'${key}'`), `缺少详情页标题文案 ${key}`)
  }
  for (const old of ["'tab.find'", "'tab.rewind'", "'tab.workspace'"]) {
    assert.equal(src.includes(old), false, `旧标签文案残留 ${old}`)
  }
  assert.ok(src.includes("'tab.surgery': '上下文自压缩'"), '上下文自压缩文案缺失')
  assert.ok(src.includes("'planMode.cardTitle': '自动进入计划模式'"), '计划模式卡标题应为自动进入计划模式')
  assert.ok(src.includes("'tab.llm': 'LLM 辅助'"), 'LLM 辅助文案未精简')
  assert.ok(src.includes("'tab.plan': '计划模式'") && src.includes("'tab.plan': 'Plan mode'"), '计划模式缺中英文文案')
  assert.ok(src.includes("'tab.llm': 'LLM assist'"), 'LLM 辅助缺英文文案')
  for (const old of ["'planMode.cardTitle': '计划模式'", "'tab.llm': 'LLM 体验优化'", "'tab.llmLoading': '正在加载 LLM 体验优化…'", "'tab.surgeryLoading': '正在加载上下文自压缩…'"]) {
    assert.equal(src.includes(old), false, `旧标签/加载文案残留 ${old}`)
  }
  assert.equal((src.match(/pagePanel\('/g) || []).length, 9, 'pagePanel 数量应为 9')
  const panelStart = (id) => src.indexOf(`pagePanel('${id}'`)
  const ids = ['simple', 'plan-mode', 'interrupt-continue', 'surgery', 'llm', 'notify', 'title', 'conditional', 'doomLoop']
  const positions = ids.map(panelStart)
  for (let i = 0; i < ids.length; i++) assert.ok(positions[i] > 0, `缺少详情面板 ${ids[i]}`)
  for (let i = 1; i < positions.length; i++) assert.ok(positions[i] > positions[i - 1], `详情面板顺序错误：${ids[i]}`)
  const simpleSlice = src.slice(positions[0], positions[1])
  const planSlice = src.slice(positions[1], positions[2])
  const simpleCards = ["featureCard('open-native'", "featureCard('turn-changes')", "featureCard('find'", "featureCard('rewind'", "featureCard('workspace-order'"]
  let lastCardAt = -1
  for (const card of simpleCards) {
    const at = simpleSlice.indexOf(card)
    assert.ok(at > lastCardAt, `简单功能详情缺卡片或顺序错误：${card}`)
    lastCardAt = at
  }
  assert.equal(simpleSlice.includes('planMode.cardTitle'), false, '计划模式卡不应留在简单功能详情内')
  assert.ok(planSlice.includes("title: t('planMode.cardTitle')"), '计划模式详情缺计划模式卡')
  assert.ok(planSlice.includes("featureToggle('planAutoEnterEnabled'") && planSlice.includes("featureToggle('planSuppressSidebarOpen'"), '计划模式详情缺两个开关')
  assert.ok(planSlice.includes("'data-comfort-plan-prompt'") && planSlice.includes('maxLength: planPromptMax'), '计划模式详情缺提示词文本框')
  assert.ok(planSlice.includes('planMode.promptReset') && src.includes('planPrompt: j.planPrompt'), '客户端未同步提示词摘要或恢复默认')
  for (const oldPanel of ["tabPanel('find'", "tabPanel('rewind'", "tabPanel('workspace-order'"]) {
    assert.equal(src.includes(oldPanel), false, `旧标签面板残留 ${oldPanel}`)
  }
  assert.ok(src.includes("h(llmPanel.Component, { view: 'surgery' })") && src.includes("h(llmPanel.Component, { view: 'llm' })"), 'LLM 面板未按视图拆分')
  assert.ok(src.includes('toggle: h(Inline'), '总开关未在页头')
  assert.ok(src.includes("role: 'region'") && src.includes("'aria-label': pageLabel(id)"), '详情面板缺少 region 语义或标题标签')
  assert.equal(src.includes('TabBar'), false, '旧 TabBar 残留')
  assert.equal(/role: 'tab(?:list|panel)?'/.test(src), false, '旧标签 ARIA 残留')
  assert.equal(src.includes("'aria-selected'") || src.includes("'aria-controls'"), false, '旧标签关联属性残留')
  assert.equal(src.includes('ensureSettingsStyle'), false, '旧标签 hover 样式残留')
  assert.equal(src.includes('FEATURE_GRID'), false, '旧两列网格残留')
  assert.ok(src.includes("'./client.notify.js'") && src.includes("'./client.title.js'") && src.includes("'./client.conditional.js'") && src.includes("'./client.doom-loop.js'"), '并入面板的懒加载接线缺失')
})
check('并入的三个设置面板不再嵌套 Page 页头并响应总开关', () => {
  assert.ok(src.includes('h(snap.Component, { globalEnabled: enabled })'), '主客户端未向并入面板传总开关状态')
  for (const file of ['client.notify.js', 'client.title.js', 'client.conditional.js', 'client.doom-loop.js']) {
    const text = read(file)
    assert.equal(text.includes('return h(Page,'), false, `${file} 仍渲染独立 Page 页头`)
    assert.ok(text.includes('props.globalEnabled'), `${file} 未接收全局总开关状态`)
  }
})
check('提示音并入后仍把 patch 初值传入模块', () => {
  assert.ok(read('index.js').includes('patchSettings: options.notify'), 'index.js 未把解析后的 notify patch 初值传给 applyNotify')
})
check('主客户端保存并入模块的启停摘要', () => {
  const count = (src.match(/modules: j\.modules \|\| state\.modules \|\| \{\}/g) || []).length
  assert.equal(count, 2, 'refresh 与 save 都应保存 /state 返回的 modules')
  assert.ok(src.includes('modules: {}'), '初始 state 缺 modules 兜底')
})
check('主入口把统一 /set 的嵌套命名空间推给三个模块', () => {
  for (const call of [
    'notifyHandle.syncSettings(next.notify)',
    'conditionalHandle.syncSettings(next.conditional)',
    'titleHandle.syncSettings(next.title)',
  ]) assert.ok(entry.includes(call), `index.js 缺少 ${call}`)
})
check('VERSION 单一来源', () => {
  assert.ok(read('src/version.js').includes(`VERSION = '${pkg.version}'`), 'src/version.js 与 package.json 版本不一致')
  for (const f of ['src/constants.js', 'src/title/constants.js', 'src/conditional/constants.js', 'src/notify/host.js', 'src/doom-loop/constants.js']) {
    assert.equal(/VERSION\s*=\s*'/.test(read(f)), false, `${f} 仍定义 VERSION 常量`)
  }
})
check('旧整份读写函数不再残留（防止误写统一设置）', () => {
  for (const f of ['src/conditional/rules.js', 'src/title/settings.js']) {
    assert.equal(/function (loadSettings|saveSettings)\b/.test(read(f)), false, `${f} 仍残留旧整份读写函数`)
  }
})
check('并入 chunk 的 locale 注册都走 ctx.effect', () => {
  for (const f of ['client.notify.js', 'client.title.js', 'client.conditional.js', 'client.doom-loop.js']) {
    assert.ok(/ctx\.effect\(\(\) => ctx\.locale\.register\(NS/.test(read(f)), `${f} 的 locale 注册未包 ctx.effect`)
  }
})
check('提示音高级项文案与合并后现状一致', () => {
  const chunk = read('client.notify.js')
  assert.equal(chunk.includes('在 cordis.patch.yml 里，改动需重启 DSH'), false, '旧文案仍宣称高级项可在 patch 配置')
  assert.ok(chunk.includes('合并后暂不支持在 cordis.patch.yml 配置'), '中文文案未说明合并后不支持配置')
  assert.ok(chunk.includes('not configurable via cordis.patch.yml after the merge'), '英文文案未说明合并后不支持配置')
})
check('历史轮改动文件开关接到显示门控', () => {
  const tail = read('client.turn-changes.js')
  assert.ok(tail.includes("featureOn('turn-changes')"), '持久改动卡未读取显示开关')
  assert.ok(tail.includes('props.subscribe'), '未订阅设置变化，开关不能即时生效')
  assert.ok(tail.includes('if (!enabled) return null'), '开关关闭时未隐藏持久改动卡')
  assert.ok(src.includes("mod.mount(ctx, { t, featureOn, subscribe: subscribeState })"), '主客户端未向改动卡 chunk 传开关与订阅')
  for (const key of ['turnChangesEnabled', 'planAutoEnterEnabled']) {
    assert.ok(src.includes(key), `主客户端缺设置键 ${key}`)
    assert.ok(DEFAULTS[key] === true, `${key} 默认值应为 true`)
  }
})
check('不自动在侧边栏打开计划开关接到守卫 chunk', () => {
  const guard = read('client.plan-sidebar.js')
  assert.ok(guard.includes("dsh-resource://plan/") && guard.includes("dsh-resource://plan-review/"), '守卫未限定计划资源地址')
  assert.ok(guard.includes('planSuppressSidebarOpen'), '守卫未读取 settings 开关')
  assert.ok(guard.includes("addEventListener('click'") && guard.includes('userInitiated'), '守卫未区分手动点击与自动打开')
  assert.ok(guard.includes('sidebarRight') && guard.includes('openResource'), '守卫未接入 sidebarRight.openResource')
  assert.ok(src.includes("require.async('./client.plan-sidebar.js')"), '主客户端未加载计划侧栏守卫')
})
check('客户端文件均可编译', () => {
  for (const file of ['client.js', 'client.find.js', 'client.rewind.js', 'client.turn-changes.js', 'client.plan-sidebar.js']) {
    assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }), `${file} 语法错误`)
  }
})
check('文件回读路由带同源校验', () => {
  const routes = read('src/routes-rewind.js')
  const start = routes.indexOf("path: '/api/dsh-comfort/rewind/file'")
  assert.ok(start > 0, '缺少 file 路由')
  assert.ok(routes.slice(start, start + 600).includes('requireSameOrigin'), 'file 路由缺同源校验')
})
check('设置页提供工作区自动排序卡片', () => {
  assert.ok(src.includes('feature.workspaceOrder.title'), '缺少工作区排序标题')
  assert.ok(src.includes('autoOrderWorkspaces'), '缺少工作区排序设置键')
})
check('工作区右键菜单注册置顶动作', () => {
  assert.ok(src.includes("target: 'workspace'"), '缺少工作区菜单目标')
  assert.ok(src.includes("'dsh-comfort.workspace-pin'"), '缺少置顶菜单项')
  assert.ok(src.includes('comfort.workspace.pin'), '缺少置顶图标 key')
  assert.ok(src.includes('setWorkspacePinned'), '缺少置顶写操作')
})
check('置顶项目有视觉标记', () => {
  assert.ok(src.includes('data-comfort-workspace-pin'), '缺少图钉标记')
  assert.ok(src.includes('data-comfort-pinned'), '缺少置顶行属性')
  assert.ok(src.includes('syncWorkspacePinMarks'), '缺少标记同步')
  assert.ok(src.includes("'workspace.pinned'"), '缺少置顶 tooltip 文案')
})
check('宿主侧挂载工作区自动排序', () => {
  const entry = read('index.js')
  assert.ok(entry.includes('createWorkspaceOrder'), '未挂载工作区排序')
  assert.ok(entry.includes('workspaceRegistry'), '未读取工作区注册表')
})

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
