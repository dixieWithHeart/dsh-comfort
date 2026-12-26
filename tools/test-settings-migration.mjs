/**
 * 统一设置与旧数据迁移测试（dsh-comfort 0.30.0 并入三插件）。
 * 覆盖：旧三个设置文件合并进 dsh-comfort.json 的命名空间、旧文件不改、
 * 重复加载幂等、已有命名空间优先、损坏旧文件回退默认、审计与条件统计换名迁移。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const log = { info: () => {}, warn: () => {} }
let passed = 0
async function check (name, fn) {
  await fn()
  passed++
  console.log(`ok  ${name}`)
}

function newHome () {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfort-migrate-'))
  process.env.DSH_HOME = home
  return home
}
function writeJson (file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

const { resolveOptions, loadSettings, readSavedSettings, sanitize } = await import('../src/settings.js')
const { DEFAULTS } = await import('../src/constants.js')
const { auditPath, legacyAuditPath, loadAudit } = await import('../src/title/audit.js')
const conditionalStats = await import('../src/conditional/stats.js')

const home = newHome()
const legacyNotify = {
  enabled: false,
  soundset: 'wood',
  kinds: { finished: false },
  minIntervalMs: 123,
  toast: { enabled: true, kinds: ['finished'], title: '旧标题' },
}
const legacyTitle = { enabled: false, maxBytes: 64, showProviderTitles: false, injectGuidance: false, toolDescription: '旧描述' }
const legacyConditional = {
  enabled: false,
  rules: [{
    id: 'r1', name: '规则', enabled: true, scope: { type: 'global' }, match: 'all',
    conditions: [{ type: 'turn', op: 'gte', value: 1 }],
    action: { text: '你好', once: false, cooldownTurns: 0 },
  }],
}
writeJson(path.join(home, 'dsh-comfort.json'), { enabled: true, openNative: false })
writeJson(path.join(home, 'dsh-notify-chime.json'), legacyNotify)
writeJson(path.join(home, 'dsh-session-title-rules.json'), legacyTitle)
writeJson(path.join(home, 'dsh-conditional-rules.json'), legacyConditional)
const legacyBytes = new Map(['dsh-notify-chime.json', 'dsh-session-title-rules.json', 'dsh-conditional-rules.json']
  .map((name) => [name, fs.readFileSync(path.join(home, name), 'utf8')]))

const defaults = resolveOptions({})

await check('旧设置合并为 notify / title / conditional 命名空间', () => {
  const loaded = loadSettings(log, defaults)
  assert.equal(loaded.openNative, false, '原 dsh-comfort 基础键应保留')
  assert.equal(loaded.notify.enabled, false)
  assert.equal(loaded.notify.soundset, 'wood')
  assert.deepEqual(loaded.notify.kinds.finished, false)
  assert.equal(loaded.notify.minIntervalMs, 123)
  assert.equal(loaded.notify.toast.title, '旧标题')
  assert.equal(loaded.title.enabled, false)
  assert.equal(loaded.title.maxBytes, 64)
  assert.equal(loaded.title.toolDescription, '旧描述')
  assert.equal(loaded.conditional.enabled, false)
  assert.equal(loaded.conditional.rules.length, 1)
  assert.equal(loaded.conditional.rules[0].action.text, '你好')
})

await check('旧文件未被修改', () => {
  for (const [name, before] of legacyBytes) {
    assert.equal(fs.readFileSync(path.join(home, name), 'utf8'), before, `${name} 被改动`)
  }
})

await check('统一文件落盘且二次加载幂等', () => {
  const saved = readJson(path.join(home, 'dsh-comfort.json'))
  assert.equal(saved.openNative, false)
  assert.equal(saved.notify.soundset, 'wood')
  assert.equal(saved.title.maxBytes, 64)
  assert.equal(saved.conditional.rules[0].id, 'r1')
  const again = loadSettings(log, defaults)
  assert.deepEqual(again, loadSettings(log, defaults))
})

await check('已存在的命名空间优先于旧文件', () => {
  const current = readJson(path.join(home, 'dsh-comfort.json'))
  current.notify = { ...current.notify, soundset: 'chime', enabled: true }
  writeJson(path.join(home, 'dsh-comfort.json'), current)
  const loaded = loadSettings(log, defaults)
  assert.equal(loaded.notify.soundset, 'chime')
  assert.equal(loaded.notify.enabled, true)
  assert.equal(loaded.title.enabled, false, '其他缺失命名空间仍可补齐')
})

await check('损坏旧文件只回退该模块默认值', () => {
  const h = newHome()
  fs.writeFileSync(path.join(h, 'dsh-notify-chime.json'), '{broken')
  writeJson(path.join(h, 'dsh-conditional-rules.json'), legacyConditional)
  const loaded = loadSettings(log, defaults)
  assert.equal(loaded.notify.enabled, DEFAULTS.notify.enabled)
  assert.equal(loaded.notify.soundset, DEFAULTS.notify.soundset)
  assert.equal(loaded.conditional.rules[0].id, 'r1')
})

await check('标题审计文件换名迁移，旧文件保留', () => {
  const h = newHome()
  const old = { version: 1, edits: [{ sessionId: 's1', seq: 2, title: '标题', previous: '旧', at: '2026-01-01T00:00:00.000Z', via: 'tool' }] }
  writeJson(path.join(h, 'dsh-session-title-audit.json'), old)
  const audit = loadAudit(log)
  assert.equal(audit.edits.length, 1)
  assert.equal(audit.edits[0].sessionId, 's1')
  assert.ok(fs.existsSync(auditPath()))
  assert.ok(fs.existsSync(legacyAuditPath()))
  assert.deepEqual(readJson(auditPath()), old)
})

await check('条件规则统计文件换名迁移，旧文件保留', () => {
  const h = newHome()
  writeJson(path.join(h, 'dsh-conditional-rules-stats.json'), {
    version: 1,
    rules: { r1: { name: '规则', total: 3, sessions: ['s1'], lastAt: 10, lastTurn: 2, lastKey: 's1:2', events: [] } },
  })
  conditionalStats.resetForTest()
  conditionalStats.loadStats(log)
  assert.equal(conditionalStats.snapshot()[0].total, 3)
  assert.ok(fs.existsSync(path.join(h, 'dsh-comfort-conditional-stats.json')))
  assert.ok(fs.existsSync(path.join(h, 'dsh-conditional-rules-stats.json')))
})

await check('旧提示音文件带 BOM 与平铺旧字段也能迁移', () => {
  const h = newHome()
  writeJson(path.join(h, 'dsh-comfort.json'), { enabled: true })
  fs.writeFileSync(path.join(h, 'dsh-notify-chime.json'), '\uFEFF' + JSON.stringify({ muted: true, toastEnabled: true, soundset: 'soft' }))
  const loaded = loadSettings(log, defaults)
  assert.equal(loaded.notify.enabled, false, 'muted:true 应归一为 enabled:false')
  assert.equal(loaded.notify.toast.enabled, true, 'toastEnabled 应归一为 toast.enabled')
  assert.equal(loaded.notify.soundset, 'soft')
})

await check('resolveOptions 支持嵌套命名空间覆盖 patch 初值', () => {
  const o = resolveOptions({ notify: { toast: { enabled: true, kinds: ['question'] } }, title: { maxBytes: 64 }, conditional: { enabled: false } })
  assert.equal(o.notify.toast.enabled, true)
  assert.deepEqual(o.notify.toast.kinds, ['question'])
  assert.equal(o.title.maxBytes, 64)
  assert.equal(o.conditional.enabled, false)
})

await check('sanitize 保持嵌套命名空间不被平铺键覆盖', () => {
  const base = sanitize({}, defaults)
  const next = sanitize({ enabled: false }, base)
  assert.equal(next.notify.soundset, base.notify.soundset)
  assert.equal(next.title.maxBytes, base.title.maxBytes)
  assert.equal(next.conditional.rules.length, 0)
})

await check('统一设置文件带 BOM 时仍能读取且不丢值', () => {
  const h = newHome()
  fs.writeFileSync(path.join(h, 'dsh-comfort.json'), '\uFEFF' + JSON.stringify({
    enabled: true,
    openNative: false,
    notify: { soundset: 'soft' },
  }))
  const raw = readSavedSettings()
  assert.equal(raw.openNative, false, 'readSavedSettings 应剥掉 BOM')
  const loaded = loadSettings(log, defaults)
  assert.equal(loaded.openNative, false, '主设置文件带 BOM 时不能回退默认值')
  assert.equal(loaded.notify.soundset, 'soft')
})

console.log(`\n${passed} 项迁移断言通过`)
process.env.DSH_HOME = home
