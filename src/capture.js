/**
 * 捕获：把「哪个回合在看哪个文件」接起来，交给归档在变更前保存原文。
 *
 * 三条线：
 *   · `session/event` 跟踪每个会话当前打开的回合；
 *   · `tools/pre-execute` 用 WeakMap 把一次工具执行映射回它的会话（必须 `return next()`）；
 *   · `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent` 在真正落盘前读目标文件。
 *
 * 捕获始终运行（不论「撤回时恢复文件」开关），这样用户打开开关后能恢复更早的回合。
 * 所有异常都只 warn：捕获失败只损失一次恢复，不能影响正在进行的工具调用。
 *
 * 回合只从 `session/event` 追踪：不使用宿主已弃用的 `snapshotEvents()`。插件中途挂载时
 * 正在进行的回合会漏捕，代价是少一次恢复，换来不依赖会消失的读取器。
 */

/** 从会话日志尾部推导当前打开的回合；插件在回合中途挂载时的兜底。 */

/**
 * @param {object} deps
 * @param {{ record: (input: object) => Promise<object | null> }} deps.archive - 归档
 * @param {{ warn: Function, info: Function }} deps.log - 插件 logger
 */
export function createCapture ({ archive, log }) {
  /** sessionId → 当前打开的回合号 */
  const openTurns = new Map()
  /** 一次工具执行 → 它的会话（WeakMap，不泄漏） */
  const actors = new WeakMap()

  const warn = (message, error) => {
    try {
      log.warn(`${message}: ${error && error.message ? error.message : error}`)
    } catch {
      /* 日志失败不影响主流程 */
    }
  }

  function wire (ctx) {
    // 精简上下文（测试替身、无事件总线的组合）直接降级为「不捕获」
    if (typeof ctx.on !== 'function') return
    ctx.on('session/event', (session, event) => {
      try {
        const sessionId = session?.id
        if (typeof sessionId !== 'string' || sessionId === '') return
        if (event?.type === 'turn/start' && Number.isInteger(event.data?.turn)) {
          openTurns.set(sessionId, event.data.turn)
          return
        }
        if (event?.type === 'turn/end') openTurns.delete(sessionId)
      } catch (error) {
        warn('capture: turn tracking failed', error)
      }
    })

    ctx.on('session/disposed', (session) => {
      try {
        const sessionId = session?.id
        if (typeof sessionId === 'string') openTurns.delete(sessionId)
      } catch {
        /* 没有可清的状态 */
      }
    })

    // waterfall：观察式监听也必须交回 next()
    ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        const session = exec?.agent?.session
        const sessionId = session?.id
        if (typeof sessionId === 'string' && sessionId !== '') {
          actors.set(exec, { sessionId, session })
        }
      } catch {
        /* 映射尽力而为 */
      }
      return next()
    })

    if (typeof ctx.inject !== 'function') return

    ctx.inject(['fs'], (scope) => {
      const capture = async (target, actor) => {
        const owner = actors.get(actor)
        if (owner === undefined) return
        // 只认 session/event 追踪到的回合；没有就不捕获（插件中途挂载的回合漏捕）
        const turn = openTurns.get(owner.sessionId)
        if (!Number.isInteger(turn)) return
        let absolute
        try {
          absolute = scope.fs.processPath(target)
        } catch {
          return
        }
        if (typeof absolute !== 'string' || absolute === '') return
        const displayPath = typeof target?.displayPath === 'string' && target.displayPath !== ''
          ? target.displayPath
          : absolute
        await archive.record({ sessionId: owner.sessionId, turn, absolute, displayPath })
      }

      const listen = (eventName) => {
        scope.on(eventName, async (target, actor, next) => {
          const intent = await next()
          try {
            await capture(target, actor)
          } catch (error) {
            warn(`capture: ${eventName} failed`, error)
          }
          return intent
        }, { prepend: true })
      }

      try {
        listen('fs/write-intent')
        listen('fs/edit-intent')
        listen('fs/delete-intent')
      } catch (error) {
        warn('capture: fs hooks unavailable', error)
      }
    })
  }

  return { wire, openTurns }
}
