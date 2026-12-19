/**
 * 历史轮改动摘要的持久化。
 *
 * 宿主 `workspaceChanges.summary` 只存在内存：会话关闭或 DSH 重启后，
 * 旧轮次的 `/api/changes.summary` 返回 404，前端改动卡就空了。
 * 这里在 `workspace/changes` 事件后抓一份文件列表，写到
 * `$DSH_HOME/dsh-comfort-changes.json`，供历史轮补显。
 *
 * 注意时序：recorder 先 `session.append('workspace/changes')` 再 `records.set()`，
 * 事件监听器触发时摘要还没进 Map，因此必须延后一个 tick 再取。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CHANGES_FILENAME = 'dsh-comfort-changes.json'

/** 每个会话保留的轮次数。 */
const MAX_TURNS_PER_SESSION = 100
/** 文件体积上限；超过后从最旧的轮次开始裁。 */
const MAX_BYTES = 4 * 1024 * 1024
/** 写盘防抖。 */
const SAVE_DEBOUNCE_MS = 500

export function changesPath () {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, CHANGES_FILENAME)
}

function emptyData () {
  return { version: 1, sessions: {} }
}

/**
 * 清洗磁盘上的 sessions：损坏的顶层值、非数组的值、非对象或没有整数 seq 的条目都丢弃。
 * 这样后续 list / trimToBudget 不会在坏数据上抛错——定时器回调里的未捕获异常会崩宿主进程。
 */
function sanitizeFile (file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) return null
  if (typeof file.path !== 'string' || file.path === '') return null
  return {
    path: file.path,
    display: typeof file.display === 'string' && file.display !== '' ? file.display : file.path,
    added: Number.isInteger(file.added) ? file.added : 0,
    deleted: Number.isInteger(file.deleted) ? file.deleted : 0,
    ...(file.binary === true ? { binary: true } : {}),
    ...(file.oversized === true ? { oversized: true } : {}),
  }
}

function sanitizeEntry (item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || !Number.isInteger(item.seq)) return null
  if (!Array.isArray(item.files)) return null
  const files = item.files.map(sanitizeFile).filter(Boolean)
  return {
    seq: item.seq,
    turn: Number.isInteger(item.turn) ? item.turn : 0,
    cwd: typeof item.cwd === 'string' ? item.cwd : '',
    files,
    total: Number.isInteger(item.total) ? item.total : files.length,
    added: Number.isInteger(item.added) ? item.added : 0,
    deleted: Number.isInteger(item.deleted) ? item.deleted : 0,
    at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0,
  }
}

function sanitizeSessions (raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [sessionId, list] of Object.entries(raw)) {
    if (typeof sessionId !== 'string' || sessionId === '' || !Array.isArray(list)) continue
    const entries = list.map(sanitizeEntry).filter(Boolean)
    if (entries.length > 0) out[sessionId] = entries.slice(-MAX_TURNS_PER_SESSION)
  }
  return out
}

function load () {
  try {
    const file = changesPath()
    if (!fs.existsSync(file)) return emptyData()
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.sessions !== 'object' || parsed.sessions === null) {
      return emptyData()
    }
    return { version: 1, sessions: sanitizeSessions(parsed.sessions) }
  } catch {
    return emptyData()
  }
}

/**
 * @param {object} deps
 * @param {{ warn: Function, info: Function }} deps.log
 */
export function createTurnChanges ({ log }) {
  const data = load()
  let saveTimer = null
  let disposed = false

  const warn = (message, error) => {
    try {
      log.warn(`${message}: ${error && error.message ? error.message : error}`)
    } catch { /* 日志失败不影响主流程 */ }
  }

  function saveNow () {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    try {
      const file = changesPath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, JSON.stringify(data))
      fs.renameSync(temp, file)
      return true
    } catch (error) {
      warn('turn-changes save failed', error)
      return false
    }
  }

  function scheduleSave () {
    if (disposed) return
    if (saveTimer !== null) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      try {
        trimToBudget()
      } catch (error) {
        warn('turn-changes trim failed', error)
      }
      saveNow()
    }, SAVE_DEBOUNCE_MS)
    // 插件卸载 / 进程退出时不阻止事件循环
    if (typeof saveTimer.unref === 'function') saveTimer.unref()
  }

  /** 所有轮次按 at 升序取最旧的一条。 */
  function oldestEntry () {
    let oldest = null
    for (const [sessionId, list] of Object.entries(data.sessions)) {
      if (!Array.isArray(list) || list.length === 0) continue
      const entry = list[0]
      if (oldest === null || (entry.at ?? 0) < (oldest.entry.at ?? 0)) oldest = { sessionId, entry }
    }
    return oldest
  }

  /** 超过体积上限时删最旧的轮次；单会话最多 100 轮。 */
  function trimToBudget () {
    for (const [sessionId, list] of Object.entries(data.sessions)) {
      if (!Array.isArray(list)) {
        delete data.sessions[sessionId]
        continue
      }
      if (list.length > MAX_TURNS_PER_SESSION) data.sessions[sessionId] = list.slice(-MAX_TURNS_PER_SESSION)
    }
    while (JSON.stringify(data).length > MAX_BYTES) {
      const oldest = oldestEntry()
      if (oldest === null) break
      const list = data.sessions[oldest.sessionId]
      list.shift()
      if (list.length === 0) delete data.sessions[oldest.sessionId]
    }
  }

  function record (sessionId, entry) {
    const list = Array.isArray(data.sessions[sessionId]) ? data.sessions[sessionId] : []
    if (list.some((item) => item.seq === entry.seq)) return
    list.push(entry)
    list.sort((a, b) => a.seq - b.seq)
    data.sessions[sessionId] = list.slice(-MAX_TURNS_PER_SESSION)
    scheduleSave()
  }

  /**
   * 读取一轮的文件列表；没有记录时返回 null。
   * 给了 turn 时取该轮最新一条（seq 最大）——0.3.0 的 turnTail 只给回合号；
   * 只给 seq 时仍按 workspace/changes 事件 seq 精确匹配。
   * @param {string} sessionId
   * @param {number} [seq]
   * @param {number} [turn]
   */
  function list (sessionId, seq, turn) {
    const entries = data.sessions[sessionId]
    if (!Array.isArray(entries)) return null
    if (Number.isInteger(turn)) {
      let latest = null
      for (const item of entries) {
        if (item.turn === turn && (latest === null || item.seq > latest.seq)) latest = item
      }
      if (latest !== null) return latest
    }
    if (Number.isInteger(seq)) return entries.find((item) => item.seq === seq) ?? null
    return null
  }

  /** 监听 `workspace/changes`，抓取宿主摘要并落盘。 */
  function wire (ctx) {
    if (typeof ctx.on !== 'function') return
    const summaryOf = (sessionId, seq) => {
      const service = typeof ctx.get === 'function' ? ctx.get('workspaceChanges') : undefined
      return service && typeof service.summary === 'function' ? service.summary(sessionId, seq) : undefined
    }
    ctx.on('session/event', (session, event) => {
      try {
        if (event?.type !== 'workspace/changes') return
        const sessionId = session?.id
        const seq = event.seq
        const turn = event.data?.turn
        if (typeof sessionId !== 'string' || sessionId === '' || !Number.isInteger(seq) || !Number.isInteger(turn)) return
        // recorder 先 append 再 records.set：延后一个 tick 才能取到摘要
        setTimeout(() => {
          // 插件已卸载（close）时不再记录，也不排保存
          if (disposed) return
          try {
            const summary = summaryOf(sessionId, seq)
            if (!summary || !Array.isArray(summary.files)) return
            const files = summary.files.map(sanitizeFile).filter(Boolean)
            if (files.length === 0) return
            record(sessionId, {
              seq,
              turn,
              cwd: typeof summary.cwd === 'string' ? summary.cwd : '',
              files,
              total: Number.isInteger(summary.total) ? summary.total : files.length,
              added: Number.isInteger(summary.added) ? summary.added : 0,
              deleted: Number.isInteger(summary.deleted) ? summary.deleted : 0,
              at: Date.now(),
            })
          } catch (error) {
            warn('turn-changes record failed', error)
          }
        }, 0)
      } catch (error) {
        warn('turn-changes event failed', error)
      }
    })
  }

  function close () {
    disposed = true
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    saveNow()
  }

  return { wire, list, flush: saveNow, close }
}
