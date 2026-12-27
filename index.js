/**
 * dsh-comfort 装配层。只做接线：设置生命周期 → 路由。
 *
 * 后续加功能时的位置：
 *   · 纯宿主能力（要读写会话、抓 fs 变更）→ 在 src/ 下新建模块，在此处注入；
 *   · 纯浏览器能力（点卡片、撤回按钮等）→ 客户端 client.js 的 FEATURES 注册表加一项，
 *     实现放 client.<feature>.js chunk（`require.async('./client.xxx.js')`）。
 *
 * 三条装配规则：
 *   1. 可选服务（`ctx.inject` / `wctx.webServer`）先判存在，缺一个不能带走其他注册；
 *   2. 所有注册放进 `ctx.effect` 并返回清理函数；
 *   3. 不放“`enabled: false` 就 apply 早退”——那会让设置页也打不开，用户无法自行恢复。
 *
 * @module dsh-comfort
 */

import { VERSION, featureState } from './src/constants.js'
import { resolveOptions, loadSettings, saveSettings, settingsPath, notifySettingsChanged } from './src/settings.js'
import { createArchive } from './src/archive.js'
import { createCapture } from './src/capture.js'
import { createRewind } from './src/rewind.js'
import { createWorkspaceOrder } from './src/workspace-order.js'
import { createWorkspacePins } from './src/workspace-pins.js'
import { restoreTurn } from './src/restore.js'
import { createRoutes } from './src/routes.js'
import { createTurnChanges } from './src/turn-changes.js'
import { createInterruptContinue } from './src/interrupt-continue.js'
import { createLlmHost } from './src/llm/host.js'
import { createLlmRoutes } from './src/llm/routes.js'
import { featureState as llmFeatureState } from './src/llm/constants.js'
import { promptSummary } from './src/llm/prompts.js'
import { planPromptSummary } from './src/plan-prompt.js'
import { applyNotify } from './src/notify/host.js'
import { applyTitle } from './src/title/index.js'
import { applyConditional } from './src/conditional/index.js'
import { applyDoomLoop } from './src/doom-loop/host.js'

/** Loader identity for this plugin entry. 与 patch 行 id 一致。 */
export const name = 'dsh-comfort'

/**
 * LLM 体验优化并入后，宿主侧需要等待 tools / systemPrompt 服务 active 才注册工具与提示；
 * 其余服务（agents / sessions / llm / webServer 等）仍按可选服务现读、逐项降级。
 */
export const inject = ['tools', 'systemPrompt']

export function apply (ctx, config) {
  const log = ctx.logger('dsh-comfort')
  const options = resolveOptions(config)

  /** 生效设置：启动时读文件覆盖 patch 默认值，之后由设置页改写。 */
  let settings = { ...options }
  ctx.effect(() => {
    settings = loadSettings(log, options)
    notifySettingsChanged(settings)
    if (!settings.enabled) log.info('disabled by saved settings')
    return () => {}
  }, 'dsh-comfort-settings')

  /**
   * 中断继续：回合因可重试错误结束时自动补发 continue。
   * 设置从本插件设置现读，改设置后无需重启；agent 走可选服务。
   */
  const interruptContinue = createInterruptContinue({
    getAgents: () => (typeof ctx.get === 'function' ? ctx.get('agents') : undefined),
    getSettings: () => settings,
    log,
  })
  ctx.effect(() => {
    interruptContinue.wire(ctx)
    return () => interruptContinue.close()
  }, 'dsh-comfort-interrupt-continue')

  /** 设置页展示用：每个功能此刻是否生效 + 存储路径 + 续跑计数。 */
  const summary = () => ({
    features: { ...featureState(settings), ...llmFeatureState(settings) },
    modules: {
      notify: Boolean(settings.enabled && settings.notify.enabled),
      title: Boolean(settings.enabled && settings.title.enabled),
      conditional: Boolean(settings.enabled && settings.conditional.enabled),
      doomLoop: Boolean(settings.enabled && settings.doomLoop && settings.doomLoop.enabled),
    },
    settingsPath: settingsPath(),
    prompts: promptSummary(settings),
    planPrompt: planPromptSummary(settings),
    continue: interruptContinue.state(),
  })

  /** 并入模块的设置分片写入：整份设置原子落盘并广播，失败时不修改内存。 */
  const persistModule = (namespace, slice) => {
    const next = { ...settings, [namespace]: slice }
    if (!saveSettings(log, next)) return false
    settings = next
    notifySettingsChanged(settings)
    return true
  }

  // ── 并入的原 dsh-notify-chime / dsh-session-title-rules / dsh-conditional-rules ──
  const notifyHandle = applyNotify(ctx, {
    getSettings: () => settings.notify,
    persist: (slice) => persistModule('notify', slice),
    isEnabled: () => Boolean(settings.enabled),
    getSettingsPath: settingsPath,
    version: VERSION,
    // 合并后 applyNotify 不再自己读 cordis.patch.yml 的 config；把解析好的 notify 初值传进去，
    // 让 `enabledByPatch` 与 reset 仍以 patch 默认值为准（而不是 host 硬编码 DEFAULTS）
    patchSettings: options.notify,
  })
  const conditionalHandle = applyConditional(ctx, {
    getSettings: () => settings.conditional,
    persist: (slice) => persistModule('conditional', slice),
    isEnabled: () => Boolean(settings.enabled),
    version: VERSION,
  })
  let titleHandle = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionProjections', 'sessionTitle', 'sessions'], (tctx) => {
      titleHandle = applyTitle(tctx, {
        getSettings: () => settings.title,
        persist: (slice) => persistModule('title', slice),
        isEnabled: () => Boolean(settings.enabled),
        getSettingsPath: settingsPath,
        version: VERSION,
      })
    })
  } else {
    log.warn('session 服务注入不可用：会话标题模块未加载')
  }

  /** 并入的推理死循环防护：事件存储/音效/通知/上下文压力投影/llm/stream 监听与新路由。 */
  const doomLoopHandle = applyDoomLoop(ctx, {
    getSettings: () => settings.doomLoop,
    persist: (slice) => persistModule('doomLoop', slice),
    isEnabled: () => Boolean(settings.enabled),
    log,
  })

  /** LLM 体验优化宿主侧：推荐 / 优化辅助调用、上下文自压缩工具与主动模式提示。 */
  const llmHost = createLlmHost(ctx, { getSettings: () => settings, log })

  /** 撤回能力：agents / sessions / sessionQuery / attachments 都按可选服务读取。 */
  const rewind = createRewind({
    getAgents: () => (typeof ctx.get === 'function' ? ctx.get('agents') : undefined),
    getSessions: () => (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined),
    getSessionQuery: () => (typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined),
    getAttachments: () => (typeof ctx.get === 'function' ? ctx.get('attachments') : undefined),
    log,
  })

  /** 文件快照归档与捕获：捕获始终运行，恢复只在开关打开时执行。 */
  const archive = createArchive({
    warn: (error) => log.warn(`archive: ${error && error.message ? error.message : error}`),
  })
  ctx.effect(() => {
    const capture = createCapture({ archive, log })
    capture.wire(ctx)
    return () => {
      archive.close().catch(() => {})
    }
  }, 'dsh-comfort-capture')

  /** 历史轮改动摘要：宿主只存内存，这里落一份，供重启后补显文件列表。 */
  const turnChanges = createTurnChanges({ log })
  ctx.effect(() => {
    turnChanges.wire(ctx)
    return () => turnChanges.close()
  }, 'dsh-comfort-turn-changes')

  /**
   * 工作区自动排序：监听持久事件，按“最近互动”调 workspaceRegistry.insertBefore。
   * 置顶的工作区固定在最前；开关每次调度时现读，关闭后不再写入但保留已排顺序。
   */
  const pins = createWorkspacePins({
    warn: (error) => log.warn(`workspace pins: ${error && error.message ? error.message : error}`),
  })
  const workspaceOrder = createWorkspaceOrder({
    getRegistry: () => (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined),
    isEnabled: () => settings.autoOrderWorkspaces !== false,
    isTurnEndOnly: () => settings.autoOrderTurnEndOnly === true,
    isPauseOnHover: () => settings.autoOrderPauseOnHover !== false,
    getPinned: () => pins.list(),
    log,
  })
  ctx.effect(() => workspaceOrder.wire(ctx), 'dsh-comfort-workspace-order')

  // ── 设置页路由（宿主没 webServer 时不能崩）──────────────────────────────
  if (typeof ctx.inject !== 'function') {
    log.warn('webServer 不可用：设置页路由未注册')
  } else {
    ctx.inject(['webServer'], (wctx) => {
      if (!wctx || !wctx.webServer) {
        log.warn('webServer 服务未就绪：设置页路由未注册')
        return
      }
      wctx.effect(() => {
        const routes = [
          ...createRoutes({
            getSettings: () => settings,
            setSettings: (next) => { settings = next },
            persist: (next) => saveSettings(log, next),
            summary,
            rewind,
            changes: (sessionId, seq, turn) => turnChanges.list(sessionId, seq, turn),
            restoreTurn: (sessionId, turn) => restoreTurn({ archive, sessionId, turn, log }),
            pins,
            workspaceHold: (held, ttlMs) => workspaceOrder.setHeld(held, ttlMs),
            // 置顶是显式动作：即使自动排序关闭，也要立即把它移到最前
            reorder: () => workspaceOrder.reorderNow(true),
            onSettingsChange: (next) => {
              // 统一 /set 可带 notify / title / conditional / doomLoop 嵌套补丁：前三者同步本地副本，
              // 否则页面显示已改而运行行为仍旧，模块下次保存还会把补丁覆盖回去；
              // doomLoop 每次实时读取统一设置分片，无需缓存同步。
              if (notifyHandle && typeof notifyHandle.syncSettings === 'function') notifyHandle.syncSettings(next.notify)
              if (conditionalHandle && typeof conditionalHandle.syncSettings === 'function') conditionalHandle.syncSettings(next.conditional)
              if (titleHandle && typeof titleHandle.syncSettings === 'function') titleHandle.syncSettings(next.title)
              llmHost.syncSurgeryTools()
              notifySettingsChanged(next)
            },
            log,
          }),
          ...createLlmRoutes({ assist: llmHost.llmAssist, surgery: llmHost.surgeryService, log }),
          ...(Array.isArray(doomLoopHandle.routes) ? doomLoopHandle.routes : []),
        ]
        /**
         * 连接准入（0.3.0 实测）：路由注册时显式声明 `auth: 'required'`，宿主 WebServer
         * 按默认/声明策略经 Connection 的 `webserver/authorize` 做来源校验与凭证校验，
         * 拒绝发生在进入 handler 之前（401 / 403 / 503）。
         * 当前宿主已移除 `connection.requestRejection`；下面的复查只在旧宿主仍提供该方法时兜底，
         * 不存在时直接放行，不能把它当成 0.3.0 的准入门（真正的门是路由的 auth 声明）。
         * 每次请求现读服务，不缓存实例：服务可能晚于本插件挂载。
         */
        const rejectUnadmitted = (req, res) => {
          const connection = (typeof wctx.get === 'function' ? wctx.get('connection') : undefined) ?? wctx.connection
          if (!connection || typeof connection.requestRejection !== 'function') return false
          const rejection = connection.requestRejection(req)
          if (rejection !== 401 && rejection !== 403) return false
          res.writeHead(rejection, {
            'content-type': 'application/json',
            'cache-control': 'no-store',
          })
          res.end(JSON.stringify({
            ok: false,
            reason: rejection === 401 ? 'unauthenticated' : 'forbidden',
            error: rejection === 401 ? '需要已认证的 DSH 连接' : '请求未通过连接准入',
          }))
          return true
        }
        // 路由兜底：先过连接准入，再把未捕获异常转 500，既不让请求挂起，也不冒泡到宿主进程
        const guard = (handler) => async (req, res) => {
          try {
            if (rejectUnadmitted(req, res)) return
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
            return wctx.webServer.register({ ...route, auth: 'required', handler: guard(route.handler) })
          } catch (error) {
            // 单条路由注册失败不该连累其他路由
            log.warn(`route register failed: ${route.path}: ${error instanceof Error ? error.message : String(error)}`)
            return () => {}
          }
        })
        return () => disposers.forEach((d) => d())
      }, 'dsh-comfort-routes')
    })
  }

  log.info(`ready v${VERSION} (features=${JSON.stringify(featureState(settings))}, settings=${settingsPath()})`)
}
