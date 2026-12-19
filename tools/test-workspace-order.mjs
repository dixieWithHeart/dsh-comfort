/**
 * 工作区自动排序的离线测试：纯排序逻辑 + 执行器（mock registry）。
 *
 * 不碰真实注册表：mock 的 `insertBefore` 与宿主同语义（移到 beforeId 之前，
 * 省略 beforeId 移到末尾，返回完整顺序）。
 *
 * 运行：node tools/test-workspace-order.mjs
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const { workspaceRank, orderWorkspaceIds, createWorkspaceOrder } =
  await import(pathToFileURL(join(ROOT, 'src', 'workspace-order.js')).href)
const { createWorkspacePins } = await import(pathToFileURL(join(ROOT, 'src', 'workspace-pins.js')).href)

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

const at = (iso) => Date.parse(iso)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await check('workspaceRank 取会话活动与工作区时间的最大值', () => {
  const workspace = { id: 'a', updatedAt: '2026-11-01T00:00:00Z', sessionIds: ['s1', 's2'] }
  const activity = new Map([['s1', at('2026-11-05T00:00:00Z')], ['s2', at('2026-11-02T00:00:00Z')]])
  assert.equal(workspaceRank(workspace, activity), at('2026-11-05T00:00:00Z'))
  assert.equal(workspaceRank(workspace, new Map()), at('2026-11-01T00:00:00Z'))
})

await check('workspaceRank 在 updatedAt 非法时退回 createdAt', () => {
  const workspace = { id: 'a', updatedAt: 'not-a-date', createdAt: '2026-10-01T00:00:00Z', sessionIds: [] }
  assert.equal(workspaceRank(workspace, new Map()), at('2026-10-01T00:00:00Z'))
})

await check('orderWorkspaceIds 按权重降序、同权重保持原顺序', () => {
  const workspaces = [
    { id: 'a', updatedAt: '2026-11-02T00:00:00Z', sessionIds: [] },
    { id: 'b', updatedAt: '2026-11-03T00:00:00Z', sessionIds: [] },
    { id: 'c', updatedAt: '2026-11-02T00:00:00Z', sessionIds: [] },
  ]
  assert.deepEqual(orderWorkspaceIds(workspaces, new Map()), ['b', 'a', 'c'])
})

await check('orderWorkspaceIds 忽略空 id 与空列表', () => {
  assert.deepEqual(orderWorkspaceIds([], new Map()), [])
  assert.deepEqual(orderWorkspaceIds([{ id: '' }, null], new Map()), [])
})

await check('置顶工作区固定在最前，组内按置顶顺序', () => {
  const workspaces = [
    { id: 'a', updatedAt: '2026-11-05T00:00:00Z', sessionIds: [] },
    { id: 'b', updatedAt: '2026-11-01T00:00:00Z', sessionIds: [] },
    { id: 'c', updatedAt: '2026-11-03T00:00:00Z', sessionIds: [] },
  ]
  // 无置顶：按时间 a > c > b
  assert.deepEqual(orderWorkspaceIds(workspaces, new Map()), ['a', 'c', 'b'])
  // 置顶 b、c：组内按 pin 顺序，a 再新也排在后面
  assert.deepEqual(orderWorkspaceIds(workspaces, new Map(), ['c', 'b']), ['c', 'b', 'a'])
  assert.deepEqual(orderWorkspaceIds(workspaces, new Map(), ['b', 'c']), ['b', 'c', 'a'])
})

await check('置顶清单读写、重复置顶移到末尾、取消与剪除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-comfort-pins-'))
  const file = join(dir, 'workspaces.json')
  try {
    const pins = createWorkspacePins({ file, warn: () => {} })
    assert.deepEqual(pins.list(), [])
    assert.equal(pins.set('w-1', true), true)
    assert.equal(pins.set('w-2', true), true)
    assert.deepEqual(pins.list(), ['w-1', 'w-2'])
    // 重复置顶：移到置顶组末尾
    assert.equal(pins.set('w-1', true), true)
    assert.deepEqual(pins.list(), ['w-2', 'w-1'])
    assert.equal(pins.isPinned('w-1'), true)
    // 重新读取文件（模拟重启）
    assert.deepEqual(createWorkspacePins({ file, warn: () => {} }).list(), ['w-2', 'w-1'])
    // 剪除不存在的工作区
    assert.equal(pins.prune(['w-2']), true)
    assert.deepEqual(pins.list(), ['w-2'])
    assert.equal(pins.set('w-2', false), true)
    assert.deepEqual(pins.list(), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** 与宿主同语义的 mock：insertBefore 返回完整顺序。 */
function makeRegistry (workspaces) {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  let order = workspaces.map((workspace) => workspace.id)
  const calls = []
  return {
    list: () => order.map((id) => byId.get(id)),
    insertBefore: async (id, beforeId) => {
      calls.push({ id, beforeId })
      const next = order.filter((item) => item !== id)
      const index = beforeId === undefined ? next.length : next.indexOf(beforeId)
      next.splice(index < 0 ? next.length : index, 0, id)
      order = next
      return [...order]
    },
    get calls () { return calls },
    get order () { return order },
  }
}

/** 当前顺序已按权重降序：[b(11-03), c(11-02), a(11-01)]。 */
function baseWorkspaces () {
  return [
    { id: 'b', updatedAt: '2026-11-03T00:00:00Z', sessionIds: [] },
    { id: 'c', updatedAt: '2026-11-02T00:00:00Z', sessionIds: ['s2'] },
    { id: 'a', updatedAt: '2026-11-01T00:00:00Z', sessionIds: ['s1'] },
  ]
}

await check('顺序已一致时不调用 insertBefore', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({ getRegistry: () => registry, isEnabled: () => true, log: { warn: () => {} } })
  const wrote = await order.reorderNow()
  assert.equal(wrote, false)
  assert.equal(registry.calls.length, 0)
})

await check('最近互动的工作区被移到最前', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({ getRegistry: () => registry, isEnabled: () => true, log: { warn: () => {} } })
  // s2 属于 c 且更新：目标顺序 [c, b, a]
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  const wrote = await order.reorderNow()
  assert.equal(wrote, true)
  assert.deepEqual(registry.order, ['c', 'b', 'a'])
})

await check('开关关闭时不排序', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({ getRegistry: () => registry, isEnabled: () => false, log: { warn: () => {} } })
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  assert.equal(await order.reorderNow(), false)
  assert.equal(registry.calls.length, 0)
})

await check('强制重排无视开关（置顶后立即生效）', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({ getRegistry: () => registry, isEnabled: () => false, log: { warn: () => {} } })
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  assert.equal(await order.reorderNow(true), true)
  assert.deepEqual(registry.order, ['c', 'b', 'a'])
})

await check('服务缺席时静默返回 false', async () => {
  const order = createWorkspaceOrder({ getRegistry: () => undefined, isEnabled: () => true, log: { warn: () => {} } })
  assert.equal(await order.reorderNow(), false)
})

await check('insertBefore 抛错时记录并停止', async () => {
  const warnings = []
  const registry = {
    list: () => baseWorkspaces(),
    insertBefore: async () => { throw new Error('boom') },
  }
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    log: { warn: (message) => warnings.push(message) },
  })
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  const wrote = await order.reorderNow()
  assert.equal(wrote, false)
  assert.equal(warnings.length, 1)
})

await check('悬停挂起阻止重排，释放后补排', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    log: { warn: () => {} },
    debounceMs: 10,
  })
  let handler = null
  order.wire({ on: (name, fn) => { if (name === 'session/event') handler = fn } })
  await sleep(20)
  order.setHeld(true)
  handler({ id: 's2' }, { type: 'turn/end', time: at('2026-11-06T00:00:00Z') })
  await sleep(30)
  assert.deepEqual(registry.order, ['b', 'c', 'a'], '挂起期间不应重排')
  order.setHeld(false)
  await sleep(30)
  assert.deepEqual(registry.order, ['c', 'b', 'a'], '释放后应补排')
})

await check('悬停 TTL 过期后自动补排', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isPauseOnHover: () => true,
    log: { warn: () => {} },
    debounceMs: 10,
  })
  let handler = null
  order.wire({ on: (name, fn) => { if (name === 'session/event') handler = fn } })
  await sleep(20)
  order.setHeld(true, 120)
  handler({ id: 's2' }, { type: 'turn/end', time: at('2026-11-06T00:00:00Z') })
  await sleep(60)
  assert.deepEqual(registry.order, ['b', 'c', 'a'], 'TTL 未到不应重排')
  await sleep(220)
  assert.deepEqual(registry.order, ['c', 'b', 'a'], 'TTL 过期后应自动补排')
})

await check('关闭悬停暂停时忽略 hold', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isPauseOnHover: () => false,
    log: { warn: () => {} },
  })
  assert.equal(order.setHeld(true), false)
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  assert.equal(await order.reorderNow(), true)
})

await check('turnEndOnly 开启时只在回合结束触发排序', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isTurnEndOnly: () => true,
    log: { warn: () => {} },
    debounceMs: 10,
  })
  let handler = null
  order.wire({ on: (name, fn) => { if (name === 'session/event') handler = fn } })
  await sleep(20)
  handler({ id: 's2' }, { type: 'user/message', time: at('2026-11-06T00:00:00Z') })
  await sleep(40)
  assert.deepEqual(registry.order, ['b', 'c', 'a'], '用户消息不应触发排序')
  handler({ id: 's2' }, { type: 'turn/end', time: at('2026-11-06T00:00:01Z') })
  await sleep(40)
  assert.deepEqual(registry.order, ['c', 'b', 'a'], '回合结束应触发排序')
})

await check('turnEndOnly 关闭时用户消息也触发排序', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isTurnEndOnly: () => false,
    log: { warn: () => {} },
    debounceMs: 10,
  })
  let handler = null
  order.wire({ on: (name, fn) => { if (name === 'session/event') handler = fn } })
  await sleep(20)
  handler({ id: 's2' }, { type: 'user/message', time: at('2026-11-06T00:00:00Z') })
  await sleep(40)
  assert.deepEqual(registry.order, ['c', 'b', 'a'], '用户消息应触发排序')
})

await check('turnEndOnly 开启时用户消息仍更新排序权重', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isTurnEndOnly: () => true,
    log: { warn: () => {} },
    debounceMs: 10,
  })
  let handler = null
  order.wire({ on: (name, fn) => { if (name === 'session/event') handler = fn } })
  await sleep(20)
  handler({ id: 's2' }, { type: 'user/message', time: at('2026-11-06T00:00:00Z') })
  assert.equal(await order.reorderNow(), true, '用户消息应更新 activity 权重')
  assert.deepEqual(registry.order, ['c', 'b', 'a'])
})

await check('置顶等强制重排不受悬停挂起影响', async () => {
  const registry = makeRegistry(baseWorkspaces())
  const order = createWorkspaceOrder({
    getRegistry: () => registry,
    isEnabled: () => true,
    isPauseOnHover: () => true,
    log: { warn: () => {} },
  })
  order.setHeld(true)
  order.activity.set('s2', at('2026-11-06T00:00:00Z'))
  assert.equal(await order.reorderNow(true), true)
  assert.deepEqual(registry.order, ['c', 'b', 'a'])
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
