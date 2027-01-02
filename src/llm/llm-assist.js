/**
 * LLM 辅助：推荐继续提示词 + 优化输入提示词。
 *
 * 两个辅助调用都不写会话日志、不进入对话历史，也不新增事件类型：
 *   · suggest：复用当前会话活 Agent 的完整对话前缀（派生消息 + 工具 + toolHistory + 会话 id），
 *     追加一条 request-only 用户指令生成 3 条“接下来可能想发”的提示词；不设 system，
 *     与官方 compaction-basic 同款前缀复用方式，能命中上游 KV 缓存。模型固定跟随当前会话
 *     最近一次回答的路由；
 *   · optimize：仅基于草稿文本改写，不携带会话上下文。
 *
 * 模型配置（0.10.0 起）：推荐固定跟随当前会话；优化默认跟随当前会话所选，读会话事件里的
 * `model/selection` / `request/header`（与 @deepseek-ai/dsh-agent 的 modelSelection 投影同源），
 * 拿不到时依次退回运行中的 agent.model.current() 与部署默认模型
 * `agentDefaultModel.currentSelection()`；也可由优化功能的设置键指定已配置模型。
 * 调用走宿主 `@deepseek-ai/dsh-llm` 服务（prepareCall → stream → text-delta / finish）。
 */

import { randomUUID } from 'node:crypto'

import {
  SUGGEST_COUNT,
  SUGGEST_MAX_CHARS_DEFAULT,
  SUGGEST_MAX_CHARS_MIN,
  SUGGEST_MAX_CHARS_MAX,
  suggestCountForMode,
  suggestMaxCharsForMode,
  MODEL_SETTING_KEYS,
} from './constants.js'
import { isHumanUserMessage } from './surface.js'
import { DEFAULT_OPTIMIZE_PROMPT, defaultSuggestPrompt, effectivePrompt } from './prompts.js'

export { SUGGEST_COUNT, SUGGEST_MAX_CHARS_DEFAULT, SUGGEST_MAX_CHARS_MIN, SUGGEST_MAX_CHARS_MAX }
export const MAX_OPTIMIZE_CHARS = 12000
export const MAX_OUTPUT_CHARS = 16000
export const DEFAULT_TIMEOUT_MS = 60000

/** 带稳定 code 与 HTTP 状态的错误：路由层据此回 4xx/5xx。 */
export class AssistError extends Error {
  constructor (code, message, status = 500) {
    super(message)
    this.name = 'AssistError'
    this.code = code
    this.status = status
  }
}

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 去掉整段输出外层的 Markdown 代码围栏（只剥一层，正文里的围栏保留）。 */
export function stripOuterFence (input) {
  const text = String(input ?? '').trim()
  if (text.length > 6 && text.startsWith('```') && text.endsWith('```')) {
    const lineEnd = text.indexOf('\n')
    if (lineEnd !== -1) {
      const body = text.slice(lineEnd + 1, -3).trim()
      if (body !== '') return body
    } else {
      const body = text.slice(3, -3).trim()
      if (body !== '') return body
    }
  }
  return text
}

/**
 * 从会话事件提取推荐所需的元数据：最后回合号、最后一个 `turn/end` 的 seq（stamp，
 * 用于建议缓存失效；没有 turn/end 时取最后事件 seq）、真人 user 消息条数
 * （0 表示对话还没开始，不生成推荐）。
 *
 * @param {readonly object[]} events
 * @returns {{ turn: number, stamp: number, messageCount: number }}
 */
export function summarizeSessionEvents (events) {
  const list = Array.isArray(events) ? events : []
  let turn = 0
  let lastTurnEndSeq = 0
  let lastSeq = 0
  let messageCount = 0

  for (const event of list) {
    if (!isRecord(event)) continue
    if (Number.isInteger(event.seq) && event.seq > lastSeq) lastSeq = event.seq
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      if (Number.isInteger(event.data?.turn) && event.data.turn > turn) turn = event.data.turn
      if (event.type === 'turn/end' && Number.isInteger(event.seq)) lastTurnEndSeq = event.seq
    }
    if (event.type === 'user/message' && isHumanUserMessage(event)) messageCount += 1
  }

  return {
    turn,
    stamp: lastTurnEndSeq > 0 ? lastTurnEndSeq : lastSeq,
    messageCount,
  }
}

/**
 * 会话 request/header 的调用配置（provider / model / reasoningEffort / temperature / maxTokens / stop）。
 * 缺 provider 或 model 时返回 null。
 */
export function pickCallConfig (value) {
  if (!isRecord(value)) return null
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (provider === '' || model === '') return null
  const out = { provider, model }
  if (typeof value.reasoningEffort === 'string' && value.reasoningEffort !== '') out.reasoningEffort = value.reasoningEffort
  if (typeof value.temperature === 'number' && Number.isFinite(value.temperature)) out.temperature = value.temperature
  if (Number.isInteger(value.maxTokens) && value.maxTokens > 0) out.maxTokens = value.maxTokens
  if (Array.isArray(value.stop) && value.stop.every((item) => typeof item === 'string')) out.stop = [...value.stop]
  return out
}

/**
 * 最近一条助手消息的来源路由（provider / model）：最近一次真正回答过本会话的模型。
 * 用它而不是只看最新 header，是因为最新 header 可能属于一次未成功的请求。
 */
export function lastAnsweredRoute (messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]
    if (!isRecord(message) || message.role !== 'assistant') continue
    const source = isRecord(message.source) ? message.source : null
    if (source === null) continue
    const provider = typeof source.provider === 'string' ? source.provider.trim() : ''
    const model = typeof source.model === 'string' ? source.model.trim() : ''
    if (provider !== '' && model !== '') return { provider, model }
  }
  return null
}

/** request-only 的推荐指令消息：没有 id/source，不写入会话日志。 */
export function buildSuggestionInstructionMessage (text) {
  return { role: 'user', content: [{ type: 'text', text }] }
}

/**
 * 优化提示词请求：仅基于草稿文本，不携带会话上下文。
 * customPrompt 为空时使用内置默认提示词。
 */
export function buildOptimizeRequest (text, customPrompt) {
  const system = effectivePrompt(customPrompt, DEFAULT_OPTIMIZE_PROMPT)
  return {
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  }
}

/**
 * 清理单条建议：只做空白归一与去空，**不截断**。
 * 字数上限只是提示词里的建议（用户拍板 2027-01-02），解析层不做硬性限制。
 */
function cleanSuggestionItem (value) {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/\s+/g, ' ').trim()
  return cleaned === '' ? null : cleaned
}

/**
 * 解析模型返回的建议。容忍 JSON 数组、`{"suggestions":[]}`、代码围栏与逐行编号列表。
 * 不做字数截断（长度只在提示词里作建议）。
 * @returns {string[]}
 */
export function parseSuggestions (raw, count = SUGGEST_COUNT) {
  const text = stripOuterFence(raw)
  if (text === '') return []
  let items = null
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) items = parsed
    else if (isRecord(parsed) && Array.isArray(parsed.suggestions)) items = parsed.suggestions
  } catch { /* 退到逐行解析 */ }
  if (items === null) {
    // 模型偶尔在 JSON 数组前加一句说明：取第一对方括号重试一次
    const start = text.indexOf('[')
    const end = text.lastIndexOf(']')
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end + 1))
        if (Array.isArray(parsed)) items = parsed
      } catch { /* 仍退到逐行解析 */ }
    }
  }
  if (items === null) {
    items = text.split(/\r?\n/).map((line) => (
      line
        .replace(/^\s*(?:[-*•]\s+|\d+[.、)）:：]\s*)/, '')
        .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
        .trim()
    ))
  }
  const out = []
  for (const item of items) {
    const cleaned = cleanSuggestionItem(item)
    if (cleaned === null || out.includes(cleaned)) continue
    out.push(cleaned)
    if (out.length >= count) break
  }
  return out
}

/** 清理优化结果：去首尾空白、剥外层围栏；内容本身不改写。 */
export function cleanOptimizeText (raw) {
  return stripOuterFence(String(raw ?? '').replace(/\r\n?/g, '\n'))
}

/**
 * 收集一次模型流的文本。
 * 兼容 delta-only 与只给 block-end 的适配器；reasoning / tool-call 分片不计入。
 * @returns {Promise<{ text: string, finish: object | null }>}
 */
export async function collectStream (stream, maxChars = MAX_OUTPUT_CHARS) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new AssistError('llm-failed', '模型流不可用', 502)
  }
  const deltas = new Map()
  const blocks = new Map()
  let finish = null
  let total = 0
  for await (const chunk of stream) {
    if (!isRecord(chunk)) continue
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      const index = Number.isInteger(chunk.index) ? chunk.index : 0
      total += chunk.text.length
      if (total > maxChars) throw new AssistError('output-too-long', '模型输出超过长度上限', 502)
      deltas.set(index, (deltas.get(index) ?? '') + chunk.text)
    } else if (chunk.type === 'block-end' && isRecord(chunk.block)
      && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
      const index = Number.isInteger(chunk.index) ? chunk.index : 0
      if (!deltas.has(index) && !blocks.has(index)) blocks.set(index, chunk.block.text)
    } else if (chunk.type === 'finish') {
      finish = isRecord(chunk.reason) ? chunk.reason : null
    }
  }
  const indexes = [...new Set([...deltas.keys(), ...blocks.keys()])].sort((a, b) => a - b)
  let text = ''
  for (const index of indexes) text += deltas.has(index) ? deltas.get(index) : blocks.get(index)
  return { text, finish }
}

function pickSelection (value) {
  if (!isRecord(value)) return null
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (provider === '' || model === '') return null
  const out = { provider, model }
  if (typeof value.reasoningEffort === 'string' && value.reasoningEffort !== '') out.reasoningEffort = value.reasoningEffort
  return out
}

/** 从会话事件还原最近一次模型选择（与 AgentModel.current 的取值顺序一致）。 */
export function resolveModelFromEvents (events) {
  let selection = null
  for (const event of Array.isArray(events) ? events : []) {
    if (!isRecord(event)) continue
    if (event.type === 'model/selection') {
      const picked = pickSelection(event.data)
      if (picked !== null) selection = picked
    } else if (event.type === 'request/header') {
      const header = isRecord(event.data?.header) ? event.data.header : null
      if (header === null) continue
      const config = isRecord(header.config) ? header.config : null
      if (config === null) continue
      const adapterDefaulted = isRecord(header.adapterDefaults) && header.adapterDefaults.reasoningEffort === true
      const picked = pickSelection({ provider: config.provider, model: config.model, reasoningEffort: adapterDefaulted ? undefined : config.reasoningEffort })
      if (picked !== null) selection = picked
    }
  }
  return selection
}

/**
 * @param {object} deps
 * @param {() => object | undefined} deps.getLlm - 宿主 llm 服务
 * @param {() => object} deps.getSettings - 当前生效设置
 * @param {() => object | undefined} deps.getSessionQuery - sessionQuery 服务
 * @param {() => object | undefined} deps.getSessions - sessions 服务
 * @param {() => object | undefined} deps.getAgents - agents 服务
 * @param {() => object | undefined} deps.getDefaultModel - agentDefaultModel 服务
 * @param {object} deps.log - 插件 logger
 * @param {number} [deps.timeoutMs] - 单次模型调用超时（测试可调小）
 */
export function createLlmAssist (deps = {}) {
  const log = deps.log
  const timeoutMs = Number.isInteger(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : DEFAULT_TIMEOUT_MS
  const suggestionCache = new Map()
  const inflight = new Map()
  const controllers = new Set()
  const MAX_CACHED_SESSIONS = 200

  const warn = (message, error) => {
    try {
      if (log && typeof log.warn === 'function') {
        log.warn(`${message}: ${error && error.message ? error.message : error}`)
      }
    } catch { /* 日志失败不影响主流程 */ }
  }

  const safe = (fn) => {
    try { return typeof fn === 'function' ? fn() : undefined } catch { return undefined }
  }

  const settings = () => {
    const value = safe(deps.getSettings)
    return isRecord(value) ? value : {}
  }

  function requireFeature (key, label) {
    const current = settings()
    if (current.enabled === false || current.llmEnabled === false) throw new AssistError('disabled', '总开关已关闭', 409)
    if (current[key] === false) throw new AssistError('disabled', `${label}已关闭`, 409)
  }

  async function readEvents (sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return []
    const query = safe(deps.getSessionQuery)
    if (query && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(sessionId)
        const events = Array.isArray(snapshot) ? snapshot : snapshot?.events
        if (Array.isArray(events)) return events
      } catch (error) {
        warn('llm-assist readSession failed', error)
      }
    }
    const sessions = safe(deps.getSessions)
    if (sessions && typeof sessions.get === 'function') {
      try {
        const session = sessions.get(sessionId)
        if (session && typeof session.snapshotEvents === 'function') {
          const events = session.snapshotEvents()
          if (Array.isArray(events)) return events
        }
        if (session && Array.isArray(session.events)) return session.events
      } catch (error) {
        warn('llm-assist snapshotEvents failed', error)
      }
    }
    return []
  }

  /**
   * 设置里为优化功能指定的已配置模型（optimizeModelSource=configured）。
   * 未启用指定模式返回 null；启用但字段不完整直接报错（用户拍板：配置失效时直接报错，不静默回退）。
   */
  function configuredSelectionOrThrow (feature) {
    const keys = MODEL_SETTING_KEYS[feature]
    if (!keys) throw new Error(`unknown model feature: ${feature}`)
    const current = settings()
    if (current[keys.source] !== 'configured') return null
    const provider = typeof current[keys.provider] === 'string' ? current[keys.provider].trim() : ''
    const model = typeof current[keys.model] === 'string' ? current[keys.model].trim() : ''
    if (provider === '' || model === '') {
      throw new AssistError('configured-model-unavailable', '已选 LLM 模型未配置完整：请在设置页选择模型', 503)
    }
    const selection = { provider, model }
    const effort = typeof current[keys.effort] === 'string' ? current[keys.effort].trim() : ''
    if (effort !== '') selection.reasoningEffort = effort
    return selection
  }

  /**
   * 校验指定模型仍在当前 DSH 模型目录里（提供方、模型、推理强度）。
   * 宿主缺少对应目录方法时跳过该步，由 prepareCall 兜底校验。
   */
  async function validateConfiguredSelection (llm, selection) {
    if (typeof llm.listProviders === 'function') {
      let providers = null
      try {
        providers = await llm.listProviders()
      } catch (error) {
        warn('llm-assist listProviders failed', error)
      }
      if (Array.isArray(providers)) {
        const known = providers.some((item) => item && typeof item === 'object' && item.id === selection.provider)
        if (!known) {
          throw new AssistError('configured-model-unavailable',
            `所选模型提供方 "${selection.provider}" 不在 DSH 模型列表中，请到设置页重新选择`, 503)
        }
      }
    }
    if (typeof llm.isModelInCatalog === 'function') {
      let listed
      try {
        listed = await llm.isModelInCatalog(selection.provider, selection.model)
      } catch (error) {
        throw new AssistError('configured-model-unavailable',
          `所选模型 "${selection.model}" 无法从 DSH 模型目录确认：${error && error.message ? error.message : error}`, 503)
      }
      if (listed === false) {
        throw new AssistError('configured-model-unavailable',
          `所选模型 "${selection.model}" 不在提供方 "${selection.provider}" 的 DSH 模型列表中，请到设置页重新选择`, 503)
      }
    }
    if (selection.reasoningEffort !== undefined && typeof llm.resolveModelInfo === 'function') {
      let effortIds = null
      try {
        const info = await llm.resolveModelInfo(selection.provider, selection.model)
        const reasoning = info && typeof info === 'object' ? info.reasoning : undefined
        if (reasoning && Array.isArray(reasoning.efforts)) {
          effortIds = reasoning.efforts
            .filter((item) => item && typeof item.id === 'string')
            .map((item) => item.id)
        }
      } catch (error) {
        warn('llm-assist resolveModelInfo failed', error)
      }
      if (effortIds !== null && !effortIds.includes(selection.reasoningEffort)) {
        throw new AssistError('configured-model-unavailable',
          `所选推理强度 "${selection.reasoningEffort}" 不受该模型支持，请到设置页重新选择`, 503)
      }
    }
  }

  /** 不带插件侧模型覆盖：会话事件里的最近选择 → 运行中 agent.model.current() → 部署默认模型。 */
  function resolveSessionOnlySelection (events, sessionId) {
    let selection = resolveModelFromEvents(events)
    if (selection === null && typeof sessionId === 'string' && sessionId !== '') {
      const agents = safe(deps.getAgents)
      if (agents && typeof agents.get === 'function') {
        try {
          const agent = agents.get(sessionId)
          const picked = pickSelection(agent?.model?.current?.())
          if (picked !== null) selection = picked
        } catch { /* 空闲会话没有运行中的 agent */ }
      }
    }
    if (selection === null) {
      const defaultModel = safe(deps.getDefaultModel)
      if (defaultModel && typeof defaultModel.currentSelection === 'function') {
        try { selection = pickSelection(defaultModel.currentSelection()) } catch { /* 默认模型不可用 */ }
      }
    }
    return selection
  }

  async function resolveSelection (events, sessionId, llm, feature) {
    const fixed = configuredSelectionOrThrow(feature)
    if (fixed !== null) {
      await validateConfiguredSelection(llm, fixed)
      return fixed
    }
    return resolveSessionOnlySelection(events, sessionId)
  }

  function requireLlm () {
    const llm = safe(deps.getLlm)
    if (!isRecord(llm) || (typeof llm.stream !== 'function' && typeof llm.prepareCall !== 'function')) {
      throw new AssistError('llm-unavailable', 'LLM 服务不可用', 503)
    }
    return llm
  }

  /** 用指定路由发起一次流式调用并收集文本；extraOptions 直接并入 GenerateOptions。 */
  async function streamWithSelection ({ llm, selection, extraOptions }) {
    const controller = new AbortController()
    controllers.add(controller)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { controller.abort() } catch { /* 已中止 */ }
    }, timeoutMs)
    try {
      let stream
      if (typeof llm.prepareCall === 'function') {
        const prepared = await llm.prepareCall(selection, controller.signal)
        const preparedConfig = isRecord(prepared?.config) ? prepared.config : selection
        const options = { ...preparedConfig, ...extraOptions, signal: controller.signal }
        if (typeof prepared?.stream === 'function') stream = prepared.stream(options)
        else if (typeof llm.stream === 'function') stream = llm.stream(options)
        else throw new AssistError('llm-failed', '模型服务没有可用的流式入口', 502)
      } else {
        stream = llm.stream({ ...selection, ...extraOptions, signal: controller.signal })
      }
      const { text, finish } = await collectStream(stream)
      if (timedOut) throw new AssistError('timeout', '模型响应超时', 504)
      if (finish !== null && (finish.kind === 'error' || finish.kind === 'aborted')) {
        const failure = isRecord(finish.failure) ? finish.failure : null
        const detail = failure !== null && typeof failure.message === 'string' && failure.message !== ''
          ? failure.message
          : (failure !== null && typeof failure.code === 'string' ? failure.code : '模型请求失败')
        throw new AssistError('llm-failed', `${selection.provider}/${selection.model}: ${detail}`, 502)
      }
      return text
    } catch (error) {
      if (error instanceof AssistError) {
        warn('llm-assist call failed', error)
        throw error
      }
      if (timedOut) throw new AssistError('timeout', '模型响应超时', 504)
      if (controller.signal.aborted) throw new AssistError('llm-failed', '模型请求已取消', 502)
      warn('llm-assist call failed', error)
      const detail = error && error.message ? error.message : String(error)
      throw new AssistError('llm-failed', `${selection.provider}/${selection.model}: ${detail}`, 502)
    } finally {
      clearTimeout(timer)
      controllers.delete(controller)
    }
  }

  async function callModel ({ events, sessionId, system, messages, feature }) {
    const llm = requireLlm()
    const selection = await resolveSelection(events, sessionId, llm, feature)
    if (selection === null) throw new AssistError('model-unavailable', '没有可用的模型', 503)

    // opencode-go 等按会话路由的提供方要求 x-opencode-session 头；pi-ai 适配器在
    // GenerateOptions.sessionId 存在时自动加该头，缺失会 400 MissingSessionID。
    // 有当前会话 id 就复用，没有（如无会话的优化请求）则生成一次性 id。
    const requestSessionId = typeof sessionId === 'string' && sessionId.trim() !== ''
      ? sessionId
      : `dsh-comfort-llm-${randomUUID()}`
    return streamWithSelection({
      llm,
      selection,
      extraOptions: { system, messages, sessionId: requestSessionId },
    })
  }

  /** 解析当前会话的活 Session：优先活 Agent 的 session，其次活会话存储。 */
  function resolveLiveSession (sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const agents = safe(deps.getAgents)
    if (agents && typeof agents.get === 'function') {
      try {
        const agent = agents.get(sessionId)
        const session = agent && agent.session
        if (session && typeof session.deriveMessages === 'function' && typeof session.requestHeader === 'function') return session
      } catch { /* 服务异常按无活会话处理 */ }
    }
    const sessions = safe(deps.getSessions)
    if (sessions && typeof sessions.get === 'function') {
      try {
        const session = sessions.get(sessionId)
        if (session && typeof session.deriveMessages === 'function' && typeof session.requestHeader === 'function') return session
      } catch { /* 同上 */ }
    }
    return null
  }

  /**
   * 推荐请求：复用会话前缀（派生消息 + 工具 + toolHistory + sessionId），
   * 最后追加一条 request-only 用户指令；不设 system、不写会话。
   * 模型固定跟随当前会话：最近回答的助手消息路由 → request/header → 会话选择 → 默认模型。
   */
  async function callSuggestionModel ({ session, events, sessionId, instruction }) {
    const llm = requireLlm()
    const messages = typeof session.deriveMessages === 'function' ? session.deriveMessages() : []
    if (!Array.isArray(messages)) throw new AssistError('session-not-live', '当前会话没有可用的对话历史', 404)
    const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
    const headerConfig = pickCallConfig(header && header.config)
    const answered = lastAnsweredRoute(messages)
    let selection = null
    if (answered !== null) {
      selection = headerConfig !== null && headerConfig.provider === answered.provider && headerConfig.model === answered.model
        ? headerConfig
        : answered
    } else if (headerConfig !== null) {
      selection = headerConfig
    }
    if (selection === null) selection = resolveSessionOnlySelection(events, sessionId)
    if (selection === null) throw new AssistError('model-unavailable', '没有可用的模型', 503)
    const toolHistory = typeof session.toolHistory === 'function' ? session.toolHistory() : undefined
    const requestSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : sessionId
    return streamWithSelection({
      llm,
      selection,
      extraOptions: {
        messages: [...messages, buildSuggestionInstructionMessage(instruction)],
        sessionId: requestSessionId,
        ...(toolHistory === undefined ? {} : { toolHistory }),
        ...(Array.isArray(header?.tools) ? { tools: [...header.tools] } : {}),
      },
    })
  }

  function cacheGet (sessionId, stamp, promptKey) {
    const entry = suggestionCache.get(sessionId)
    return entry && entry.stamp === stamp && entry.prompt === promptKey ? entry : null
  }

  function cacheSet (sessionId, entry) {
    suggestionCache.set(sessionId, entry)
    while (suggestionCache.size > MAX_CACHED_SESSIONS) {
      const oldest = suggestionCache.keys().next().value
      if (oldest === undefined) break
      suggestionCache.delete(oldest)
    }
  }

  /**
   * 生成推荐继续提示词。
   * @returns {Promise<{ suggestions: string[], turn: number, cached: boolean, empty?: true }>}
   */
  async function suggest ({ sessionId, force = false }) {
    requireFeature('suggestEnabled', '推荐继续提示词')
    const events = await readEvents(sessionId)
    const summary = summarizeSessionEvents(events)
    if (summary.messageCount === 0) {
      return { suggestions: [], turn: summary.turn, cached: false, empty: true }
    }
    const stamp = summary.stamp
    const current = settings()
    const mode = current.suggestMode === 'cards' ? 'cards' : 'inline'
    const count = suggestCountForMode(mode)
    const maxChars = suggestMaxCharsForMode(mode, current.suggestMaxChars)
    const instruction = effectivePrompt(current.suggestPrompt, defaultSuggestPrompt(maxChars, count))
    const promptKey = `${count}:${maxChars}:${instruction}`
    if (!force) {
      const hit = cacheGet(sessionId, stamp, promptKey)
      if (hit !== null) {
        return { suggestions: hit.suggestions.slice(), turn: hit.turn, cached: true }
      }
    }
    const key = `${sessionId}:${stamp}:${promptKey}`
    const pending = inflight.get(key)
    if (pending !== undefined) {
      const result = await pending
      return { suggestions: result.suggestions.slice(), turn: result.turn, cached: false }
    }
    const promise = (async () => {
      const session = resolveLiveSession(sessionId)
      if (session === null) {
        throw new AssistError('session-not-live', '当前会话没有已激活的 Agent，无法复用对话前缀生成推荐', 404)
      }
      const raw = await callSuggestionModel({ session, events, sessionId, instruction })
      const suggestions = parseSuggestions(raw, count)
      if (suggestions.length === 0) throw new AssistError('empty-output', '模型没有返回可用建议', 502)
      cacheSet(sessionId, {
        stamp,
        prompt: promptKey,
        turn: summary.turn,
        suggestions,
        at: Date.now(),
      })
      return { suggestions: suggestions.slice(), turn: summary.turn, cached: false }
    })()
    inflight.set(key, promise)
    try {
      return await promise
    } finally {
      inflight.delete(key)
    }
  }

  /**
   * 优化草稿文本（不携带会话上下文）。
   * @returns {Promise<{ text: string }>}
   */
  async function optimize ({ sessionId, text }) {
    requireFeature('optimizeEnabled', '优化输入提示词')
    const raw = typeof text === 'string' ? text : ''
    if (raw.trim() === '') throw new AssistError('empty-text', '草稿为空', 400)
    if (raw.length > MAX_OPTIMIZE_CHARS) {
      throw new AssistError('text-too-long', `草稿超过 ${MAX_OPTIMIZE_CHARS} 字`, 400)
    }
    const events = typeof sessionId === 'string' && sessionId !== '' ? await readEvents(sessionId) : []
    const { system, messages } = buildOptimizeRequest(raw, settings().optimizePrompt)
    const rawOut = await callModel({ events, sessionId, system, messages, feature: 'optimize' })
    const cleaned = cleanOptimizeText(rawOut)
    if (cleaned === '') throw new AssistError('empty-output', '模型没有返回可用结果', 502)
    return { text: cleaned }
  }

  function close () {
    for (const controller of controllers) {
      try { controller.abort() } catch { /* 已中止 */ }
    }
    controllers.clear()
    inflight.clear()
    suggestionCache.clear()
  }

  return { suggest, optimize, close }
}
