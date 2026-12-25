/**
 * 工作区与历史改动路由：置顶（pin）、悬停挂起（hold）、历史轮改动列表（changes）。
 */

import { JSON_HEADERS, queryOf, readBody, requireSameOrigin, requireSession } from './http-guards.js'

/**
 * @param {object} deps
 * @param {object} [deps.pins] - 置顶集合
 * @param {Function} [deps.reorder] - 置顶后重排
 * @param {Function} [deps.workspaceHold] - 悬停挂起
 * @param {Function} [deps.changes] - 历史改动查询
 */
export function createWorkspaceRoutes ({ pins, reorder, workspaceHold, changes }) {
  return {
    pin: {
      kind: 'exact',
      path: '/api/dsh-comfort/workspace/pin',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return

        const body = await readBody(req)
        if (body === null) { res.writeHead(413); res.end(); return }
        let input
        try {
          input = JSON.parse(body || '{}')
        } catch {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-json', error: '请求体不是合法 JSON' }))
          return
        }
        const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
        const pinned = input?.pinned
        if (workspaceId === '' || workspaceId.length > 200 || typeof pinned !== 'boolean') {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要 workspaceId 与布尔 pinned' }))
          return
        }
        if (!pins || typeof pins.set !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'pins-unavailable', error: '置顶能力未就绪' }))
          return
        }
        try {
          const changed = pins.set(workspaceId, pinned)
          if (typeof reorder === 'function') await reorder()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, changed, pinnedWorkspaces: pins.list() }))
        } catch (error) {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: false,
            reason: 'pin-failed',
            error: error && error.message ? error.message : String(error),
          }))
        }
      },
    },
    hold: {
      kind: 'exact',
      path: '/api/dsh-comfort/workspace/hold',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return

        const body = await readBody(req)
        if (body === null) { res.writeHead(413); res.end(); return }
        let input
        try {
          input = JSON.parse(body || '{}')
        } catch {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-json', error: '请求体不是合法 JSON' }))
          return
        }
        if (typeof input?.held !== 'boolean') {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要布尔 held' }))
          return
        }
        if (typeof workspaceHold !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'workspace-order-unavailable', error: '工作区排序能力未就绪' }))
          return
        }
        try {
          const accepted = workspaceHold(input.held, Number.isInteger(input.ttlMs) ? input.ttlMs : undefined)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, held: accepted === true ? input.held : false }))
        } catch (error) {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'hold-failed', error: error && error.message ? error.message : String(error) }))
        }
      },
    },
    changes: {
      kind: 'exact',
      path: '/api/dsh-comfort/changes',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        const sessionId = requireSession(req, res)
        if (sessionId === null) return
        const params = queryOf(req)
        const rawSeq = params.get('seq')
        const rawTurn = params.get('turn')
        const seq = rawSeq === null || rawSeq.trim() === '' ? NaN : Number(rawSeq)
        const turn = rawTurn === null || rawTurn.trim() === '' ? NaN : Number(rawTurn)
        const seqOk = Number.isInteger(seq)
        const turnOk = Number.isInteger(turn) && turn >= 0
        if (!seqOk && !turnOk) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要整数 seq 或 turn' }))
          return
        }
        const entry = typeof changes === 'function'
          ? changes(sessionId, seqOk ? seq : undefined, turnOk ? turn : undefined)
          : null
        if (entry === null) {
          res.writeHead(404, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'not-found' }))
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          ok: true,
          ...(Number.isInteger(entry.seq) ? { seq: entry.seq } : {}),
          turn: entry.turn,
          cwd: entry.cwd,
          files: entry.files,
          total: entry.total,
          added: entry.added,
          deleted: entry.deleted,
        }))
      },
    },
  }
}
