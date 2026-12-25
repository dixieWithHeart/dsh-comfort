/**
 * 计划模式提示词：默认文本、有效值解析与设置页摘要。
 *
 * 由 `plan-auto-enter` 子入口通过 `systemPrompt.context` 注入，每次请求实时读取
 * 最新设置（空串 = 内置默认）；设置页失焦保存后下一次模型请求即生效。
 */

export const PLAN_PROMPT_MAX_CHARS = 8000
export const PLAN_PROMPT_CONTEXT_NAME = 'dsh-comfort:plan-auto-enter'
export const PLAN_PROMPT_CONTEXT_ORDER = 120

export const DEFAULT_PLAN_AUTO_ENTER_PROMPT = `## 何时调用 enter_plan_mode
仅在尚未开始改动且明显命中以下情况时调用：
1. 需求复杂且有多处需要用户对齐：范围、接口、数据流或验收口径存在多个待定项，直接动手容易返工；
2. 用户明确要求先出计划 / 先出方案 / 先设计，或明确要求进入计划模式；
3. 返工成本高：涉及跨模块、公共接口、数据结构或迁移、难以回退的改动，或需要较多验证。

## 不进入
- 单文件小改、小修 bug、普通问答、只读调研，或用户明确说直接做；
- 方案清楚且低成本可回退的常规改动；
- 已经开始改文件或配置后不中途进入；
- 拿不准时不自动进入，按普通流程处理或询问用户是否要出计划；
- Goal Round、active goal、子 Agent、当前已在计划模式时不调用。`

/** 当前生效的计划模式提示词：自定义非空时用自定义，否则回退内置默认。 */
export function effectivePlanPrompt (settings) {
  const custom = settings && typeof settings.planAutoEnterPrompt === 'string'
    ? settings.planAutoEnterPrompt.trim()
    : ''
  return custom === '' ? DEFAULT_PLAN_AUTO_ENTER_PROMPT : custom
}

/** 设置页展示用摘要（与 LLM 提示词摘要同形：默认 / 生效 / 是否自定义 / 上限）。 */
export function planPromptSummary (settings) {
  const stored = settings && typeof settings.planAutoEnterPrompt === 'string' ? settings.planAutoEnterPrompt : ''
  const trimmed = stored.trim()
  return {
    default: DEFAULT_PLAN_AUTO_ENTER_PROMPT,
    effective: effectivePlanPrompt(settings),
    customized: trimmed !== '' && trimmed !== DEFAULT_PLAN_AUTO_ENTER_PROMPT.trim(),
    maxChars: PLAN_PROMPT_MAX_CHARS,
  }
}
