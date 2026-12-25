/**
 * dsh-comfort 的预设侧子入口：自动进入 Plan 模式（模型工具 `enter_plan_mode`）。
 *
 * 必须挂在 personal preset 的 `planning` 组内（与 `@deepseek-ai/dsh-plan-mode` 同级），
 * 因为 `ctx.planMode` 在该组内隔离；profile 侧的 dsh-comfort 宿主入口拿不到它。
 * 通过 package.json 的 `./plan-auto-enter` 子路径导出加载（preset 行 name 写
 * `dsh-comfort/plan-auto-enter`），不新增独立插件包，也不需要改 profile 依赖。
 */

import {
  PLAN_AUTO_ENTER_TURN_PROJECTION,
  createEnterPlanModeTool,
} from './src/plan-auto-enter.js'
import {
  PLAN_PROMPT_CONTEXT_NAME,
  PLAN_PROMPT_CONTEXT_ORDER,
  effectivePlanPrompt,
} from './src/plan-prompt.js'
import { readSavedSettings, latestKnownSettingsSnapshot, subscribeSettings } from './src/settings.js'

export const name = 'dsh-comfort-plan-auto-enter'

/** 依赖：工具注册表、隔离组内的 Plan 服务、活跃 driver 检查、开放轮次投影、系统提示词上下文。 */
export const inject = ['tools', 'planMode', 'agents', 'sessionProjections', 'systemPrompt']

/** 页面总开关与自动进入计划模式开关都打开时才启用。 */
function isPlanAutoEnterOn (settings) {
  return !settings || (settings.enabled !== false && settings.planAutoEnterEnabled !== false)
}

export async function apply (ctx) {
  const log = typeof ctx.logger === 'function'
    ? ctx.logger('dsh-comfort-plan-auto-enter')
    : { info () {}, warn () {} }
  const currentSettings = () => latestKnownSettingsSnapshot() ?? readSavedSettings()
  const planContextText = () => {
    const settings = currentSettings() ?? {}
    if (settings.enabled === false) return ''
    const prompt = effectivePlanPrompt(settings)
    if (isPlanAutoEnterOn(settings)) return prompt
    return `${prompt}\n\n（自动进入计划模式当前已关闭：不要调用 enter_plan_mode；若上方还写有进入后的工作或计划写法要求，仍按提示词与当前环境规则执行。）`
  }
  const turnProjection = await ctx.sessionProjections.register(PLAN_AUTO_ENTER_TURN_PROJECTION)
  ctx.effect(() => () => turnProjection.dispose(), 'dsh-comfort-plan-auto-enter-projection')
  if (ctx.systemPrompt && typeof ctx.systemPrompt.context === 'function') {
    ctx.effect(() => ctx.systemPrompt.context({
      name: PLAN_PROMPT_CONTEXT_NAME,
      order: PLAN_PROMPT_CONTEXT_ORDER,
      interpolate: false,
      text: planContextText,
    }), 'dsh-comfort-plan-auto-enter-context')
  } else {
    log.warn('systemPrompt.context 不可用：计划模式提示词未注册')
  }
  const definition = createEnterPlanModeTool({
    getAgents: () => ctx.agents,
    getGoals: () => (typeof ctx.get === 'function' ? ctx.get('goals') : undefined),
    planMode: ctx.planMode,
    turnOf: (session) => turnProjection.stateOf(session),
    isEnabled: () => isPlanAutoEnterOn(currentSettings()),
  })
  let disposeTool = null
  const syncTool = (saved) => {
    const on = isPlanAutoEnterOn(saved)
    if (on && disposeTool === null) {
      try {
        const dispose = ctx.tools.register(definition)
        disposeTool = typeof dispose === 'function' ? dispose : () => {}
        log.info('enter_plan_mode tool registered')
      } catch (error) {
        disposeTool = null
        log.warn(`enter_plan_mode tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } else if (!on && disposeTool !== null) {
      const dispose = disposeTool
      disposeTool = null
      try { dispose() } catch { /* 已卸载 */ }
      log.info('enter_plan_mode tool unregistered (disabled by settings)')
    }
  }
  ctx.effect(() => {
    syncTool(currentSettings())
    const unsubscribe = subscribeSettings((next) => syncTool(next))
    return () => {
      unsubscribe()
      if (disposeTool !== null) {
        const dispose = disposeTool
        disposeTool = null
        try { dispose() } catch { /* 已卸载 */ }
      }
    }
  }, 'dsh-comfort-plan-auto-enter-tool')
}
