/**
 * 推理死循环防护模块装配入口（原 dsh-doom-loop-guard 1.6.3，2026-12-26 并入 dsh-comfort）。
 *
 * 主入口只负责把统一设置分片与日志传进来；本模块负责：
 *   · 防护记录存储、音效、系统通知；
 *   · 上下文压力投影与 llm/stream 实时监听（等服务就绪后挂载，缺服务不拖累其余功能）；
 *   · 历史记录标题回填（可选 sessionQuery）；
 *   · 路由数组（由主入口统一注册与 guard）。
 * 不做 enabled 早退：关闭只停实时检测，设置态与路由仍可用。
 */

import { backfillTitles, createEventStore } from './events.js'
import { attachLive } from './live.js'
import { createNotifier } from './notify.js'
import { createPressureProjection } from './pressure.js'
import { createRoutes } from './routes.js'
import { createSoundPlayer } from './sound.js'

export function applyDoomLoop (ctx, deps = {}) {
  const log = deps.log || ctx.logger('dsh-comfort:doom-loop')
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : () => undefined
  const persist = typeof deps.persist === 'function' ? deps.persist : null
  const isEnabled = typeof deps.isEnabled === 'function' ? deps.isEnabled : () => true

  const sound = createSoundPlayer(log)
  const notifier = createNotifier(log)
  const eventStore = createEventStore(log)
  ctx.effect(() => () => { sound.dispose(); notifier.dispose() })
  ctx.effect(() => () => eventStore.dispose())

  /** 实时检测使用主设置与页面总开关的与；未拿到设置时按关闭处理。 */
  const getLiveOptions = () => {
    const options = getSettings()
    if (!options || typeof options !== 'object') return { enabled: false }
    if (!isEnabled()) return { ...options, enabled: false }
    return options
  }

  /** 读到当前分片；页面总开关关闭时返回的仍是分片本身（设置页可编辑，状态自行显示暂停）。 */
  const getOptions = () => {
    const options = getSettings()
    return options && typeof options === 'object' ? options : {}
  }

  function wireRuntime (runtimeCtx) {
    if (!runtimeCtx || typeof runtimeCtx.effect !== 'function') {
      log.warn('doom-loop runtime context unavailable: live listener not attached')
      return
    }
    const projections = runtimeCtx.sessionProjections && typeof runtimeCtx.sessionProjections.register === 'function'
      ? runtimeCtx.sessionProjections
      : null
    if (projections) {
      try {
        runtimeCtx.effect(() => projections.register(createPressureProjection()), 'dsh-comfort-doom-loop-pressure')
      } catch (error) {
        log.warn(`pressure projection register failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } else {
      log.warn('sessionProjections 不可用：上下文关联敏感度关闭，阈值固定')
    }
    try {
      runtimeCtx.effect(() => attachLive(runtimeCtx, getLiveOptions, log, projections, sound, eventStore, notifier), 'dsh-comfort-doom-loop-live')
    } catch (error) {
      log.warn(`live listener attach failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 原插件 inject 为 ['sessionProjections', 'agents']：按 Cordis 服务就绪时机挂载实时监听；
  // 测试 / 无 inject 的上下文直接在当前 ctx 上挂载（缺服务时内部按降级路径处理）。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionProjections', 'agents'], (runtimeCtx) => {
      wireRuntime(runtimeCtx)
    })
  } else {
    wireRuntime(ctx)
  }

  // 历史记录回填会话标题：旧记录只有 sessionId（title 为空），用宿主 sessionQuery 折叠最新标题。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionQuery'], (qctx) => {
      const query = qctx && (qctx.sessionQuery ?? (typeof qctx.get === 'function' ? qctx.get('sessionQuery') : undefined))
      if (!query || typeof query.readTitleSnapshots !== 'function') return
      qctx.effect(() => {
        backfillTitles(eventStore, query, log).catch((error) => {
          log.warn(`event title backfill failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        return () => {}
      }, 'dsh-comfort-doom-loop-title-backfill')
    })
  }

  const routes = createRoutes({
    getOptions,
    persist,
    playSound: (extra) => sound.play({
      ...getOptions(),
      ...(extra || {}),
      // 试听指定音色时必须绕过自定义路径，否则点哪个音色都会播用户自定义文件
      soundPath: extra && extra.soundset ? '' : getOptions().soundPath,
      soundCooldownMs: 0
    }),
    getEvents: () => eventStore.list(),
    clearEvents: () => eventStore.clear(),
    log
  })

  return { routes, eventStore, sound, notifier }
}
