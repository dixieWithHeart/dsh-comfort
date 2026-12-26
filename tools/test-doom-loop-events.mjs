// 防护记录存储：上限、顺序、持久化、损坏回退与清空。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'doom-events-'))
process.env.DSH_HOME = dir

const { createEventStore, backfillTitles } = await import('../src/doom-loop/events.js')
const log = { warn: () => {} }

let passed = 0
async function check (name, fn) {
  try {
    await fn()
    passed++
    console.log(`ok  ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}`)
    throw error
  }
}

function store () {
  return createEventStore(log)
}

await check('空文件时记录为空', () => {
  const s = store()
  assert.deepEqual(s.list(), [])
})

await check('新增记录最新在前', () => {
  const s = store()
  s.add({ sessionId: 'a', kind: 'ngram', mode: 'nudge', text: '第一条' })
  s.add({ sessionId: 'b', kind: 'symbol', mode: 'cut', text: '第二条' })
  const list = s.list()
  assert.equal(list.length, 2)
  assert.equal(list[0].text, '第二条')
  assert.equal(list[1].text, '第一条')
  assert.ok(Number.isFinite(list[0].at))
  s.flush()
})

await check('超过 500 条时截断最旧记录', () => {
  const s = store()
  s.clear()
  for (let i = 0; i < 520; i++) s.add({ n: i })
  const list = s.list()
  assert.equal(list.length, 500)
  assert.equal(list[0].n, 519)
  assert.equal(list[499].n, 20)
  s.flush()
})

await check('flush 落盘并可读回', () => {
  const s = store()
  assert.ok(s.path().endsWith('dsh-comfort-doom-loop-events.json'), '新事件文件应使用 dsh-comfort 命名')
  s.clear()
  s.add({ sessionId: 'persist', kind: 'loop', mode: 'observe' })
  assert.equal(s.flush(), true)
  const raw = JSON.parse(readFileSync(s.path(), 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.events.length, 1)
  assert.equal(raw.events[0].sessionId, 'persist')
  const again = store()
  assert.equal(again.list()[0].sessionId, 'persist')
})

await check('损坏文件回退为空', () => {
  const s = store()
  writeFileSync(s.path(), '{ not json', 'utf8')
  const broken = store()
  assert.deepEqual(broken.list(), [])
})

await check('clear 清空并落盘', () => {
  const s = store()
  s.add({ sessionId: 'x' })
  s.clear()
  assert.deepEqual(s.list(), [])
  s.flush()
  const raw = JSON.parse(readFileSync(s.path(), 'utf8'))
  assert.deepEqual(raw.events, [])
})

await check('setTitles 只补缺标题的记录并落盘', () => {
  const s = store()
  s.clear()
  s.add({ sessionId: 's-a', kind: 'ngram', title: null })
  s.add({ sessionId: 's-b', kind: 'ngram', title: '已有标题' })
  s.add({ sessionId: 's-a', kind: 'symbol' })
  const changed = s.setTitles(new Map([['s-a', '会话 A'], ['s-b', '不该覆盖']]))
  assert.equal(changed, 2)
  const list = s.list()
  assert.equal(list[0].title, '会话 A')
  assert.equal(list[1].title, '已有标题')
  assert.equal(list[2].title, '会话 A')
  assert.equal(s.flush(), true)
  const raw = JSON.parse(readFileSync(s.path(), 'utf8'))
  assert.equal(raw.events[0].title, '会话 A')
  s.clear()
  s.flush()
})

await check('backfillTitles 通过 sessionQuery 回填旧记录标题', async () => {
  const s = store()
  s.clear()
  s.add({ sessionId: 'session-old-1', kind: 'ngram', title: null })
  s.add({ sessionId: 'session-old-2', kind: 'ngram', title: '' })
  s.add({ sessionId: 'session-has', kind: 'ngram', title: '已命名' })
  const calls = []
  const query = {
    readTitleSnapshots: async (ids) => {
      calls.push(ids)
      return ids.map((id) => id === 'session-old-1'
        ? { status: 'fulfilled', value: { title: '旧会话一' } }
        : { status: 'rejected', reason: new Error('no log') })
    }
  }
  const changed = await backfillTitles(s, query, log)
  assert.equal(changed, 1)
  assert.deepEqual([...calls[0]].sort(), ['session-old-1', 'session-old-2'])
  assert.equal(s.list()[2].title, '旧会话一')
  assert.equal(s.list()[1].title, '')
  assert.equal(s.list()[0].title, '已命名')
  // 再跑一次：只剩 session-old-2 缺标题，会再问一次
  await backfillTitles(s, query, log)
  assert.deepEqual(calls[1], ['session-old-2'])
  s.clear()
  s.flush()
})

await check('backfillTitles 在服务不可用或抛错时静默返回 0', async () => {
  const s = store()
  s.clear()
  s.add({ sessionId: 'session-x' })
  assert.equal(await backfillTitles(s, null, log), 0)
  assert.equal(await backfillTitles(s, { readTitleSnapshots: async () => { throw new Error('boom') } }, log), 0)
  s.clear()
  s.flush()
})

await check('旧插件事件文件首次加载迁移到新文件并保留旧文件', () => {
  const legacyDir = mkdtempSync(join(tmpdir(), 'doom-events-legacy-'))
  const legacyFile = join(legacyDir, 'dsh-doom-loop-guard-events.json')
  const nextFile = join(legacyDir, 'dsh-comfort-doom-loop-events.json')
  writeFileSync(legacyFile, '\uFEFF' + JSON.stringify({
    version: 1,
    events: [{ at: 123, sessionId: 'legacy-1', kind: 'symbol', mode: 'nudge', title: '旧记录' }]
  }), 'utf8')
  process.env.DSH_HOME = legacyDir
  try {
    const s = createEventStore(log)
    assert.equal(s.list().length, 1)
    assert.equal(s.list()[0].sessionId, 'legacy-1')
    assert.equal(s.list()[0].title, '旧记录')
    assert.equal(existsSync(nextFile), true, '应写出新事件文件')
    assert.equal(existsSync(legacyFile), true, '旧事件文件应保留')
    const raw = JSON.parse(readFileSync(nextFile, 'utf8'))
    assert.equal(raw.events.length, 1)
    // 新文件存在后即使清空，也不应再从旧文件复活记录
    s.clear()
    s.flush()
    const again = createEventStore(log)
    assert.deepEqual(again.list(), [])
  } finally {
    process.env.DSH_HOME = dir
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

rmSync(dir, { recursive: true, force: true })
console.log(`\n${passed} 项防护记录断言通过`)
