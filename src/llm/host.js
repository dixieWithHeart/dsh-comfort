/**
 * LLM 体验优化宿主侧装配（原 `dsh-comfort-by-llm` 的 index.js 逻辑，并入后）：
 *   · 推荐继续提示词 / 优化输入提示词：Host 辅助调用服务
 *   · 上下文自压缩：按设置动态注册 / 注销六个 Agent 工具 + 主动模式提示
 *
 * 设置统一由 `dsh-comfort` 的 settings 模块读写；本模块只拿 getSettings 读当前生效值。
 * 所有注册都放进 ctx.effect；推荐 / 优化由总开关与 `llmEnabled` 控制，
 * 上下文自压缩独立，由总开关与 `surgeryEnabled` 控制。
 */

import { createLlmAssist } from './llm-assist.js'
import { DEFAULT_SURGERY_PROMPT, effectivePrompt } from './prompts.js'
import { createSurgeryService } from './surgery-service.js'
import { createSurgeryTools } from './surgery-tools.js'

const SURGERY_CONTEXT_NAME = 'dsh-comfort:surgery'
const SURGERY_CONTEXT_ORDER = 130
const SURGERY_CONTEXT_LEAD = [
  '上下文自压缩工具已可用（主动模式）。',
  '当你判断当前会话的前期历史已经很长、或用户要求整理上下文时，可先调用 context_compact_list 查看可压缩的已闭合分段与估算 tokens；基于你对当前会话的理解为每段写摘要并填写 confirm 与 impact，再通过 context_compact_apply 提交 segments（需要核对细节时可用 context_compact_read 可选预览，不要求读完）。',
  '压缩后可用 context_compact_search 检索被压缩的原文，用 context_compact_original 按原范围回读原文。',
].join('\n')

export function createLlmHost (ctx, { getSettings, log }) {
  const optionalService = (name) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : undefined
    } catch {
      return undefined
    }
  }
  const surgeryFeatureOn = () => {
    const settings = getSettings()
    return Boolean(settings) && settings.enabled !== false && settings.surgeryEnabled !== false
  }

  // ── LLM 辅助：推荐继续提示词 / 优化输入提示词 ──────────────────────────
  const llmAssist = createLlmAssist({
    getLlm: () => optionalService('llm'),
    getSettings,
    getSessionQuery: () => optionalService('sessionQuery'),
    getSessions: () => optionalService('sessions'),
    getAgents: () => optionalService('agents'),
    getDefaultModel: () => optionalService('agentDefaultModel'),
    log,
  })
  ctx.effect(() => () => llmAssist.close(), 'dsh-comfort-llm-assist')

  // ── 跨会话上下文手术服务：工具与 HTTP 路由共用 ────────────────────────
  const surgeryService = createSurgeryService({
    getSettings,
    getSessions: () => optionalService('sessions'),
    getAgents: () => optionalService('agents'),
    getSessionQuery: () => optionalService('sessionQuery'),
    log,
  })
  ctx.effect(() => () => surgeryService.close(), 'dsh-comfort-llm-surgery-service')

  // ── 上下文自压缩工具：按设置动态注册 / 注销 ────────────────────────────
  let disposeSurgeryTools = []
  const disposeSurgery = () => {
    for (const dispose of disposeSurgeryTools) {
      try { if (typeof dispose === 'function') dispose() } catch { /* 已卸载 */ }
    }
    disposeSurgeryTools = []
  }
  const syncSurgeryTools = () => {
    disposeSurgery()
    if (!surgeryFeatureOn()) return
    const tools = optionalService('tools')
    if (!tools || typeof tools.register !== 'function') {
      log.warn('tools 服务不可用：上下文自压缩工具未注册')
      return
    }
    let definitions
    try {
      definitions = createSurgeryTools({
        getSettings,
        log,
        surgery: surgeryService,
      }).tools
    } catch (error) {
      log.warn(`surgery tools build failed: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const definition of definitions) {
      try {
        const dispose = tools.register(definition)
        disposeSurgeryTools.push(typeof dispose === 'function' ? dispose : () => {})
      } catch (error) {
        log.warn(`tool registration failed: ${definition.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  ctx.effect(() => {
    syncSurgeryTools()
    return disposeSurgery
  }, 'dsh-comfort-llm-surgery-tools')

  // ── 主动模式提示：只走 systemPrompt.context（complete persona 下 section 会被裁掉）──
  const prompt = optionalService('systemPrompt') ?? ctx.systemPrompt
  if (prompt && typeof prompt.context === 'function') {
    ctx.effect(() => prompt.context({
      name: SURGERY_CONTEXT_NAME,
      order: SURGERY_CONTEXT_ORDER,
      interpolate: false,
      text: () => {
        const settings = getSettings()
        if (!surgeryFeatureOn()) return ''
        if (settings.surgeryTrigger !== 'proactive') return ''
        return `${SURGERY_CONTEXT_LEAD}\n${effectivePrompt(settings.surgeryPrompt, DEFAULT_SURGERY_PROMPT)}`
      },
    }), 'dsh-comfort-llm-surgery-context')
  } else {
    log.warn('systemPrompt.context 不可用：主动压缩提示未注册')
  }

  return { llmAssist, surgeryService, syncSurgeryTools }
}
