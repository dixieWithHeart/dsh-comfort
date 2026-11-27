/**
 * 撤回前的文件快照归档。
 *
 * 会话日志只追加，文件回滚需要自己的记录：一个 JSON 索引 + 内容寻址的 blob。
 *
 *   index.json          { version, turns: { "<sessionId>|<turn>": TurnRecord } }
 *   blobs/<sha256>.bin  变更前的原始字节
 *
 * 只捕获**文本**文件（UTF-8 且不含 NUL）：二进制恢复风险高、收益低，直接记 `binary` 跳过。
 * 任何失败都只 warn，不向上抛：丢一份快照只损失一次恢复，抛错会卡在文件写入路径里。
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const ARCHIVE_VERSION = 1

/** 单个文件保留的上限；更大的文件只记元数据。 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024

/** 单个回合记录的文件数上限。 */
export const MAX_FILES_PER_TURN = 200

/** 跨会话保留的回合数。 */
export const MAX_TURNS = 100

const BLOB_NAME = /^[0-9a-f]{64}\.bin$/u

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 归档目录；跟随 DSH_HOME，与设置文件分开。 */
export function archiveDirectory (env = process.env) {
  const configured = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const home = configured === '' ? join(homedir(), '.dsh') : configured
  return join(home, 'plugin-data', 'dsh-comfort')
}

export function turnKey (sessionId, turn) {
  return `${String(sessionId)}|${String(turn)}`
}

/** `.git` 内的字节永不记录：在 Git 背后改它会破坏仓库。 */
export function isInsideGitMetadata (path) {
  if (typeof path !== 'string') return false
  return /(?:^|[\\/])\.git(?:[\\/]|$)/u.test(path)
}

function normalizeFile (file) {
  if (!isRecord(file)) return null
  if (typeof file.path !== 'string' || file.path === '') return null
  const blob = typeof file.blob === 'string' && BLOB_NAME.test(file.blob) ? file.blob : null
  const reason = typeof file.reason === 'string' && file.reason !== '' ? file.reason : undefined
  return {
    path: file.path,
    displayPath: typeof file.displayPath === 'string' && file.displayPath !== '' ? file.displayPath : file.path,
    blob,
    size: Number.isFinite(file.size) ? file.size : 0,
    ...(reason === undefined ? {} : { reason }),
  }
}

function normalizeTurn (value) {
  if (!isRecord(value)) return null
  if (typeof value.sessionId !== 'string' || value.sessionId === '') return null
  if (!Number.isInteger(value.turn)) return null
  const files = []
  if (Array.isArray(value.files)) {
    for (const raw of value.files) {
      const file = normalizeFile(raw)
      if (file !== null) files.push(file)
    }
  }
  return {
    sessionId: value.sessionId,
    turn: value.turn,
    at: Number.isFinite(value.at) ? value.at : 0,
    files,
  }
}

function parseIndex (raw) {
  const empty = { version: ARCHIVE_VERSION, turns: {} }
  if (typeof raw !== 'string' || raw === '') return empty
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return empty
  }
  if (!isRecord(parsed) || parsed.version !== ARCHIVE_VERSION || !isRecord(parsed.turns)) return empty
  const turns = {}
  for (const [key, value] of Object.entries(parsed.turns)) {
    const turn = normalizeTurn(value)
    if (turn !== null) turns[key] = turn
  }
  return { version: ARCHIVE_VERSION, turns }
}

function isTextBytes (bytes) {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/**
 * 打开（或创建）归档。
 *
 * @param {{ directory?: string, warn?: (error: unknown) => void }} [options]
 */
export function createArchive ({ directory = archiveDirectory(), warn = () => {} } = {}) {
  const indexPath = join(directory, 'index.json')
  const blobDir = join(directory, 'blobs')

  let index
  let loading
  let queue = Promise.resolve()
  let closed = false

  const report = (error) => {
    try {
      warn(error)
    } catch {
      /* 诊断不能升级成故障 */
    }
  }

  const load = async () => {
    if (index !== undefined) return index
    loading ??= (async () => {
      try {
        await mkdir(blobDir, { recursive: true })
      } catch (error) {
        report(error)
      }
      let raw = null
      try {
        raw = await readFile(indexPath, 'utf8')
      } catch (error) {
        if (error?.code !== 'ENOENT') report(error)
      }
      index = parseIndex(raw)
      return index
    })()
    return loading
  }

  const writeIndex = async (state) => {
    try {
      await mkdir(directory, { recursive: true })
      const temp = `${indexPath}.${String(process.pid)}.tmp`
      await writeFile(temp, JSON.stringify(state), 'utf8')
      await rename(temp, indexPath)
      return true
    } catch (error) {
      report(error)
      return false
    }
  }

  const collectBlobs = async (state) => {
    const referenced = new Set()
    for (const turn of Object.values(state.turns)) {
      for (const file of turn.files) {
        if (typeof file.blob === 'string') referenced.add(file.blob)
      }
    }
    let names
    try {
      names = await readdir(blobDir)
    } catch {
      return
    }
    for (const name of names) {
      if (!BLOB_NAME.test(name) || referenced.has(name)) continue
      try {
        await unlink(join(blobDir, name))
      } catch (error) {
        report(error)
      }
    }
  }

  const prune = async (state) => {
    const keys = Object.keys(state.turns)
    if (keys.length <= MAX_TURNS) return
    keys.sort((left, right) => (state.turns[left].at ?? 0) - (state.turns[right].at ?? 0))
    for (const key of keys.slice(0, keys.length - MAX_TURNS)) delete state.turns[key]
    await writeIndex(state)
    await collectBlobs(state)
  }

  const save = async (state) => {
    const saved = await writeIndex(state)
    if (!saved) return
    // 超限立即抽稀：否则上限会随写入节奏溢出（每 N 次才 prune 会留下 N 条余量）
    if (Object.keys(state.turns).length > MAX_TURNS) await prune(state)
  }

  const serialize = (job) => {
    const run = queue.then(job, job)
    queue = run.then(() => {}, () => {})
    return run
  }

  const recordNow = async ({ sessionId, turn, absolute, displayPath }) => {
    if (closed) return null
    if (typeof sessionId !== 'string' || sessionId === '') return null
    if (!Number.isInteger(turn)) return null
    if (typeof absolute !== 'string' || absolute === '') return null
    if (isInsideGitMetadata(absolute)) return null

    const state = await load()
    const key = turnKey(sessionId, turn)
    let entry = state.turns[key]
    if (entry === undefined) {
      entry = { sessionId, turn, at: Date.now(), files: [] }
      state.turns[key] = entry
    }
    if (entry.files.some((file) => file.path === absolute)) return null
    if (entry.files.length >= MAX_FILES_PER_TURN) return null

    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
      report(error)
      return null
    }
    if (typeof info?.isFile === 'function' && !info.isFile()) return null
    const size = Number.isFinite(info?.size) ? info.size : 0
    if (size > MAX_FILE_BYTES) {
      entry.files.push({ path: absolute, displayPath, blob: null, size, reason: 'too-large' })
      await save(state)
      return null
    }

    let bytes
    try {
      bytes = await readFile(absolute)
    } catch (error) {
      report(error)
      return null
    }
    if (!isTextBytes(bytes)) {
      entry.files.push({ path: absolute, displayPath, blob: null, size, reason: 'binary' })
      await save(state)
      return null
    }

    const name = `${createHash('sha256').update(bytes).digest('hex')}.bin`
    try {
      await mkdir(blobDir, { recursive: true })
      await writeFile(join(blobDir, name), bytes)
    } catch (error) {
      report(error)
      entry.files.push({ path: absolute, displayPath, blob: null, size, reason: 'unwritable' })
      await save(state)
      return null
    }
    entry.files.push({ path: absolute, displayPath, blob: name, size })
    await save(state)
    return entry.files[entry.files.length - 1]
  }

  return {
    directory,

    record (input) {
      return serialize(() => recordNow(input))
    },

    async get (sessionId, turn) {
      if (closed) return null
      if (typeof sessionId !== 'string' || sessionId === '' || !Number.isInteger(turn)) return null
      const state = await load()
      return state.turns[turnKey(sessionId, turn)] ?? null
    },

    async stats () {
      if (closed) return { turns: 0, files: 0 }
      const state = await load()
      let files = 0
      for (const turn of Object.values(state.turns)) files += Array.isArray(turn.files) ? turn.files.length : 0
      return { turns: Object.keys(state.turns).length, files }
    },

    async readBlob (name) {
      if (typeof name !== 'string' || !BLOB_NAME.test(name)) return null
      try {
        return await readFile(join(blobDir, name))
      } catch (error) {
        report(error)
        return null
      }
    },

    async close () {
      closed = true
      await queue.catch(() => {})
    },
  }
}
