/**
 * 撤回文件快照的归档格式层：常量、记录清洗、索引解析与文本判定。
 *
 * 纯函数，不接触文件系统；读写、目录与 blob 管理在 `archive.js`。
 */

export const ARCHIVE_VERSION = 1

/** 单个文件保留的上限；更大的文件只记元数据。 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024

/** 单个回合记录的文件数上限。 */
export const MAX_FILES_PER_TURN = 200

/** 跨会话保留的回合数。 */
export const MAX_TURNS = 100

/** blob 文件名：64 位十六进制 SHA-256 + `.bin`。 */
export const BLOB_NAME = /^[0-9a-f]{64}\.bin$/u

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

export function parseIndex (raw) {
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

export function isTextBytes (bytes) {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}
