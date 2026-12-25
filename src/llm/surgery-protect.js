/**
 * 上下文自压缩的保护规则：判断哪些 surface 节点不能进入压缩范围。
 *
 * 受保护内容保持在 surface 原位：
 *   - 人类用户消息、ask_user_question 的用户回答（含 user-question-reply 延迟回答）
 *   - exit_plan_mode 的计划评审结果
 *   - 注入型规范/环境消息（agent-instructions、skill-catalog、runtime-context 等）
 *   - 无工具调用的 Agent 最终 Markdown 回复
 *   - 通过 read 读取的规范/规则类文档与 skill 载入内容
 *
 * time-context 与旧的压缩摘要（source.kind = SURGERY_SOURCE_KIND）可继续压缩。
 */

import { SURGERY_SOURCE_KIND } from './constants.js'
import { isRecord } from './surface.js'

const PROTECTED_DOC_PATTERNS = [
  /(^|\/)agents?\.md$/i,
  /(^|\/)设定库\//,
  /(^|\/)知识库\/工作流库\//,
  /(^|\/)知识库\/问题库\//,
  /(^|\/)\.dsh\/skills\//,
  /(^|\/)(知识库操作规范|插件契约|插件开发错误清单|必读清单|插件维护流程|踩坑警示)\.md$/i,
]

export const PROTECTION_LABELS = {
  system: '系统消息',
  developer: '开发者消息',
  user: '用户消息',
  'injected-context': '注入的规范/环境消息',
  'final-reply': 'Agent 最终回复',
  'spec-doc': '规范文档',
  'skill-doc': 'Skill 规范',
  'user-answer': '用户回答',
  'plan-review': '计划评审',
}

export function normalizeDocPath (value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/') : ''
}

export function isProtectedDocPath (value) {
  const normalized = normalizeDocPath(value)
  if (!normalized) return false
  return PROTECTED_DOC_PATTERNS.some((pattern) => pattern.test(normalized))
}

function parseArguments (value) {
  if (isRecord(value)) return value
  if (typeof value !== 'string' || value.trim() === '') return {}
  try {
    const parsed = JSON.parse(value)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function pathFromArguments (args) {
  if (!isRecord(args)) return ''
  const value = args.file_path ?? args.path ?? args.filePath ?? ''
  return typeof value === 'string' ? value : ''
}

/** 从日志事件建立 callId → 工具名/路径 索引（供工具结果保护判定）。 */
export function buildToolCallIndex (events) {
  const index = new Map()
  for (const event of events) {
    if (!isRecord(event)) continue
    if (event.type === 'tool/call') {
      const data = isRecord(event.data) ? event.data : {}
      const callId = data.callId ?? data.id ?? data.toolCallId
      if (typeof callId !== 'string' || callId === '') continue
      const args = parseArguments(data.arguments ?? data.args ?? data.input)
      index.set(callId, {
        name: typeof data.name === 'string' ? data.name : '',
        path: pathFromArguments(args),
      })
      continue
    }
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (!isRecord(block) || block.type !== 'tool-call') continue
        const callId = block.id ?? block.callId ?? block.toolCallId
        if (typeof callId !== 'string' || callId === '') continue
        const args = parseArguments(block.arguments ?? block.args ?? block.input)
        index.set(callId, {
          name: typeof block.name === 'string' ? block.name : '',
          path: pathFromArguments(args),
        })
      }
    }
  }
  return index
}

/**
 * 返回该事件受保护的原因代码；可压缩事件返回 null。
 * @param {object} event 会话事件
 * @param {Map<string, {name: string, path: string}>} [toolCalls]
 */
export function protectionReasonOf (event, toolCalls = new Map()) {
  if (!isRecord(event)) return null
  if (event.type === 'system/message') return 'system'
  if (event.type === 'developer/message') return 'developer'
  if (event.type === 'user/message') {
    const source = isRecord(event.data?.source) ? event.data.source : {}
    const kind = source.kind
    if (kind === 'time-context') return null
    if (kind === SURGERY_SOURCE_KIND) return null
    if (kind === 'user') return 'user'
    // 延迟提问的回答以 user 消息到达（source.kind = user-question-reply）。
    if (kind === 'user-question-reply') return 'user-answer'
    return 'injected-context'
  }
  if (event.type === 'assistant/message') {
    const content = event.data?.message?.content
    let hasText = false
    let hasToolCall = false
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!isRecord(block)) continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') hasText = true
        if (block.type === 'tool-call') hasToolCall = true
      }
    }
    if (hasText && !hasToolCall) return 'final-reply'
    return null
  }
  if (event.type === 'tool/result') {
    const data = isRecord(event.data) ? event.data : {}
    const message = isRecord(data.message) ? data.message : {}
    const source = isRecord(message.source) ? message.source : {}
    const callId = message.toolCallId ?? source.callId ?? data.callId
    const call = typeof callId === 'string' ? toolCalls.get(callId) : undefined
    const name = call && typeof call.name === 'string' ? call.name : ''
    if (name === 'ask_user_question') return 'user-answer'
    if (name === 'exit_plan_mode') return 'plan-review'
    if (name === 'skill') return 'skill-doc'
    const docPath = (isRecord(data.meta) && typeof data.meta.path === 'string' ? data.meta.path : '')
      || (call && typeof call.path === 'string' ? call.path : '')
    if ((name === 'read' || name === '') && isProtectedDocPath(docPath)) return 'spec-doc'
    return null
  }
  return null
}
