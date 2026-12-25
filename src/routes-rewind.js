/**
 * 会话撤回相关路由：执行撤回（rewind）、文件附件回读（rewind/file）、
 * 候选列表（rewind/candidates）与已撤回回合（rewind/cuts）。
 */

import { DEFAULTS } from './constants.js'
import { JSON_HEADERS, queryOf, readBody, requireSameOrigin, requireSession } from './http-guards.js'

/**
 * @param {object} deps
 * @param {() => object} deps.getSettings - 当前生效设置
 * @param {object} [deps.rewind] - 撤回服务
 * @param {Function} [deps.restoreTurn] - 文件恢复
 */
export function createRewindRoutes ({ getSettings, rewind, restoreTurn }) {
  return [
    {
      kind: 'exact',
      path: '/api/dsh-comfort/rewind',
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

        const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
        const seq = Number.isInteger(input?.seq) ? input.seq : null
        if (sessionId === '' || sessionId.length > 200 || seq === null) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要 sessionId 与整数 seq' }))
          return
        }
        if (!rewind || typeof rewind.execute !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'rewind-unavailable', error: '撤回能力未就绪' }))
          return
        }

        try {
          const settings = getSettings()
          const withRestore = settings?.rewindRestoreFiles === true && typeof restoreTurn === 'function'
          const result = await rewind.execute({
            sessionId,
            seq,
            restoreTurn: withRestore ? (turn) => restoreTurn(sessionId, turn) : undefined,
          })
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(result))
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 500
          res.writeHead(status, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: false,
            reason: typeof error?.code === 'string' ? error.code : 'rewind-failed',
            error: error && error.message ? error.message : String(error),
          }))
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/dsh-comfort/rewind/file',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const sessionId = requireSession(req, res)
        if (sessionId === null) return
        const params = queryOf(req)
        const rawSeq = params.get('seq')
        const rawIndex = params.get('index')
        const seq = rawSeq === null || rawSeq.trim() === '' ? NaN : Number(rawSeq)
        const index = rawIndex === null || rawIndex.trim() === '' ? NaN : Number(rawIndex)
        if (!Number.isInteger(seq) || !Number.isInteger(index) || index < 0) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要整数 seq 与 index' }))
          return
        }
        if (!rewind || typeof rewind.readFileAttachment !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'attachments-unavailable', error: '文件回读未就绪' }))
          return
        }
        try {
          const configured = Number(getSettings()?.rewindMaxFileMB)
          const mb = Number.isFinite(configured) && configured > 0 ? configured : DEFAULTS.rewindMaxFileMB
          const result = await rewind.readFileAttachment({
            sessionId,
            seq,
            index,
            maxBytes: mb * 1024 * 1024,
          })
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(result))
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 500
          res.writeHead(status, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: false,
            reason: typeof error?.code === 'string' ? error.code : 'attachment-failed',
            error: error && error.message ? error.message : String(error),
          }))
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/dsh-comfort/rewind/candidates',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        const sessionId = requireSession(req, res)
        if (sessionId === null) return
        if (!rewind || typeof rewind.candidates !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'rewind-unavailable', error: '撤回能力未就绪' }))
          return
        }
        try {
          const result = await rewind.candidates(sessionId)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(result))
        } catch (error) {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'candidates-failed', error: error && error.message ? error.message : String(error) }))
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/dsh-comfort/rewind/cuts',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        const sessionId = requireSession(req, res)
        if (sessionId === null) return
        if (!rewind || typeof rewind.cuts !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'rewind-unavailable', error: '撤回能力未就绪' }))
          return
        }
        try {
          const result = await rewind.cuts(sessionId)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(result))
        } catch (error) {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'cuts-failed', error: error && error.message ? error.message : String(error) }))
        }
      },
    },
  ]
}
