/**
 * LLM 辅助与跨会话手术路由（合并进 dsh-comfort 后）：
 *   POST /api/dsh-comfort/llm/suggest
 *   POST /api/dsh-comfort/llm/optimize
 *   GET  /api/dsh-comfort/llm/surgery/sessions
 *   POST /api/dsh-comfort/llm/surgery/list
 *   POST /api/dsh-comfort/llm/surgery/read
 *   POST /api/dsh-comfort/llm/surgery/apply
 *
 * 旧前缀 `/api/dsh-comfort-by-llm/*` 保留为兼容别名（含旧的 state/set，由
 * `../routes-settings.js` 注册到统一设置路由）。连接准入由入口 guard 统一执行，
 * POST 做同源校验；响应带 no-store。
 */

import { JSON_HEADERS, readBody, requireSameOrigin } from '../http-guards.js'

const PREFIX = '/api/dsh-comfort/llm'
const LEGACY_PREFIX = '/api/dsh-comfort-by-llm'
const PREFIXES = [PREFIX, LEGACY_PREFIX]

export function createLlmRoutes ({
  assist,
  surgery,
  log,
}) {

  const SURGERY_CONFLICT_REASONS = new Set([
    'disabled',
    'target-busy',
    'already-applied',
    'compaction-active',
    'open-turn-in-range',
    'protected-in-range',
    'unbalanced-range',
    'not-on-surface',
    'system-in-range',
    'range-reversed',
    'corrupt-surface',
  ])
  const SURGERY_SERVER_REASONS = new Set([
    'append-failed',
    'internal-error',
    'session-lookup-failed',
    'session-list-failed',
  ])

  function surgeryStatus (result) {
    if (result && result.ok === true) return 200
    const reason = result && typeof result.reason === 'string' ? result.reason : ''
    if (reason === 'surgery-unavailable' || reason === 'session-service-unavailable') return 503
    if (reason === 'session-not-live') return 404
    if (SURGERY_CONFLICT_REASONS.has(reason)) return 409
    if (SURGERY_SERVER_REASONS.has(reason)) return 500
    return 400
  }

  function sendSurgery (res, result) {
    const body = result && typeof result === 'object'
      ? result
      : { ok: false, reason: 'invalid-result', error: '手术服务返回了无效结果' }
    res.writeHead(surgeryStatus(body), JSON_HEADERS)
    res.end(JSON.stringify(body))
  }

  function surgeryMethod (name) {
    if (!surgery || typeof surgery[name] !== 'function') {
      return null
    }
    return surgery[name].bind(surgery)
  }

  async function runSurgery (res, name, payload) {
    const method = surgeryMethod(name)
    if (method === null) {
      sendSurgery(res, { ok: false, reason: 'surgery-unavailable', error: '上下文手术服务未就绪' })
      return
    }
    try {
      sendSurgery(res, await method(payload))
    } catch (error) {
      fail500(res, error)
    }
  }

  function pickInput (input, ...keys) {
    if (!input || typeof input !== 'object') return undefined
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(input, key)) return input[key]
    }
    return undefined
  }

  async function readJson (req, res) {
    const body = await readBody(req)
    if (body === null) { res.writeHead(413); res.end(); return null }
    let parsed
    try {
      parsed = JSON.parse(body || '{}')
    } catch {
      res.writeHead(400, JSON_HEADERS)
      res.end(JSON.stringify({ ok: false, reason: 'bad-json', error: '请求体不是合法 JSON' }))
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      res.writeHead(400, JSON_HEADERS)
      res.end(JSON.stringify({ ok: false, reason: 'bad-json', error: '请求体必须是 JSON 对象' }))
      return null
    }
    return parsed
  }

  /** 统一把未知异常收敛成 500，不让请求挂起。 */
  function fail500 (res, error) {
    try {
      log.warn(`route failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!res.headersSent) res.writeHead(500, JSON_HEADERS)
      res.end(JSON.stringify({ ok: false, reason: 'internal-error', error: '插件内部错误' }))
    } catch { /* 连接已断，忽略 */ }
  }

  const definitions = [
    {
      path: '/suggest',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const input = await readJson(req, res)
        if (input === null) return
        const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
        if (sessionId === '' || sessionId.length > 200) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'missing-session', error: '缺少 sessionId 或长度非法' }))
          return
        }
        if (!assist || typeof assist.suggest !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'assist-unavailable', error: '提示词辅助能力未就绪' }))
          return
        }
        try {
          const result = await assist.suggest({ sessionId, force: input?.force === true })
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: true,
            suggestions: Array.isArray(result?.suggestions) ? result.suggestions : [],
            turn: Number.isInteger(result?.turn) ? result.turn : 0,
            cached: result?.cached === true,
            ...(result?.empty === true ? { empty: true } : {}),
          }))
        } catch (error) {
          if (!error || !Number.isInteger(error.status)) { fail500(res, error); return }
          res.writeHead(error.status, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: false,
            reason: typeof error.code === 'string' ? error.code : 'suggest-failed',
            error: error && error.message ? error.message : String(error),
          }))
        }
      },
    },
    {
      path: '/optimize',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const input = await readJson(req, res)
        if (input === null) return
        const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
        if (sessionId.length > 200) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'missing-session', error: 'sessionId 长度非法' }))
          return
        }
        if (typeof input?.text !== 'string') {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'bad-request', error: '需要字符串 text' }))
          return
        }
        if (!assist || typeof assist.optimize !== 'function') {
          res.writeHead(503, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, reason: 'assist-unavailable', error: '提示词辅助能力未就绪' }))
          return
        }
        try {
          const result = await assist.optimize({ sessionId: sessionId === '' ? undefined : sessionId, text: input.text })
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, text: typeof result?.text === 'string' ? result.text : '' }))
        } catch (error) {
          if (!error || !Number.isInteger(error.status)) { fail500(res, error); return }
          res.writeHead(error.status, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: false,
            reason: typeof error.code === 'string' ? error.code : 'optimize-failed',
            error: error && error.message ? error.message : String(error),
          }))
        }
      },
    },
    {
      path: '/surgery/sessions',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
        await runSurgery(res, 'sessions', {})
      },
    },
    {
      path: '/surgery/list',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const input = await readJson(req, res)
        if (input === null) return
        await runSurgery(res, 'list', {
          sessionId: pickInput(input, 'sessionId'),
          callerSession: null,
        })
      },
    },
    {
      path: '/surgery/read',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const input = await readJson(req, res)
        if (input === null) return
        await runSurgery(res, 'read', {
          sessionId: pickInput(input, 'sessionId'),
          callerSession: null,
          startSeq: pickInput(input, 'start_seq', 'startSeq'),
          endSeq: pickInput(input, 'end_seq', 'endSeq'),
          offset: pickInput(input, 'offset'),
          maxChars: pickInput(input, 'max_chars', 'maxChars'),
        })
      },
    },
    {
      path: '/surgery/apply',
      handler: async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        if (!requireSameOrigin(req, res)) return
        const input = await readJson(req, res)
        if (input === null) return
        await runSurgery(res, 'apply', {
          sessionId: pickInput(input, 'sessionId'),
          callerSession: null,
          segments: pickInput(input, 'segments'),
          startSeq: pickInput(input, 'start_seq', 'startSeq'),
          endSeq: pickInput(input, 'end_seq', 'endSeq'),
          summary: pickInput(input, 'summary'),
          confirm: pickInput(input, 'confirm'),
          impact: pickInput(input, 'impact'),
          callId: pickInput(input, 'callId'),
        })
      },
    },
  ]

  return PREFIXES.flatMap((prefix) => definitions.map((definition) => ({
    kind: 'exact',
    path: prefix + definition.path,
    handler: definition.handler,
  })))
}
