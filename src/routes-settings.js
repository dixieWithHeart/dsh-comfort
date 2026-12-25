/**
 * 设置页与状态路由：读状态（state）、写设置（set）。
 * 合并 LLM 体验优化后，旧 `/api/dsh-comfort-by-llm/{state,set}` 保留为兼容别名。
 */

import { VERSION } from './constants.js'
import { sanitize } from './settings.js'
import { JSON_HEADERS, readBody, requireSameOrigin } from './http-guards.js'

/**
 * @param {object} deps
 * @param {() => object} deps.getSettings - 当前生效设置
 * @param {(next: object) => void} deps.setSettings - 就地更新
 * @param {(settings: object) => boolean} deps.persist - 落盘
 * @param {() => object} deps.summary - 功能生效状态与设置路径
 * @param {object} deps.log - 插件 logger
 * @param {object} [deps.pins] - 置顶集合
 * @param {(next: object, prev: object) => void} [deps.onSettingsChange] - 设置变更后的同步钩子
 */
export function createSettingsRoutes ({ getSettings, setSettings, persist, summary, pins, log, onSettingsChange }) {
  const describe = typeof summary === 'function' ? summary : () => ({})

  const routes = [
    {
      kind: 'exact',
      path: '/api/dsh-comfort/state',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405); res.end()
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          ok: true,
          version: VERSION,
          settings: getSettings(),
          pinnedWorkspaces: typeof pins?.list === 'function' ? pins.list() : [],
          ...describe(),
        }))
      },
    },
    {
      kind: 'exact',
      path: '/api/dsh-comfort/set',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return

        const body = await readBody(req)
        if (body === null) { res.writeHead(413); res.end(); return }

        let patch
        try {
          patch = JSON.parse(body || '{}')
        } catch {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-json', error: '请求体不是合法 JSON', settings: getSettings() }))
          return
        }

        const current = getSettings()
        const next = sanitize(patch, current)
        const changed = JSON.stringify(next) !== JSON.stringify(current)
        if (changed) {
          if (!persist(next)) {
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, reason: 'write-failed', error: '设置写入失败，见 DSH 日志', settings: getSettings() }))
            return
          }
          setSettings(next)
          log.info(`settings updated: ${JSON.stringify(next)}`)
          if (typeof onSettingsChange === 'function') {
            try {
              onSettingsChange(next, current)
            } catch (error) {
              log.warn(`settings change hook failed: ${error && error.message ? error.message : error}`)
            }
          }
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, changed, settings: getSettings(), ...describe() }))
      },
    },
  ]

  // 兼容旧客户端 / 外部脚本：旧 LLM 设置路由指向统一设置路由
  const [stateRoute, setRoute] = routes
  return [
    ...routes,
    { ...stateRoute, path: '/api/dsh-comfort-by-llm/state' },
    { ...setRoute, path: '/api/dsh-comfort-by-llm/set' },
  ]
}
