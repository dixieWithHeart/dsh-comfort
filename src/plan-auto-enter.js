/**
 * 自动进入 Plan 模式：模型工具 `enter_plan_mode` 的权限校验、输出契约与开放轮次投影。
 *
 * 入口 `plan-auto-enter.js` 只做接线（注册投影与工具）；本模块不导入宿主包，便于离线单测。
 * 宿主 0.3.0-rc.5 对应实现：
 *   @deepseek-ai/dsh-plan-mode  src/index.ts      (get/set)
 *   @deepseek-ai/dsh-tool-goal  src/authority.ts  (顶层 + 活跃 driver + 人类直接轮次)
 *   @deepseek-ai/dsh-tool-goal  src/projection.ts (开放轮次投影)
 */

export const PLAN_AUTO_ENTER_TOOL_NAME = 'enter_plan_mode'
export const PLAN_AUTO_ENTER_PROJECTION_KEY = 'dshComfortPlanAutoEnterTurn'
export const PLAN_AUTO_ENTER_PROJECTION_VERSION = 1

export const DEFAULT_TOOL_DESCRIPTION =
  '在符合 Plan 模式条件且尚未开始修改时调用，进入计划模式；只能在顶层 Agent 的人类直接轮次调用；'
  + 'Goal Round、active goal、子 Agent、Plan 模式已开启时不要调用。'

const TURN_STATE_SCHEMA = {
  parse (value) {
    if (value === null) return null
    if (value !== null && typeof value === 'object'
      && typeof value.directHuman === 'boolean'
      && typeof value.goalMessage === 'boolean') {
      return value
    }
    throw new TypeError('plan auto-enter turn state must be null or { directHuman: boolean, goalMessage: boolean }')
  },
}

export const PLAN_AUTO_ENTER_TURN_PROJECTION = {
  key: PLAN_AUTO_ENTER_PROJECTION_KEY,
  stateVersion: PLAN_AUTO_ENTER_PROJECTION_VERSION,
  stateSchema: TURN_STATE_SCHEMA,
  init: () => null,
  apply (state, event) {
    switch (event.type) {
      case 'turn/start':
        return { directHuman: false, goalMessage: false }
      case 'turn/end':
        return null
      case 'user/message': {
        if (state === null) return state
        const source = event.data && typeof event.data === 'object' ? event.data.source : undefined
        const kind = source && typeof source === 'object' ? source.kind : undefined
        if (kind === 'goal') {
          return state.goalMessage ? state : { ...state, goalMessage: true }
        }
        if (kind === 'user') {
          return state.directHuman ? state : { ...state, directHuman: true }
        }
        return state
      }
      default:
        return state
    }
  },
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'result'],
  properties: {
    ok: { type: 'boolean' },
    result: { type: 'string', enum: ['queued', 'committed', 'cancelled', 'noop', 'already', 'rejected'] },
    active: { type: 'boolean' },
    pending: { type: 'boolean' },
    reason: { type: 'string' },
    error: { type: 'string' },
  },
}

const SET_OUTCOMES = new Set(['queued', 'committed', 'cancelled', 'noop'])

function rejected (reason, error) {
  return { ok: false, result: 'rejected', reason, error }
}

function errorMessage (error) {
  return error instanceof Error ? error.message : String(error)
}

/** 把工具结果转成模型可见文本；包含结果字段与“下一步生效”提示。 */
export function renderPlanAutoEnterResult (value) {
  if (!value || value.ok !== true) {
    const reason = value && typeof value.reason === 'string' ? value.reason : 'unknown'
    const error = value && typeof value.error === 'string' ? value.error : 'enter_plan_mode was rejected'
    return `enter_plan_mode rejected (${reason}): ${error}`
  }
  switch (value.result) {
    case 'queued':
      return 'Plan mode entry queued (result: queued); it takes effect from the next step.'
    case 'committed':
      return 'Plan mode enabled (result: committed); it takes effect from the next step.'
    case 'cancelled':
      return 'Plan mode exit cancelled (result: cancelled); plan mode remains active.'
    case 'noop':
      return 'Plan mode unchanged (result: noop).'
    case 'already':
      if (value.pending === true) {
        return 'Plan mode entry is already pending (result: already); it takes effect from the next step.'
      }
      return 'Plan mode is already active (result: already); nothing changed.'
    default:
      return `enter_plan_mode finished (result: ${String(value.result)}).`
  }
}

/**
 * 工具执行体：只有顶层 Agent 的活跃 driver + 人类直接轮次、且无 goal 冲突时才调用
 * `planMode.set(agent, true)`。所有拒绝都返回结构化原因，不改变任何状态。
 */
export async function executePlanAutoEnter (exec, deps) {
  const agents = deps && typeof deps.getAgents === 'function' ? deps.getAgents() : undefined
  const agent = exec && exec.agent
  if (!agent) return rejected('agent-required', 'enter_plan_mode requires a calling agent.')
  if (!agents || typeof agents.get !== 'function' || agents.get(agent.id) !== agent
    || agent.status !== 'running'
    || (typeof agents.currentInitiator === 'function' && agents.currentInitiator() !== agent)) {
    return rejected('driver-required', 'enter_plan_mode requires the exact live calling agent inside its active driver.')
  }
  if (agent.session && agent.session.header && agent.session.header.origin === 'subagent') {
    return rejected('subagent-not-allowed', 'enter_plan_mode cannot be called from a subagent session.')
  }
  let turn
  try {
    turn = deps && typeof deps.turnOf === 'function' ? deps.turnOf(agent.session) : null
  } catch (error) {
    return rejected('turn-state-unavailable', `Could not read the current turn state: ${errorMessage(error)}`)
  }
  if (turn === null || turn === undefined) {
    return rejected('no-open-turn', 'enter_plan_mode requires an open model turn.')
  }
  if (turn.goalMessage === true) {
    return rejected('goal-round-not-allowed', 'enter_plan_mode cannot be called during a Goal Round.')
  }
  if (turn.directHuman !== true) {
    return rejected('direct-human-required', 'enter_plan_mode requires a direct human message in the current top-level turn.')
  }
  let goals
  try {
    goals = deps && typeof deps.getGoals === 'function' ? deps.getGoals() : undefined
  } catch {
    goals = undefined
  }
  if (goals && typeof goals.get === 'function') {
    let goal
    try {
      goal = goals.get(agent)
    } catch (error) {
      return rejected('goal-state-unavailable', `Could not read the current goal state: ${errorMessage(error)}`)
    }
    if (goal && goal.phase === 'active') {
      return rejected('active-goal-not-allowed', 'enter_plan_mode cannot be called while the session has an active goal.')
    }
  }
  const planMode = deps && deps.planMode
  if (!planMode || typeof planMode.get !== 'function' || typeof planMode.set !== 'function') {
    return rejected('plan-mode-unavailable', 'The plan mode service is unavailable.')
  }
  let before
  try {
    before = planMode.get(agent)
  } catch (error) {
    return rejected('plan-state-unavailable', `Could not read the current plan mode state: ${errorMessage(error)}`)
  }
  const active = before && before.active === true
  const pending = before && before.pending === true
  if (active || pending) {
    return { ok: true, result: 'already', active, pending }
  }
  let outcome
  try {
    outcome = planMode.set(agent, true)
  } catch (error) {
    return rejected('plan-mode-set-failed', `Could not enter plan mode: ${errorMessage(error)}`)
  }
  if (!SET_OUTCOMES.has(outcome)) {
    return rejected('plan-mode-set-failed', `Unexpected plan mode outcome: ${String(outcome)}`)
  }
  let after = outcome === 'queued'
    ? { active: false, pending: true }
    : outcome === 'committed' || outcome === 'cancelled'
      ? { active: true, pending: false }
      : { active: false, pending: false }
  try {
    const current = planMode.get(agent)
    if (current && typeof current === 'object') {
      after = { active: current.active === true, pending: current.pending === true }
    }
  } catch { /* 读取失败时沿用按 outcome 推断的状态 */ }
  return { ok: true, result: outcome, active: after.active, pending: after.pending }
}

/** 构造 `enter_plan_mode` 工具定义；依赖注入方便离线测试。 */
export function createEnterPlanModeTool (deps) {
  return {
    name: PLAN_AUTO_ENTER_TOOL_NAME,
    host: 'independent',
    description: DEFAULT_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
      required: [],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderPlanAutoEnterResult(value) }],
    },
    execute: (_args, exec) => {
      if (deps && typeof deps.isEnabled === 'function' && !deps.isEnabled()) {
        return rejected('disabled', 'enter_plan_mode is disabled in dsh-comfort settings.')
      }
      return executePlanAutoEnter(exec, deps)
    },
    presentCall: () => ({ card: 'generic', title: 'Enter plan mode', kind: 'other' }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Enter plan mode', content: result.content }),
  }
}
