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

function load () {
  try {
    const file = changesPath()
    if (!fs.existsSync(file)) return emptyData()
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.sessions !== 'object' || parsed.sessions === null) {
      return emptyData()
    }
    return { version: 1, sessions: parsed.sessions }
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
      trimToBudget()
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

  /** 读取一轮的文件列表；没有记录时返回 null。 */
  function list (sessionId, seq) {
    const entries = data.sessions[sessionId]
    if (!Array.isArray(entries)) return null
    return entries.find((item) => item.seq === seq) ?? null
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
          try {
            const summary = summaryOf(sessionId, seq)
            if (!summary || !Array.isArray(summary.files) || summary.files.length === 0) return
            record(sessionId, {
              seq,
              turn,
              cwd: typeof summary.cwd === 'string' ? summary.cwd : '',
              files: summary.files
                .filter((file) => file && typeof file.path === 'string' && file.path !== '')
                .map((file) => ({
                  path: file.path,
                  display: typeof file.display === 'string' && file.display !== '' ? file.display : file.path,
                  added: Number.isInteger(file.added) ? file.added : 0,
                  deleted: Number.isInteger(file.deleted) ? file.deleted : 0,
                })),
              total: Number.isInteger(summary.total) ? summary.total : summary.files.length,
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
