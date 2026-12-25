/**
 * HTTP 路由装配入口：九条路由按原顺序拼接。
 *
 * 具体处理在 `routes-settings.js` / `routes-workspace.js` / `routes-rewind.js`，
 * 公共请求辅助在 `http-guards.js`。响应统一带 `cache-control: no-store`。
 */

import { createRewindRoutes } from './routes-rewind.js'
import { createSettingsRoutes } from './routes-settings.js'
import { createWorkspaceRoutes } from './routes-workspace.js'

/**
 * @param {object} deps
 * @param {() => object} deps.getSettings - 当前生效设置
 * @param {(next: object) => void} deps.setSettings - 就地更新
 * @param {(settings: object) => boolean} deps.persist - 落盘
 * @param {() => object} deps.summary - 功能生效状态与设置路径
 * @param {object} deps.log - 插件 logger
 */
export function createRoutes ({ getSettings, setSettings, persist, summary, rewind, restoreTurn, pins, reorder, workspaceHold, changes, log, onSettingsChange }) {
  const settingsRoutes = createSettingsRoutes({ getSettings, setSettings, persist, summary, pins, log, onSettingsChange })
  const workspaceRoutes = createWorkspaceRoutes({ pins, reorder, workspaceHold, changes })
  const rewindRoutes = createRewindRoutes({ getSettings, rewind, restoreTurn })
  return [
    ...settingsRoutes,
    workspaceRoutes.pin,
    workspaceRoutes.hold,
    ...rewindRoutes,
    workspaceRoutes.changes,
  ]
}
