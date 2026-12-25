/**
 * 给当前会话 Agent 的六个上下文手术工具：
 *   - context_compact_sessions：只读列出当前 DSH 进程中的活会话
 *   - context_compact_list：只读列出当前 / 指定活会话的可压缩候选分段
 *   - context_compact_read：只读读取候选分段正文（按字符分页，含推理块）
 *   - context_compact_apply：用 confirm / impact 确认后用摘要替换分段（read 可选预览）
 *   - context_compact_search：在已被压缩的原文中检索字面子串
 *   - context_compact_original：按原范围分页回读已压缩的原文
 *
 * 可选 sessionId 指向当前 DSH 进程里的另一个活会话；权限、忙碌保护、幂等缓存与
 * 读取覆盖提示统一由 surgery-service 处理。设置变更时由装配层重新注册（工具说明随模式与提示词更新）。
 */

import {
  SURGERY_TOOLS,
  MAX_SURGERY_SUMMARY_CHARS,
  MAX_SURGERY_IMPACT_CHARS,
  MAX_SURGERY_SEGMENTS,
  MAX_SURGERY_SEARCH_QUERY_CHARS,
  DEFAULT_SURGERY_SEARCH_LIMIT,
  MAX_SURGERY_SEARCH_LIMIT,
  MIN_SURGERY_READ_CHARS,
  MAX_SURGERY_READ_CHARS,
  DEFAULT_SURGERY_READ_CHARS,
  MAX_SESSION_ID_CHARS,
} from './constants.js'
import { DEFAULT_SURGERY_PROMPT, effectivePrompt } from './prompts.js'

const DOCS_LINE = '完整操作手册：plugins/dsh-comfort/docs/surgery-operations.md。'
const CROSS_LINE = '可选 sessionId：指定当前 DSH 进程里的另一个活会话；省略表示当前会话。只有用户明确指派对其他会话操作时才可传；不得未经用户要求扫描或修改其他会话。跨会话写入要求目标空闲。'

function modeLine (settings) {
  const proactive = settings && settings.surgeryTrigger === 'proactive'
  return proactive
    ? '当前为“允许 Agent 主动”模式：用户要求整理时可用；当你判断对话前期历史已较长、继续累积会影响工作时，也可主动压缩旧范围。'
    : '当前为“仅用户点名”模式：只有用户明确要求整理/压缩会话历史时才可调用；不要主动发起。'
}

function descriptions (settings) {
  const mode = modeLine(settings)
  const prompt = effectivePrompt(settings && settings.surgeryPrompt, DEFAULT_SURGERY_PROMPT)
  return {
    sessions: [
      '只读列出当前 DSH 进程里的活会话（返回 sessionId、标题、工作区、是否忙碌、未结束回合、surface 节点数与是否为当前会话）。',
      '仅用于用户明确指派跨会话手术时定位目标；不要未经用户要求枚举或读取其他会话。',
      '只有活会话可以操作；历史或已关闭会话不在列表中，也不能跨会话写入。',
      DOCS_LINE,
    ].join('\n'),
    list: [
      '列出当前会话或指定活会话已闭合历史中可压缩的连续分段（每段给出 start_seq、end_seq、回合、节点统计、估算 tokens 与预览；返回 busy 表示目标是否忙碌）。',
      '只读，不修改会话。',
      '受保护内容（人类用户消息、注入的规范/环境消息、Agent 最终回复、规范文档、用户回答与计划评审结果）不会进入分段，压缩后仍在表面原位保留。',
      mode,
      '如需压缩：先调用本工具拿到分段，基于你对当前会话上下文的理解为每段写摘要并填写 confirm 与 impact，再用 context_compact_apply 一次提交 segments 数组；未确认或缺 impact 的分段会被拒绝。需要核对某段细节时可用 context_compact_read 可选预览（不要求读完）。',
      '压缩后可用 context_compact_search 检索被压缩的原文，用 context_compact_original 按原范围回读原文。',
      CROSS_LINE,
      DOCS_LINE,
    ].join('\n'),
    read: [
      '读取当前会话或指定活会话中一个已校验可压缩分段的正文：按 start_seq / end_seq 返回带 seq 与角色标记的文本，包含文本、[推理] 推理块、工具调用与工具结果；支持 offset 与 max_chars 分页。',
      '只读，不修改会话；范围必须来自 context_compact_list 返回的候选分段。受保护节点、未结束 turn、工具配对不完整或不在表层的范围会被拒绝。',
      '返回 text、totalChars、offset、maxChars、truncated、nextOffset 与 fullyRead（读取覆盖进度，仅供核对）。本工具为可选预览：apply 不要求先完整读完，摘要应基于你对当前会话上下文的理解；需要细节时可分页读取（truncated=true 时用 nextOffset 继续）。',
      CROSS_LINE,
      DOCS_LINE,
    ].join('\n'),
    apply: [
      '用你亲自写的摘要替换当前会话或指定活会话的一个或多个已闭合历史分段（模型可见表层 replace）；context_compact_list 返回的分段可直接使用。',
      '每个 segment 必须带 confirm: true（确认你已理解该段内容及其删减影响）与 impact（简述为何可移除、对后续工作的影响与需要时如何找回原文）；未确认（unconfirmed）、缺 impact 或摘要未变小都会被拒绝。context_compact_read 仅作可选预览，不是 apply 的前置条件。',
      '摘要会自动带上原范围与“删减确认”写入表层；之后可用 context_compact_search 检索、context_compact_original 回读压缩前原文。',
      '未包含在分段中的受保护消息保持原位；旧事件仍保留在会话日志里。',
      mode,
      CROSS_LINE,
      prompt,
      DOCS_LINE,
    ].join('\n'),
    search: [
      '在目标会话已被压缩替换的原文中检索：按字面、不区分大小写的子串匹配（原文仍保留在会话日志里，本工具只读）。',
      '返回命中列表，每条含 seq、label（角色）、kind（块类型）、snippet（片段）与 record { summarySeq, startSeq, endSeq }。',
      '需要读原文时，把命中的 record.startSeq / record.endSeq 或命中 seq 传给 context_compact_original；需要更多命中可调大 limit。',
      CROSS_LINE,
      DOCS_LINE,
    ].join('\n'),
    original: [
      '回读已被压缩替换的原文（压缩前的内容）：从会话日志读取，包含文本、[推理] 推理块、工具调用与工具结果；支持 offset / max_chars 分页。',
      'start_seq 与 end_seq 来自压缩摘要里的“原范围”，或 context_compact_search 命中的 record 范围（两者须属于同一条压缩记录）。返回 text、totalChars、truncated、nextOffset 及所在压缩记录信息。',
      '只读，不修改会话。与 context_compact_read 不同：read 只读当前表层上仍可压缩的分段，本工具读已被遮蔽的原文。',
      CROSS_LINE,
      DOCS_LINE,
    ].join('\n'),
  }
}

const outputContract = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

const SESSION_ID_SCHEMA = {
  type: 'string',
  minLength: 1,
  maxLength: MAX_SESSION_ID_CHARS,
  description: '目标活会话 id（省略=当前会话）。仅当前 DSH 进程中的活会话可操作；由用户明确指派时才传。',
}

export function createSurgeryTools ({ getSettings, log, surgery } = {}) {
  const settings = () => (typeof getSettings === 'function' ? getSettings() : {})
  const desc = descriptions(settings())

  const warn = (message, error) => {
    if (log && typeof log.warn === 'function') {
      log.warn(`${message}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const call = async (method, payload) => {
    if (!surgery || typeof surgery[method] !== 'function') {
      return { ok: false, reason: 'surgery-unavailable', error: '上下文手术服务未就绪' }
    }
    try {
      return await surgery[method](payload)
    } catch (error) {
      warn(`context_compact ${method} failed`, error)
      return { ok: false, reason: 'internal-error', error: '执行上下文手术时发生内部错误' }
    }
  }

  const callerOf = (exec) => (exec && exec.agent && exec.agent.session ? exec.agent.session : null)

  /** 工具调用没有当前会话也没有显式 sessionId 时，保留旧版 no-session 语义。 */
  const selfContext = (args, exec) => {
    const callerSession = callerOf(exec)
    const sessionId = args ? args.sessionId : undefined
    if (!callerSession && (sessionId === undefined || sessionId === null)) {
      return { error: { ok: false, reason: 'no-session', error: '当前没有活的会话 Agent。' } }
    }
    return { callerSession, sessionId }
  }

  const sessionsTool = {
    name: SURGERY_TOOLS.sessions,
    description: desc.sessions,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: outputContract,
    execute: async (_args, exec) => call('sessions', { callerSession: callerOf(exec) }),
  }

  const listTool = {
    name: SURGERY_TOOLS.list,
    description: desc.list,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sessionId: SESSION_ID_SCHEMA,
      },
    },
    output: outputContract,
    execute: async (args, exec) => {
      const context = selfContext(args, exec)
      if (context.error) return context.error
      return call('list', { sessionId: context.sessionId, callerSession: context.callerSession })
    },
  }

  const readTool = {
    name: SURGERY_TOOLS.read,
    description: desc.read,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['start_seq', 'end_seq'],
      properties: {
        sessionId: SESSION_ID_SCHEMA,
        start_seq: {
          type: 'integer',
          minimum: 0,
          description: '分段首个 surface 节点 seq（来自 context_compact_list）。',
        },
        end_seq: {
          type: 'integer',
          minimum: 0,
          description: '分段最后一个 surface 节点 seq（含，来自 context_compact_list）。',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: '从完整可读文本的第几个字符开始读取；默认 0。',
        },
        max_chars: {
          type: 'integer',
          minimum: MIN_SURGERY_READ_CHARS,
          maximum: MAX_SURGERY_READ_CHARS,
          description: `本次最多返回的字符数（${MIN_SURGERY_READ_CHARS}–${MAX_SURGERY_READ_CHARS}，默认 ${DEFAULT_SURGERY_READ_CHARS}）。`,
        },
      },
    },
    output: outputContract,
    execute: async (args, exec) => {
      const context = selfContext(args, exec)
      if (context.error) return context.error
      return call('read', {
        sessionId: context.sessionId,
        callerSession: context.callerSession,
        startSeq: args ? args.start_seq : undefined,
        endSeq: args ? args.end_seq : undefined,
        offset: args ? args.offset : undefined,
        maxChars: args ? args.max_chars : undefined,
      })
    },
  }

  const applyTool = {
    name: SURGERY_TOOLS.apply,
    description: desc.apply,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['segments'],
      properties: {
        sessionId: SESSION_ID_SCHEMA,
        segments: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_SURGERY_SEGMENTS,
          description: '要替换的分段列表；每项范围来自 context_compact_list，摘要由你亲自写，每项须带 confirm: true 与 impact（context_compact_read 仅作可选预览，不是前置条件）。',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['start_seq', 'end_seq', 'summary', 'confirm', 'impact'],
            properties: {
              start_seq: {
                type: 'integer',
                minimum: 0,
                description: '分段首个 surface 节点 seq（来自 context_compact_list）。',
              },
              end_seq: {
                type: 'integer',
                minimum: 0,
                description: '分段最后一个 surface 节点 seq（含，来自 context_compact_list）。',
              },
              summary: {
                type: 'string',
                minLength: 1,
                maxLength: MAX_SURGERY_SUMMARY_CHARS,
                description: '分段摘要；按工具说明中的提示词要求由你亲自写（格式与要点可在设置页编辑）；保留后续工作仍需的关键信息与可检索线索。',
              },
              confirm: {
                type: 'boolean',
                description: '必须为 true：确认你已理解该段内容（基于当前会话上下文或可选预览），并确认移除该段不会对后续工作产生重大影响。',
              },
              impact: {
                type: 'string',
                minLength: 1,
                maxLength: MAX_SURGERY_IMPACT_CHARS,
                description: '删减影响确认：简述该段为何可移除、对后续工作的影响，以及需要时如何找回原文（会写入摘要的“删减确认”行）。',
              },
            },
          },
        },
      },
    },
    output: outputContract,
    execute: async (args, exec) => {
      const context = selfContext(args, exec)
      if (context.error) return context.error
      return call('apply', {
        sessionId: context.sessionId,
        callerSession: context.callerSession,
        segments: args && args.segments,
        callId: exec && typeof exec.callId === 'string' ? exec.callId : undefined,
      })
    },
  }

  const searchTool = {
    name: SURGERY_TOOLS.search,
    description: desc.search,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        sessionId: SESSION_ID_SCHEMA,
        query: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_SURGERY_SEARCH_QUERY_CHARS,
          description: '要检索的字面关键词或句子片段（不区分大小写，按子串匹配）。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_SURGERY_SEARCH_LIMIT,
          description: `最多返回多少条命中（默认 ${DEFAULT_SURGERY_SEARCH_LIMIT}，上限 ${MAX_SURGERY_SEARCH_LIMIT}）。`,
        },
      },
    },
    output: outputContract,
    execute: async (args, exec) => {
      const context = selfContext(args, exec)
      if (context.error) return context.error
      return call('search', {
        sessionId: context.sessionId,
        callerSession: context.callerSession,
        query: args ? args.query : undefined,
        limit: args ? args.limit : undefined,
      })
    },
  }

  const originalTool = {
    name: SURGERY_TOOLS.original,
    description: desc.original,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['start_seq', 'end_seq'],
      properties: {
        sessionId: SESSION_ID_SCHEMA,
        start_seq: {
          type: 'integer',
          minimum: 0,
          description: '已压缩原范围（或其中一段）的首个节点 seq；来自摘要“原范围”或检索命中的 record.startSeq。',
        },
        end_seq: {
          type: 'integer',
          minimum: 0,
          description: '已压缩原范围（或其中一段）的最后一个节点 seq（含）；来自摘要“原范围”或检索命中的 record.endSeq。',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: '从完整可读文本的第几个字符开始读取；默认 0。',
        },
        max_chars: {
          type: 'integer',
          minimum: MIN_SURGERY_READ_CHARS,
          maximum: MAX_SURGERY_READ_CHARS,
          description: `本次最多返回的字符数（${MIN_SURGERY_READ_CHARS}–${MAX_SURGERY_READ_CHARS}，默认 ${DEFAULT_SURGERY_READ_CHARS}）。`,
        },
      },
    },
    output: outputContract,
    execute: async (args, exec) => {
      const context = selfContext(args, exec)
      if (context.error) return context.error
      return call('original', {
        sessionId: context.sessionId,
        callerSession: context.callerSession,
        startSeq: args ? args.start_seq : undefined,
        endSeq: args ? args.end_seq : undefined,
        offset: args ? args.offset : undefined,
        maxChars: args ? args.max_chars : undefined,
      })
    },
  }

  return { tools: [sessionsTool, listTool, readTool, applyTool, searchTool, originalTool] }
}
