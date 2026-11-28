/**
 * 工作区置顶清单。
 *
 * 为什么单独存一个文件：
 *   · 置顶是**数据**（随用户操作变化），不是配置；混进 `dsh-comfort.json` 会被
 *     `sanitize` 的白名单挡掉，也会让「恢复默认设置」误清置顶；
 *   · 文件名与设置的 `dsh-comfort.json` 分开，符合「配置与数据分开」的约定。
 *
 * 内容：`{ version: 1, pinnedWorkspaces: string[] }`，顺序即置顶组内的显示顺序。
 * 读写都是小文件，同步即可；写入用临时文件 + rename，避免半截 JSON。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PINS_FILENAME = 'dsh-comfort-workspaces.json'
export const PINS_VERSION = 1

/** 置顶文件路径；跟随 DSH_HOME。 */
export function pinsPath (env = process.env) {
  const configured = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const home = configured === '' ? joinHome() : configured
  return path.join(home, PINS_FILENAME)
}

function joinHome () {
  return path.join(os.homedir(), '.dsh')
}

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {{ file?: string, warn?: (error: unknown) => void }} [options]
 */
export function createWorkspacePins ({ file = pinsPath(), warn = () => {} } = {}) {
  /** 置顶的工作区 id，按置顶先后排列。 */
  let pinned = []
  let loaded = false

  const report = (error) => {
    try {
      warn(error)
    } catch {
      /* 诊断不能升级成故障 */
    }
  }

  function read () {
    if (loaded) return
    loaded = true
    let raw
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') report(error)
      return
    }
    try {
      const parsed = JSON.parse(raw)
      const list = isRecord(parsed) ? parsed.pinnedWorkspaces : undefined
      if (Array.isArray(list)) {
        pinned = list.filter((id) => typeof id === 'string' && id !== '')
      }
    } catch (error) {
      report(error)
    }
  }

  function write () {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, JSON.stringify({ version: PINS_VERSION, pinnedWorkspaces: pinned }, null, 2))
      fs.renameSync(temp, file)
      return true
    } catch (error) {
      report(error)
      return false
    }
  }

  return {
    file,

    /** 当前置顶列表（副本）。 */
    list () {
      read()
      return [...pinned]
    },

    isPinned (workspaceId) {
      read()
      return typeof workspaceId === 'string' && pinned.includes(workspaceId)
    },

    /**
     * 置顶或取消置顶。已存在时置顶会移到置顶组末尾（最近置顶靠后）。
     * @returns {boolean} 是否发生变化。
     */
    set (workspaceId, value) {
      read()
      if (typeof workspaceId !== 'string' || workspaceId === '') return false
      const next = pinned.filter((id) => id !== workspaceId)
      if (value === true) next.push(workspaceId)
      if (next.length === pinned.length && next.every((id, index) => id === pinned[index])) return false
      pinned = next
      write()
      return true
    },

    /** 丢掉已不存在的工作区 id；返回是否发生清理。 */
    prune (validIds) {
      read()
      const valid = new Set(Array.isArray(validIds) ? validIds : [])
      const next = pinned.filter((id) => valid.has(id))
      if (next.length === pinned.length) return false
      pinned = next
      write()
      return true
    },
  }
}
