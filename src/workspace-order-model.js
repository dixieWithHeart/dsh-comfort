/**
 * 工作区自动排序的纯计算模型：排序权重与目标顺序。
 *
 * 不接触宿主与 DOM；调度、持久化写入与悬停挂起在 `workspace-order.js`。
 */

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
