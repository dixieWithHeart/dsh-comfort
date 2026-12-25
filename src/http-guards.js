/**
 * HTTP 路由共用辅助：读请求体、query 解析、会话 id 校验与同源校验。
 *
 * 响应统一带 `cache-control: no-store`，避免设置页轮询拿到陈旧值。
 */

import { MAX_BODY_BYTES } from './constants.js'

export const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' }

/** 读满请求体；超限返回 null（上层回 413）。 */
export async function readBody (req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) return null
  }
  return body
}

/** 读 URL 上的 query；原生 URL 解析失败时给空集。 */
export function queryOf (req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

/** 撤回类路由的公共前置：会话 id 必须是非空字符串，且有长度上限。 */
export function requireSession (req, res) {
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
export function requireSameOrigin (req, res) {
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
