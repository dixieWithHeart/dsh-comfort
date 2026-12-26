/**
 * 推理死循环防护模块的 HTTP 路由（由主入口统一注册，连接准入与 auth 由主路由 guard 管）。
 * 规范前缀：/api/dsh-comfort/doom-loop/{state,set,sound,events/clear}
 */

import { MAX_BODY_BYTES, ROUTE_PREFIX } from './constants.js'
import { VERSION } from '../version.js'
import { sanitize } from './settings.js'
import { JSON_HEADERS, requireSameOrigin } from '../http-guards.js'

async function readBody (req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) return null
  }
  return body
}

export function createRoutes ({ getOptions, persist, playSound, getEvents, clearEvents, log }) {
  return [
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/sound`,
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        // 可选 body：{ soundset } —— 设置页试听指定音色，不传则用当前设置。
        const raw = await readBody(req)
        if (raw === null) { res.writeHead(413, JSON_HEADERS); res.end(JSON.stringify({ ok: false, error: '请求体过大' })); return }
        let payload = null
        if (raw) {
          try {
            payload = JSON.parse(raw)
          } catch {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }))
            return
          }
          if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: '请求体必须是 JSON 对象' }))
            return
          }
        }
        const soundset = payload && typeof payload.soundset === 'string' ? payload.soundset : ''
        let played = false
        try {
          played = typeof playSound === 'function'
            ? Boolean(playSound(soundset ? { soundset } : undefined))
            : false
        } catch (error) {
          log.warn(`sound route failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, played }))
      }
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/state`,
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          version: VERSION,
          settings: getOptions(),
          lastEvent: typeof getEvents === 'function' ? (getEvents()[0] || null) : null,
          events: typeof getEvents === 'function' ? getEvents().slice(0, 50) : []
        }))
      }
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/events/clear`,
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        let ok = false
        try {
          if (typeof clearEvents === 'function') {
            clearEvents()
            ok = true
          }
        } catch (error) {
          log.warn(`events clear failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          ok,
          events: typeof getEvents === 'function' ? getEvents().slice(0, 50) : []
        }))
      }
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/set`,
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
          res.end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON', settings: getOptions() }))
          return
        }
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '请求体必须是对象', settings: getOptions() }))
          return
        }
        const current = getOptions()
        const next = sanitize(patch, current)
        const changed = JSON.stringify(next) !== JSON.stringify(current)
        if (changed) {
          // 先落盘再改内存：写失败时内存保持旧值，避免“界面已变、重启后回退”
          if (typeof persist !== 'function' || !persist(next)) {
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: '设置写入失败，见 DSH 日志', settings: getOptions() }))
            return
          }
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, changed, settings: getOptions() }))
      }
    }
  ]
}
