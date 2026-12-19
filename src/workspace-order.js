/**
 * 按“最近互动”自动排列左侧工作区。
 *
 * 数据来源：
 *   · `workspaceRegistry.list()` 的顺序就是显示顺序，`insertBefore` 是唯一的持久化写入路径；
 *   · 每个 Workspace 带 `updatedAt`（最后变更）与 `sessionIds`；
 *   · 会话最后互动时间来自 `session/event` 的 `user/message` / `turn/end`（`event.time`）。
 *
 * 启动时还没有活动表，用 `workspace.updatedAt` 兜底；运行中按真实互动更新。
 * 只在顺序真的变化时写入，且写入串行，避免并发错序。
 *
 * 纯逻辑（`workspaceRank` / `orderWorkspaceIds`）与副作用分开，方便离线单测。
 */

/** 互动事件到重排之间的防抖窗口：流式输出期间不重排。 */
export const ORDER_DEBOUNCE_MS = 2000

/** 悬停挂起的默认有效期；客户端每 5 秒续期一次，崩溃后最多这么久自动恢复。 */
export const HOLD_TTL_MS = 15000

/**
 * 一个工作区的排序权重：取“最后变更时间”与“其会话最后互动时间”的最大值。
 * @param {object} workspace - `workspaceRegistry.list()` 返回的实体。
 * @param {Map<string, number>} activity - sessionId → 最后互动时间（ms）。
 * @returns {number}
 */
export function workspaceRank (workspace, activity) {
  let latest = Date.parse(workspace?.updatedAt)
  if (!Number.isFinite(latest)) latest = Date.parse(workspace?.createdAt)
  if (!Number.isFinite(latest)) latest = 0
  const sessionIds = Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : []
  for (const sessionId of sessionIds) {
    const time = activity.get(sessionId)
    if (Number.isFinite(time) && time > latest) latest = time
  }
  return latest
}

/**
 * 目标顺序：置顶的工作区固定在最前（按置顶先后），其余按权重降序；
 * 权重相同保持当前相对顺序（稳定）。
 * @param {readonly object[]} workspaces - 当前顺序。
 * @param {Map<string, number>} activity
 * @param {readonly string[]} [pinned] - 置顶的工作区 id，顺序即置顶组顺序。
 * @returns {string[]} 工作区 id，按目标顺序排列。
 */
export function orderWorkspaceIds (workspaces, activity, pinned = []) {
  const list = Array.isArray(workspaces) ? workspaces : []
  const pinOrder = new Map()
  for (const id of Array.isArray(pinned) ? pinned : []) {
    if (typeof id === 'string' && id !== '' && !pinOrder.has(id)) pinOrder.set(id, pinOrder.size)
  }
  const items = []
  for (let index = 0; index < list.length; index += 1) {
    const workspace = list[index]
    const id = workspace?.id
    if (typeof id !== 'string' || id === '') continue
    items.push({
      id,
      index,
      rank: workspaceRank(workspace, activity),
      pin: pinOrder.has(id) ? pinOrder.get(id) : -1,
    })
  }
  items.sort((left, right) => {
    if (left.pin >= 0 || right.pin >= 0) {
      if (left.pin < 0) return 1
      if (right.pin < 0) return -1
      return left.pin - right.pin
    }
    return (right.rank - left.rank) || (left.index - right.index)
  })
  return items.map((item) => item.id)
}

/**
 * @param {object} deps
 * @param {() => object | undefined} deps.getRegistry - `workspaceRegistry` 服务（可能缺席）
 * @param {() => boolean} deps.isEnabled - 用户开关（每次调度时读一次）
 * @param {() => boolean} [deps.isTurnEndOnly] - true 时只在 `turn/end` 调度（用户消息仍更新权重）
 * @param {() => boolean} [deps.isPauseOnHover] - true 时接受客户端的侧栏悬停挂起
 * @param {() => string[]} [deps.getPinned] - 置顶的工作区 id（可选）
 * @param {{ warn: Function, info?: Function }} deps.log
 * @param {number} [deps.debounceMs]
 */
export function createWorkspaceOrder ({ getRegistry, isEnabled, isTurnEndOnly, isPauseOnHover, getPinned, log, debounceMs = ORDER_DEBOUNCE_MS }) {
  /** sessionId → 最后互动时间（ms）。只在运行期维护，重启后由工作区 updatedAt 兜底。 */
  const activity = new Map()
  let timer = null
  /** DOM 重排的 deadline；客户端侧栏悬停期间大于当前时间。 */
  let heldUntil = 0
  let holdTimer = null
  /** 有尚未执行的重排请求：被挂起拦截时保留到释放 / 过期后再排。 */
  let dirty = false
  let running = false
  let closed = false

  const enabled = () => {
    try {
      return typeof isEnabled === 'function' ? isEnabled() !== false : true
    } catch {
      return true
    }
  }

  const turnEndOnly = () => {
    try {
      return typeof isTurnEndOnly === 'function' && isTurnEndOnly() === true
    } catch {
      return false
    }
  }

  const pauseOnHover = () => {
    try {
      return typeof isPauseOnHover !== 'function' || isPauseOnHover() !== false
    } catch {
      return true
    }
  }

  const registryOf = () => {
    try {
      const value = typeof getRegistry === 'function' ? getRegistry() : undefined
      return value !== null && typeof value === 'object' ? value : undefined
    } catch {
      return undefined
    }
  }

  const pinnedOf = () => {
    try {
      const value = typeof getPinned === 'function' ? getPinned() : []
      return Array.isArray(value) ? value : []
    } catch {
      return []
    }
  }

  const warn = (message, error) => {
    try {
      log.warn(`${message}: ${error && error.message ? error.message : error}`)
    } catch {
      /* 日志失败不影响主流程 */
    }
  }

  /**
   * 按当前活动表重排一次。顺序不变时不做任何写入。
   * @param {boolean} [force] - 显式用户动作（置顶）时无视自动排序开关。
   * @returns {Promise<boolean>} 是否执行了写入。
   */
  async function reorderNow (force = false) {
    if (closed || running) return false
    if (!force && !enabled()) return false
    if (!force && Date.now() < heldUntil) return false
    const registry = registryOf()
    if (registry === undefined) return false
    if (typeof registry.list !== 'function' || typeof registry.insertBefore !== 'function') return false

    let workspaces
    try {
      workspaces = registry.list()
    } catch (error) {
      warn('workspace order: list failed', error)
      return false
    }
    if (!Array.isArray(workspaces) || workspaces.length < 2) return false

    const current = workspaces.map((workspace) => workspace?.id).filter((id) => typeof id === 'string')
    const target = orderWorkspaceIds(workspaces, activity, pinnedOf())
    if (target.length !== current.length) return false
    if (current.every((id, index) => id === target[index])) return false

    running = true
    let wrote = false
    try {
      let order = current
      /** 目标顺序里当前项应该在它之前的那一项；undefined 表示移动到末尾。 */
      let anchor
      for (const id of [...target].reverse()) {
        const index = order.indexOf(id)
        if (index < 0) {
          anchor = id
          continue
        }
        const anchorIndex = anchor === undefined ? order.length : order.indexOf(anchor)
        // 已经在 anchor 前一位：无需移动
        if (index === anchorIndex - 1) {
          anchor = id
          continue
        }
        const next = await registry.insertBefore(id, anchor)
        wrote = true
        if (Array.isArray(next) && next.length === order.length) {
          order = [...next]
        } else {
          order = [id, ...order.filter((item) => item !== id)]
        }
        anchor = id
      }
      if (wrote && typeof log.info === 'function') log.info(`workspace order: ${target.length} workspaces`)
      return wrote
    } catch (error) {
      warn('workspace order: reorder failed', error)
      return wrote
    } finally {
      running = false
    }
  }

  /**
   * 客户端侧栏悬停状态。held=true 用 TTL 续期，held=false 立即解除并补一次调度。
   * TTL 防止浏览器崩溃 / 页面关闭后挂起永久卡住。
   * @param {boolean} held
   * @param {number} [ttlMs]
   * @returns {boolean} 是否接受（例如关闭了悬停挂起时 held=true 被忽略）
   */
  function setHeld (held, ttlMs = HOLD_TTL_MS) {
    if (closed || typeof held !== 'boolean') return false
    if (!held) {
      heldUntil = 0
      if (holdTimer !== null) {
        clearTimeout(holdTimer)
        holdTimer = null
      }
      if (dirty) schedule()
      return true
    }
    if (!pauseOnHover()) return false
    const ttl = Number.isFinite(ttlMs)
      ? Math.min(Math.max(Math.trunc(ttlMs), 100), 60000)
      : HOLD_TTL_MS
    heldUntil = Math.max(heldUntil, Date.now() + ttl)
    if (holdTimer !== null) clearTimeout(holdTimer)
    // 每次续期都重排检查点；等待时间按当前 deadline 算，避免短 TTL 把长挂起提前放掉
    holdTimer = setTimeout(() => {
      holdTimer = null
      if (Date.now() < heldUntil) return
      heldUntil = 0
      if (dirty) schedule()
    }, Math.max(50, heldUntil - Date.now() + 50))
    return true
  }

  function schedule () {
    if (closed) return
    if (!enabled()) {
      dirty = false
      return
    }
    dirty = true
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (closed || !enabled()) {
        dirty = false
        return
      }
      // 仍在悬停：保留 dirty，等释放 / TTL 过期后的 setHeld 再调度
      if (Date.now() < heldUntil) return
      dirty = false
      void reorderNow()
    }, debounceMs)
  }

  /**
   * 挂到 Host 事件上。只认持久、低频的事件：`user/message` 与 `turn/end`。
   * @param {object} ctx - 插件 Host 上下文。
   * @returns {() => void} 清理函数。
   */
  function wire (ctx) {
    if (typeof ctx?.on !== 'function') return () => {}
    const onEvent = (session, event) => {
      if (closed || !enabled()) return
      const type = event?.type
      if (type !== 'user/message' && type !== 'turn/end') return
      const sessionId = session?.id
      if (typeof sessionId !== 'string' || sessionId === '') return
      const time = typeof event?.time === 'number' && Number.isFinite(event.time) ? event.time : Date.now()
      const previous = activity.get(sessionId) ?? 0
      if (time > previous) activity.set(sessionId, time)
      // 用户消息始终更新权重，但“只在回合结束时排序”模式下不单独触发调度
      if (type === 'user/message' && turnEndOnly()) return
      schedule()
    }
    ctx.on('session/event', onEvent)
    // 启动时先按工作区 updatedAt 排一次，让重启后的顺序与最近变更一致
    schedule()
    return () => {
      closed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (holdTimer !== null) {
        clearTimeout(holdTimer)
        holdTimer = null
      }
    }
  }

  return { wire, reorderNow, setHeld, activity }
}
