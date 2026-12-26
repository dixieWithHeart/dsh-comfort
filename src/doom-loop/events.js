/**
 * 防护记录存储：实时命中事件落盘，重启后仍可查。
 *
 * 形态与项目内其他插件一致：`$DSH_HOME/<plugin>-events.json`，独立于设置文件。
 * 设置是可被重置的配置，记录是数据；两者分开，重置设置不会清掉历史。
 *
 * 可靠性：
 *   · 上限 500 条（FIFO），防止无限增长；
 *   · 写盘节流 500ms，合并短时间内的连续命中；
 *   · 临时文件 + rename 原子替换，进程中途退出不会留下半截 JSON；
 *   · 文件损坏时回退为空并 warn，不影响插件启动。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { EVENTS_FILENAME, LEGACY_EVENTS_FILENAME } from './constants.js'

const VERSION = 1
const MAX_EVENTS = 500
const WRITE_DELAY_MS = 500

export function eventsPath () {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, EVENTS_FILENAME)
}

export function legacyEventsPath () {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, LEGACY_EVENTS_FILENAME)
}

function isEventRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Number.isFinite(value.at)
}

function load (log, file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!parsed || !Array.isArray(parsed.events)) return []
    return parsed.events.filter(isEventRecord).slice(0, MAX_EVENTS)
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      log && typeof log.warn === 'function'
        ? log.warn(`events unreadable: ${error instanceof Error ? error.message : String(error)}`)
        : undefined
    }
    return []
  }
}

/**
 * 创建事件存储。
 * @param {{warn?:Function}} [log]
 */
export function createEventStore (log) {
  const file = eventsPath()
  const legacyFile = legacyEventsPath()
  let events = load(log, file)
  let migrated = false
  if (!existsSync(file) && existsSync(legacyFile)) {
    const legacy = load(log, legacyFile)
    if (legacy.length > 0) {
      events = legacy
      migrated = true
    }
  }
  let timer = null
  let disposed = false

  function persist () {
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: VERSION, events }, null, 2), 'utf8')
      renameSync(tmp, file)
      return true
    } catch (error) {
      log && typeof log.warn === 'function'
        ? log.warn(`events write failed: ${error instanceof Error ? error.message : String(error)}`)
        : undefined
      return false
    }
  }

  function schedule () {
    if (disposed || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      persist()
    }, WRITE_DELAY_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  // 首次加载旧插件记录文件时立即落一份到新文件（旧文件保留）；新文件一旦存在就不再回读旧文件，
  // 这样清空记录后不会把旧记录重新带回来。
  if (migrated) persist()

  return {
    /** 最近事件，最新在前。 */
    list () {
      return events.slice()
    },
    /** 追加一条命中记录。 */
    add (entry) {
      if (!entry || typeof entry !== 'object') return
      events.unshift({ at: Date.now(), ...entry })
      if (events.length > MAX_EVENTS) events.length = MAX_EVENTS
      schedule()
    },
    /**
     * 把标题补进缺 title 的记录（历史记录回填用）。只填空值，不覆盖已有标题。
     * @param {Map<string, string>|Record<string, string>} titles sessionId → title
     * @returns {number} 实际补上的条数
     */
    setTitles (titles) {
      if (disposed || !titles) return 0
      let changed = 0
      for (const event of events) {
        if (!event || typeof event !== 'object') continue
        if (typeof event.title === 'string' && event.title.trim() !== '') continue
        const raw = typeof titles.get === 'function' ? titles.get(event.sessionId) : titles[event.sessionId]
        const title = typeof raw === 'string' ? raw.trim() : ''
        if (title === '') continue
        event.title = title
        changed++
      }
      if (changed > 0) schedule()
      return changed
    },
    /** 清空记录。 */
    clear () {
      events = []
      schedule()
    },
    /** 立即落盘（测试与卸载时用）。 */
    flush () {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      return persist()
    },
    /** 卸载：落盘并停止计时器。 */
    dispose () {
      disposed = true
      this.flush()
    },
    /** 测试用：文件路径。 */
    path () {
      return file
    },
    /** 测试用：旧插件事件文件路径。 */
    legacyPath () {
      return legacyFile
    }
  }
}

/**
 * 历史记录标题回填：旧记录只存了 sessionId，title 为空。
 * 用宿主 `sessionQuery.readTitleSnapshots(ids)` 按 id 折叠最新标题（live 与离线会话都支持），
 * 结果写回 store 并排一次落盘。失败/缺服务时静默跳过（界面仍回落到短 ID）。
 * @param {ReturnType<typeof createEventStore>} store
 * @param {{ readTitleSnapshots?: Function }} sessionQuery
 * @param {{ warn?: Function }} [log]
 * @returns {Promise<number>} 补上的记录条数
 */
export async function backfillTitles (store, sessionQuery, log) {
  if (!store || typeof store.list !== 'function' || typeof store.setTitles !== 'function') return 0
  if (!sessionQuery || typeof sessionQuery.readTitleSnapshots !== 'function') return 0
  const ids = []
  const seen = new Set()
  for (const event of store.list()) {
    if (!event || typeof event.sessionId !== 'string' || event.sessionId === '') continue
    if (typeof event.title === 'string' && event.title.trim() !== '') continue
    if (seen.has(event.sessionId)) continue
    seen.add(event.sessionId)
    ids.push(event.sessionId)
  }
  if (ids.length === 0) return 0
  let results
  try {
    results = await sessionQuery.readTitleSnapshots(ids)
  } catch (error) {
    log && typeof log.warn === 'function'
      ? log.warn(`title backfill failed: ${error instanceof Error ? error.message : String(error)}`)
      : undefined
    return 0
  }
  if (!Array.isArray(results)) return 0
  const titles = new Map()
  for (let i = 0; i < ids.length && i < results.length; i++) {
    const result = results[i]
    if (!result || result.status !== 'fulfilled' || !result.value) continue
    const title = typeof result.value.title === 'string' ? result.value.title.trim() : ''
    if (title !== '') titles.set(ids[i], title)
  }
  if (titles.size === 0) return 0
  return store.setTitles(titles)
}
