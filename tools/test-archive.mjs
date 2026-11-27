/**
 * 归档与恢复的离线测试。
 *
 * 用临时 DSH_HOME，不碰真实归档；覆盖捕获、去重、二进制/超大跳过、`.git` 跳过、
 * blob 往返、恢复、prune 与关闭。
 * 运行：node tools/test-archive.mjs
 */

import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const HOME = mkdtempSync(join(tmpdir(), 'dsh-comfort-archive-'))
process.env.DSH_HOME = HOME

const { createArchive, archiveDirectory, MAX_FILE_BYTES, MAX_TURNS } =
  await import(pathToFileURL(join(ROOT, 'src', 'archive.js')).href)
const { restoreTurn, MAX_REPORTED } = await import(pathToFileURL(join(ROOT, 'src', 'restore.js')).href)

const work = join(HOME, 'work')
mkdirSync(work, { recursive: true })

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

const archive = createArchive({ directory: archiveDirectory(), warn: () => {} })

await check('归档目录跟随 DSH_HOME', () => {
  assert.equal(archiveDirectory(), join(HOME, 'plugin-data', 'dsh-comfort'))
})

await check('记录文本文件并写入 blob', async () => {
  const file = join(work, 'a.txt')
  writeFileSync(file, 'one', 'utf8')
  const captured = await archive.record({ sessionId: 's', turn: 1, absolute: file, displayPath: 'a.txt' })
  assert.ok(captured, '没有记录')
  assert.equal(captured.reason, undefined)
  assert.match(captured.blob, /^[0-9a-f]{64}\.bin$/)
  const bytes = await archive.readBlob(captured.blob)
  assert.equal(bytes.toString('utf8'), 'one')
})

await check('同一回合同一路径只记一次', async () => {
  const file = join(work, 'a.txt')
  const again = await archive.record({ sessionId: 's', turn: 1, absolute: file, displayPath: 'a.txt' })
  assert.equal(again, null)
  const record = await archive.get('s', 1)
  assert.equal(record.files.length, 1)
})

await check('二进制文件只记原因不存内容', async () => {
  const file = join(work, 'b.bin')
  writeFileSync(file, Buffer.from([0, 1, 2, 3, 0, 255]))
  await archive.record({ sessionId: 's', turn: 2, absolute: file, displayPath: 'b.bin' })
  const record = await archive.get('s', 2)
  assert.equal(record.files.length, 1)
  assert.equal(record.files[0].reason, 'binary')
  assert.equal(record.files[0].blob, null)
})

await check('超大文件只记 too-large', async () => {
  const file = join(work, 'big.txt')
  writeFileSync(file, Buffer.alloc(MAX_FILE_BYTES + 1, 0x61))
  await archive.record({ sessionId: 's', turn: 3, absolute: file, displayPath: 'big.txt' })
  const record = await archive.get('s', 3)
  assert.equal(record.files[0].reason, 'too-large')
  assert.equal(record.files[0].blob, null)
})

await check('.git 内的文件不记录', async () => {
  const file = join(work, '.git', 'config')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'x', 'utf8')
  const captured = await archive.record({ sessionId: 's', turn: 4, absolute: file, displayPath: '.git/config' })
  assert.equal(captured, null)
  assert.equal(await archive.get('s', 4), null)
})

await check('不存在的文件不记录', async () => {
  const captured = await archive.record({
    sessionId: 's', turn: 5, absolute: join(work, 'missing.txt'), displayPath: 'missing.txt',
  })
  assert.equal(captured, null)
})

await check('恢复把文件写回变更前内容', async () => {
  const file = join(work, 'c.txt')
  writeFileSync(file, 'before', 'utf8')
  await archive.record({ sessionId: 's', turn: 6, absolute: file, displayPath: 'c.txt' })
  writeFileSync(file, 'after', 'utf8')

  const result = await restoreTurn({ archive, sessionId: 's', turn: 6, log: { warn: () => {} } })
  assert.equal(result.available, true)
  assert.equal(result.restored, 1)
  assert.equal(readFileSync(file, 'utf8'), 'before')
})

// 上一轮的 P0：明细条数上限不能变成「提前停止恢复」
await check('超过 MAX_REPORTED 的回合仍恢复全部文件', async () => {
  const dir = join(work, 'many')
  mkdirSync(dir, { recursive: true })
  const expected = []
  for (let index = 0; index < MAX_REPORTED + 1; index += 1) {
    const file = join(dir, `m${index}.txt`)
    writeFileSync(file, `before-${index}`, 'utf8')
    await archive.record({ sessionId: 'many', turn: 1, absolute: file, displayPath: `m${index}.txt` })
    writeFileSync(file, `after-${index}`, 'utf8')
    expected.push({ file, before: `before-${index}` })
  }
  const result = await restoreTurn({ archive, sessionId: 'many', turn: 1, log: { warn: () => {} } })
  assert.equal(result.files, MAX_REPORTED + 1)
  assert.equal(result.restored, MAX_REPORTED + 1)
  assert.equal(result.results.length, MAX_REPORTED, '回传明细应只保留上限条数')
  for (const item of expected) assert.equal(readFileSync(item.file, 'utf8'), item.before)
})

await check('被删除的文件在恢复时重建', async () => {
  const file = join(work, 'gone.txt')
  writeFileSync(file, 'keep-me', 'utf8')
  await archive.record({ sessionId: 's', turn: 8, absolute: file, displayPath: 'gone.txt' })
  rmSync(file)
  const result = await restoreTurn({ archive, sessionId: 's', turn: 8, log: { warn: () => {} } })
  assert.equal(result.restored, 1)
  assert.equal(readFileSync(file, 'utf8'), 'keep-me')
})

await check('没有记录的回合返回 available:false', async () => {
  const result = await restoreTurn({ archive, sessionId: 's', turn: 999, log: { warn: () => {} } })
  assert.equal(result.available, false)
  assert.equal(result.files, 0)
})

await check('二进制文件在恢复时跳过', async () => {
  const result = await restoreTurn({ archive, sessionId: 's', turn: 2, log: { warn: () => {} } })
  assert.equal(result.restored, 0)
  assert.equal(result.skipped, 1)
  assert.equal(result.results[0].reason, 'binary')
})

await check('prune 把回合数压到上限', async () => {
  const file = join(work, 'loop.txt')
  writeFileSync(file, 'loop', 'utf8')
  for (let turn = 1000; turn < 1000 + MAX_TURNS + 2; turn += 1) {
    await archive.record({ sessionId: 'p', turn, absolute: file, displayPath: 'loop.txt' })
  }
  const stats = await archive.stats()
  assert.ok(stats.turns <= MAX_TURNS, `turns=${stats.turns}`)
})

await check('close 之后不再记录', async () => {
  await archive.close()
  const file = join(work, 'late.txt')
  writeFileSync(file, 'late', 'utf8')
  const captured = await archive.record({ sessionId: 's', turn: 7, absolute: file, displayPath: 'late.txt' })
  assert.equal(captured, null)
})

rmSync(HOME, { recursive: true, force: true })

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  console.log('失败：' + failures.join(' | '))
  process.exit(1)
}
