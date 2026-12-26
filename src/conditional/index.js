/**
 * 条件规则 —— 装配层。
 *
 * 一条链路：
 *   事件 → 会话状态缓存 → text() 求值 → ctx.systemPrompt.context() → 运行时上下文快照
 *
 * 装配纪律（与项目其他插件一致）：
 *   1. 可选服务判断存在性，缺一个不能把其他注册一起带走
 *   2. 所有注册放进 ctx.effect 并返回清理函数
 *   3. 不做“enabled=false 就 apply 早退”：路由与设置页要始终可用
 *   4. text() 必须同步且只读内存：每步都会被调用，不能读盘、不能 await
 *
 * @module dsh-conditional-rules
 */

import {
  CONTEXT_NAME, CONTEXT_ORDER, NOTICE_CONTEXT_NAME, NOTICE_CONTEXT_ORDER, NOTICE_TEXT, VERSION,
} from './constants.js'
import { matchRules } from './match.js'
import { renderRules } from './render.js'
import { createRoutes } from './routes.js'
import { resolveOptions } from './rules.js'
import {
  allStates, hitCountsBySession, hitStats, lastActiveSessionId,
  noteContextSample, noteHit, notePreStep, noteSessionEvent, noteTool, sessionIdOf, stateOf,
} from './session-state.js'
import { flushStats, loadStats, recordHit, snapshot as statsSnapshot } from './stats.js'
import { createToolDefinition } from './tool.js'
import { record as recordTrace } from './trace.js'

export const name = 'dsh-conditional-rules'

/** tools 是给 Agent 用的配置通道；systemPrompt 是注入载体。webServer 缺失时只是没有设置页路由。 */
export const inject = ['systemPrompt', 'tools']

/** 从本步消息里取最后一条“用户撰写”的文本。 */
function lastUserText (messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || !message.source || message.source.kind !== 'user') continue
    const content = message.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      const text = content.filter((part) => part && part.type === 'text').map((part) => part.text).join('\n')
      if (text) return text
    }
  }
  return ''
}

/**
 * 补齐占用状态（重启恢复旧会话后内存态清空、request/context 不再追加时尤其需要）：
 *   1. 优先读宿主 tokenMeter.contextPressure(session)（与插件 pressure 口径一致，投影可从日志恢复）；
 *   2. 回落 session.requestContext().contextWindow + 日志最后一条 assistant/message 的 usage。
 * 两条路都只在内存里读写，可在 text() / pre-step / session/event 中同步调用。
 */
function seedContextState (ctx, sessionId, session) {
  if (!sessionId || typeof sessionId !== 'string') return
  const current = stateOf(sessionId)
  if (typeof current.percent === 'number'
    && typeof current.contextWindow === 'number' && current.contextWindow > 0) return
  try {
    const meter = ctx && typeof ctx.get === 'function' ? ctx.get('tokenMeter') : undefined
    if (meter && typeof meter.contextPressure === 'function') {
      const snap = meter.contextPressure(session)
      if (snap && (Number.isFinite(snap.contextWindow) || Number.isFinite(snap.pressureTokens))) {
        noteContextSample(sessionId, { contextWindow: snap.contextWindow, usedTokens: snap.pressureTokens })
      }
    }
  } catch { /* 可选服务：缺失或抛错时走会话回落 */ }
  if (typeof stateOf(sessionId).percent === 'number') return

  let contextWindow
  try {
    const rc = session && typeof session.requestContext === 'function' ? session.requestContext() : undefined
    if (rc && Number.isFinite(rc.contextWindow) && rc.contextWindow > 0) contextWindow = rc.contextWindow
  } catch { /* ignore */ }
  let usedTokens
  try {
    const events = session && typeof session.snapshotEvents === 'function'
      ? session.snapshotEvents()
      : (session && Array.isArray(session.events) ? session.events : null)
    if (Array.isArray(events)) {
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]
        if (!event || event.type !== 'assistant/message') continue
        const usage = event.data && event.data.usage
        if (!usage || typeof usage !== 'object') continue
        const used = (usage.inputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0)
        if (used > 0) { usedTokens = used; break }
      }
    }
  } catch { /* ignore */ }
  if (contextWindow !== undefined || usedTokens !== undefined) {
    noteContextSample(sessionId, { contextWindow, usedTokens })
  }
}

export function applyConditional (ctx, deps = {}) {
  const log = ctx.logger('dsh-comfort:conditional')
  const version = deps.version || VERSION
  const globalEnabled = () => (typeof deps.isEnabled === 'function' ? deps.isEnabled() : true)
  const persistSlice = (next) => {
    try { return deps.persist ? deps.persist(next) !== false : true } catch (error) {
      log.warn(`settings save failed: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }
  let settings = typeof deps.getSettings === 'function' ? deps.getSettings() : resolveOptions(deps.defaults || {})
  if (!settings.enabled) log.info('条件规则已在设置中关闭，设置页仍可用')
  // 统计是持久化的：启动时读入，命中时更新（节流落盘），卸载时 flush
  loadStats(log)

  const getSettings = () => settings
  const setSettings = (next) => { settings = next }
  /** 主设置路由的嵌套命名空间补丁改动统一设置后，同步本地副本。 */
  const syncSettings = (next) => {
    if (next && typeof next === 'object' && !Array.isArray(next)) settings = next
  }

  // ── 会话状态：事件写入，text() 只读 ──────────────────────────────────
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/pre-step', async ({ agent, messages, step }, next) => {
      try {
        const sessionId = agent && agent.session && agent.session.id ? agent.session.id : ''
        if (sessionId) {
          // 工作目录在 session.header.cwd（Session 本身没有 cwd 字段），
          // 取错会让 project 作用域永远不命中
          const session = agent.session
          const cwd = (session.header && session.header.cwd) || ''
          notePreStep(sessionId, { step, userText: lastUserText(messages), cwd })
          seedContextState(ctx, sessionId, session)
        }
      } catch (error) {
        log.warn(`pre-step state failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      // 不拥有决策：必须把 next() 的结果原样交回
      return next()
    }), 'conditional-inject-pre-step')

    ctx.effect(() => ctx.on('session/event', (session, event) => {
      try {
        const id = session && typeof session.id === 'string' ? session.id : ''
        if (id) {
          noteSessionEvent(id, event)
          if (event && (event.type === 'assistant/message' || event.type === 'request/context')) {
            seedContextState(ctx, id, session)
          }
        }
      } catch (error) {
        log.warn(`session event state failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }), 'conditional-inject-session-event')

    // tools/pre-execute 是 waterfall：必须 return next()，否则框架读到 undefined.kind 直接崩，
    // 而且会让**所有工具调用**失败（不只是本插件的）。观察者只记状态，不干预决策。
    // exec 的契约是 ToolExecutionInput：工具名在顶层 name（没有 exec.tool 字段），
    // 会话走 exec.agent.session。
    ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        const sessionId = exec && exec.agent && exec.agent.session ? exec.agent.session.id : ''
        const toolName = exec && typeof exec.name === 'string' ? exec.name : ''
        if (sessionId) noteTool(sessionId, toolName, 'before')
      } catch (error) {
        log.warn(`tool pre state failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return next()
    }), 'conditional-inject-tool-pre')

    // tools/post-execute 同样是 waterfall，签名是 (exec, result, next)
    ctx.effect(() => ctx.on('tools/post-execute', async (exec, result, next) => {
      try {
        const sessionId = exec && exec.agent && exec.agent.session ? exec.agent.session.id : ''
        const toolName = exec && typeof exec.name === 'string' ? exec.name : ''
        if (sessionId) noteTool(sessionId, toolName, 'after')
      } catch (error) {
        log.warn(`tool post state failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return next()
    }), 'conditional-inject-tool-post')
  } else {
    log.warn('ctx.on 不可用：条件规则退化为静态求值')
  }

  // ── 运行时上下文段 ──────────────────────────────────────────────────
  const prompt = ctx.systemPrompt
  if (!prompt || typeof prompt.context !== 'function') {
    log.warn('systemPrompt.context 不可用：注入未注册')
  } else {
    ctx.effect(() => prompt.context({
      name: CONTEXT_NAME,
      order: CONTEXT_ORDER,
      // 关闭插值：{{percent}} 这类的处理权在我们自己手里，交给框架会在遇到
      // 未注册变量时抛错（renderPrompt 对未知引用抛出）
      interpolate: false,
      text: (assembleContext) => {
        try {
          const current = settings
          if (!globalEnabled() || !current.enabled || current.rules.length === 0) return ''
          const sessionId = sessionIdOf(assembleContext)
          if (!sessionId) return ''
          const state = stateOf(sessionId)
          const matched = matchRules(current.rules, state)
          if (matched.length === 0) return ''
          // 幂等登记：同回合内多次 assemble 结果恒定，跨回合才由 once/cooldown 抑制
          noteHit(sessionId, matched)
          // 持久化统计：同规则同回合只记一次（内部去重），跨会话累计
          recordHit(sessionId, matched, state.turn)
          const rendered = renderRules(matched, state, state.toolName)
          // 另记一份到本地 trace：对话里只在快照文本变化时才追加，恒定内容看不到重复
          recordTrace({ sessionId, rules: matched, text: rendered })
          return rendered
        } catch (error) {
          log.warn(`context render failed: ${error instanceof Error ? error.message : String(error)}`)
          return ''
        }
      },
    }), 'conditional-inject-context')

    // 约定段：只告诉模型“这个标签是什么”，不含任何规则内容。
    // 走 context 而非 section：persona 的 complete: true 会让装配只保留那一个 section，
    // 插件 section 全部被丢弃（2026-11-15 实测，详见 constants.js 的同名注释）。
    // 没有启用规则时返回空串，框架的 renderContextSections 会过滤掉空文本，不给不用的人加噪音。
    ctx.effect(() => prompt.context({
      name: NOTICE_CONTEXT_NAME,
      order: NOTICE_CONTEXT_ORDER,
      // 至少要有一条启用的规则才有注入可言；全部停用时同样不加噪音
      text: () => (
        globalEnabled() && settings.enabled && settings.rules.some((rule) => rule.enabled !== false) ? NOTICE_TEXT : ''
      ),
    }), 'conditional-inject-notice')
  }

  // ── Agent 工具：一句话建规则 ────────────────────────────────────────
  if (!ctx.tools || typeof ctx.tools.register !== 'function') {
    log.warn('tools 服务不可用：cond_inject 未注册')
  } else {
    ctx.effect(() => {
      try {
        const dispose = ctx.tools.register(createToolDefinition({
          getSettings,
          setSettings,
          persist: (next) => persistSlice(next),
          log,
        }))
        log.info('cond_inject tool registered')
        return dispose
      } catch (error) {
        log.warn(`tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
        return () => {}
      }
    }, 'conditional-inject-tool')
  }

  // ── 设置页路由 ──────────────────────────────────────────────────────
  if (typeof ctx.inject !== 'function') {
    log.warn('webServer 不可用：设置页路由未注册')
  } else {
    ctx.inject(['webServer'], (wctx) => {
      const server = wctx && wctx.webServer
      if (!server || typeof server.register !== 'function') {
        log.warn('webServer 缺失：设置页路由未注册')
        return
      }
      // 注册挂在 webServer 的上下文上，随它一起释放
      wctx.effect(() => {
        const routes = createRoutes({
          getSettings,
          setSettings,
          persist: (next) => persistSlice(next),
          sessionSummary: () => {
            const states = allStates()
            return {
              sessions: states.map((state) => ({
                sessionId: state.sessionId,
                turn: state.turn,
                percent: typeof state.percent === 'number' ? Number(state.percent.toFixed(1)) : null,
              })),
              // “当前会话”按最近活动挑，不能靠 Map 插入顺序（多会话时会张冠李戴）
              currentSessionId: lastActiveSessionId(),
              // 命中按会话分组，另给跨会话聚合
              hitsBySession: hitCountsBySession(),
              hitStats: hitStats(),
              // 持久化看板数据（按命中次数降序）
              stats: statsSnapshot(),
            }
          },
          log,
        })
        /** 连接准入：宿主 connection 服务缺失时放行，兼容旧宿主与 mock。 */
        const rejectUnadmitted = (req, res) => {
          const connection = (typeof wctx.get === 'function' ? wctx.get('connection') : undefined) ?? wctx.connection
          if (!connection || typeof connection.requestRejection !== 'function') return false
          const rejection = connection.requestRejection(req)
          if (rejection !== 401 && rejection !== 403) return false
          res.writeHead(rejection, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({
            ok: false,
            reason: rejection === 401 ? 'unauthenticated' : 'forbidden',
            error: rejection === 401 ? '需要已认证的 DSH 连接' : '请求未通过连接准入',
          }))
          return true
        }
        /** 写请求同源校验：带 Origin 且与 Host 不一致时拒绝；无 Origin 放行。 */
        const rejectCrossOrigin = (req, res) => {
          const origin = req.headers?.origin
          if (typeof origin !== 'string' || origin === '') return false
          let same = false
          try { same = new URL(origin).host === req.headers?.host } catch { same = false }
          if (same) return false
          res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, reason: 'cross-origin', error: '只接受同源请求' }))
          return true
        }
        // 路由兜底：先过准入与同源，再把未捕获异常转 500，既不让请求挂起，也不冒泡到宿主进程
        const guard = (handler) => async (req, res) => {
          try {
            if (rejectUnadmitted(req, res)) return
            if (req.method !== 'GET' && req.method !== 'HEAD' && rejectCrossOrigin(req, res)) return
            await handler(req, res)
          } catch (error) {
            log.warn(`route failed: ${error instanceof Error ? error.message : String(error)}`)
            try {
              if (res.headersSent) {
                res.end()
              } else {
                res.writeHead(500, { 'content-type': 'application/json' })
                res.end(JSON.stringify({ ok: false, error: 'plugin internal error' }))
              }
            } catch { /* 连接已断，忽略 */ }
          }
        }
        const disposers = routes.map((route) => {
          try {
            return server.register({ ...route, auth: 'required', handler: guard(route.handler) })
          } catch (error) {
            // 单条路由注册失败不该连累其它路由
            log.warn(`route register failed: ${route.path}: ${error instanceof Error ? error.message : String(error)}`)
            return () => {}
          }
        })
        return () => {
          for (const dispose of disposers) {
            try { if (typeof dispose === 'function') dispose() } catch { /* 已释放 */ }
          }
        }
      })
    })
  }

  // 卸载 / 热重载前把统计里未落盘的改动写掉
  ctx.effect(() => () => flushStats(), 'conditional-inject-stats-flush')

  log.info(`ready v${version} (rules=${settings.rules.length})`)
  return { syncSettings }
}
