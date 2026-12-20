/**
 * 设置页与撤回、置顶用的 HTTP 路由。
 *
 * 九条：读状态、写设置、执行撤回、候选、已撤回回合、文件附件回读、工作区置顶、工作区悬停挂起、
 * 历史轮改动列表。
 * 连接准入由入口的 guard 统一执行（宿主 `connection.requestRejection`）：
 * 401 / 403 直接拒绝，服务缺失时放行。本文件只做参数校验与同源校验；
 * `rewind/file` 与置顶写操作另加同源校验，挡住浏览器里的跨站页面。
 *
 * 响应统一带 `cache-control: no-store`，避免设置页轮询拿到陈旧值。
 */

import { VERSION, MAX_BODY_BYTES, DEFAULTS } from './constants.js'
import { sanitize } from './settings.js'

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' }

/** 读满请求体；超限返回 null（上层回 413）。 */
async function readBody (req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) return null
  }
  return body
}

/**
 * @param {object} deps
 * @param {() => object} deps.getSettings - 当前生效设置
 * @param {(next: object) => void} deps.setSettings - 就地更新
 * @param {(settings: object) => boolean} deps.persist - 落盘
 * @param {() => object} deps.summary - 功能生效状态与设置路径
 * @param {object} deps.log - 插件 logger
 */
export function createRoutes ({ getSettings, setSettings, persist, summary, rewind, restoreTurn, pins, reorder, workspaceHold, changes, log }) {
  const describe = typeof summary === 'function' ? summary : () => ({})

  /** 读 URL 上的 query；原生 URL 解析失败时给空集。 */
  function queryOf (req) {
    try {
      return new URL(req.url || '/', 'http://localhost').searchParams
    } catch {
      return new URLSearchParams()
    }
  }

  /** 撤回类路由的公共前置：会话 id 必须是非空字符串，且有长度上限。 */
  function requireSession (req, res) {
    const raw = queryOf(req).get('sessionId')
    const sessionId = typeof raw === 'string' ? raw.trim() : ''
    if (sessionId === '' || sessionId.length > 200) {
      res.writeHead(400, JSON_HEADERS)
      res.end(JSON.stringify({ ok: false, reason: 'missing-session', error: '缺少 sessionId 或长度非法' }))
      return null
    }
    return sessionId
  }

  /**
   * 同源校验：跨站请求一律拒绝。
   * 无 Origin 的请求（本机工具、同源导航）放行；带 Origin 时必须与 Host 一致。
   */
  function requireSameOrigin (req, res) {
    const origin = req.headers?.origin
    if (typeof origin !== 'string' || origin === '') return true
    let same = false
    try {
      same = new URL(origin).host === req.headers?.host
    } catch {
      same = false
    }
    if (same) return true
    res.writeHead(403, JSON_HEADERS)
    res.end(JSON.stringify({ ok: false, reason: 'cross-origin', error: '只接受同源请求' }))
    return false
  }

  return [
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
          setSettings(next)
          if (!persist(next)) {
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, reason: 'write-failed', error: '设置写入失败，见 DSH 日志', settings: getSettings() }))
            return
          }
          log.info(`settings updated: ${JSON.stringify(next)}`)
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, changed, settings: getSettings(), ...describe() }))
      },
    },
    {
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
    {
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
    {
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

  ]
}
