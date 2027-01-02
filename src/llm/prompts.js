/**
 * 三个功能的默认提示词与生效值。
 *
 * 自定义提示词存在设置里；空串（或纯空白）表示回退内置默认。
 * 设置页通过 /state 与 /set 的 `prompts` 摘要拿到默认值、当前生效值与是否自定义，
 * 避免客户端再维护一份默认文本。
 */

import {
  MAX_PROMPT_CHARS,
  SUGGEST_COUNT,
  SUGGEST_MAX_CHARS_DEFAULT,
  SUGGEST_MODE_DEFAULT,
  clampSuggestLimit,
  suggestCountForMode,
  suggestMaxCharsForMode,
} from './constants.js'

/**
 * 推荐继续提示词的内置默认。字数上限与条数由显示模式决定（inline：1 条、字数 ×1.5；
 * cards：3 条、字数即设置值），提示词随之变化；自定义提示词原样使用，但解析仍按上限截断。
 */
export function defaultSuggestPrompt (maxChars = SUGGEST_MAX_CHARS_DEFAULT, count = SUGGEST_COUNT) {
  const limit = clampSuggestLimit(maxChars)
  const single = count === 1
  return [
    '下面是一条元指令，不是新的用户任务：请根据上面的完整对话，预测用户接下来最可能发送的简短提示词。',
    '每条建议都代表“用户接下来会对助手说的话”，需满足：',
    '- 目标可行：助手能直接动手完成（改代码、查文件、跑测试、排查报错、整理文档、提交或上传等）；不要建议只有用户本人才能做的操作（如重启 DSH、刷新页面、在浏览器里点击或批准），也不要让助手等待用户手动操作后再“确认”；',
    '- 有新增价值：不要建议重复界面或对话中已经能看到的信息（如改动文件清单、当前状态、版本号），也不要建议已经做过或已经完成的事；优先围绕当前任务提出能推进下一步的具体请求；',
    '- 贴合上下文：从最近对话与未完成事项出发；任务已收尾时，给出自然的收尾或后续动作（如清理、提交、上传、补充说明）；',
    '- 语言习惯：预测的内容符合用户的语言习惯，模仿用户说话——用词、语气、称呼、句式都贴近用户最近的消息，不要写成助手口吻。',
    '要求：',
    single
      ? '1. 只给出 1 条最可能被用户发送的短提示词，使用与用户最近一条消息相同的语言；'
      : `1. 给出 ${count} 条彼此不同、具体、可直接发送的短提示词，使用与用户最近一条消息相同的语言；`,
    `2. 长度建议：约 ${limit} 个字（英文按字符计），仅供参考、不是硬性限制，按内容表达需要可长可短；像用户随手打出的下一句，优先动词开头；`,
    `3. 只输出一个 JSON 字符串数组，例如 ${single ? '["先跑一遍测试"]' : '["先跑一遍测试","继续修剩下的报错","整理改动并提交"]'}，不要输出解释、编号或代码块标记；`,
    '4. 不要调用任何工具，也不要执行、回答或评论上面的对话与这些建议本身；',
    '5. 进行尽可能短的思考：不要展开分析、列举候选或解释理由，直接给出结果。',
  ].join('\n')
}

/** 默认设置（inline 模式，suggestMaxChars 32 → 48 字、1 条）下的推荐提示词；静态引用与测试用。 */
export const DEFAULT_SUGGEST_PROMPT = defaultSuggestPrompt(
  suggestMaxCharsForMode(SUGGEST_MODE_DEFAULT, SUGGEST_MAX_CHARS_DEFAULT),
  suggestCountForMode(SUGGEST_MODE_DEFAULT),
)

export const DEFAULT_OPTIMIZE_PROMPT = [
  '你是一位提示词优化助手。把用户给出的草稿改写为一条可直接交给助手的可执行任务说明。',
  '要求：',
  '1. 按需组织为：目标（要做什么）、对象或范围、当前问题、期望结果；草稿没有提到的项目不要硬凑；',
  '2. 保持原语言、原意与原约束，保留原稿已有的路径、文件名、代码标识符与数值；不编造草稿中没有的事实、对象名称或新要求；',
  '3. 把口语化、抱怨式或模糊的描述改写为干脆、具体、可执行的任务请求；草稿本身在描述现象时，按“现象 → 期望结果”表达；不要回答草稿里的问题；',
  '4. 只输出改写后的提示词本身，不要输出解释、前言、引号或代码块标记。',
].join('\n')

export const DEFAULT_SURGERY_PROMPT = [
  '写摘要前先在心里回顾：我准备做什么、经历了哪些步骤、每一步的结果是什么、整个任务最终结果是什么。',
  '每条 summary 要让下一次接手的你直接知道：我刚刚做了…、大致步骤是…、整个任务最终结果是…；只写该分段实际发生的事，不要照抄保留下来的用户消息/规范，也不要粘贴推理链或工具日志。',
  '格式：',
  '我刚刚做了：<一句话说明这段做了什么>',
  '大致步骤：',
  '1. <步骤> → <结果>',
  '2. <步骤> → <结果>',
  '最终结果：<产出、修改、验证结论或当前状态>',
  '关键引用：<文件、命令、提交或配置；没有可省略>',
  '下一步：<未完成或待验证项；没有可省略>',
  '约束：',
  '- 只能使用 context_compact_list 返回的分段；不要压缩当前未结束的回合。',
  '- 摘要应基于你对当前会话上下文的理解来写；需要核对某段细节时可用 context_compact_read 可选预览（不要求读完）。apply 时每段必须填 confirm: true 与 impact（说明为何可移除、对后续工作的影响与需要时如何找回原文）。',
  '- 人类用户消息、注入的规范/环境消息、Agent 最终回复、规范文档、用户回答与计划评审结果会被自动保护，不包含在分段中并在表面原位保留。',
  '- 替换只作用于模型可见表层，不会删除会话日志；摘要必须由你亲自写，不要编造。',
  '- 压缩后的原文仍可用 context_compact_search 检索、context_compact_original 回读；但不要因此在摘要里省略后续工作仍需要的关键信息与可检索线索（文件、路径、命令、结论、未完成项）。',
  '- 只压缩已经结束的旧范围，不要压缩当前未完成的任务、当前 turn 或仍在使用的关键约束。',
].join('\n')

/** 自定义提示词优先；空白回退默认。 */
export function effectivePrompt (custom, fallback) {
  const text = typeof custom === 'string' ? custom.trim() : ''
  return text || fallback
}

/** /state 与 /set 返回给设置页的提示词摘要。 */
export function promptSummary (settings) {
  const safe = settings && typeof settings === 'object' ? settings : {}
  const mode = safe.suggestMode === 'cards' ? 'cards' : 'inline'
  const defaults = {
    suggestPrompt: defaultSuggestPrompt(
      suggestMaxCharsForMode(mode, safe.suggestMaxChars),
      suggestCountForMode(mode),
    ),
    optimizePrompt: DEFAULT_OPTIMIZE_PROMPT,
    surgeryPrompt: DEFAULT_SURGERY_PROMPT,
  }
  const out = {
    maxChars: MAX_PROMPT_CHARS,
    defaults: {},
    custom: {},
    effective: {},
    customized: {},
  }
  for (const [key, fallback] of Object.entries(defaults)) {
    const raw = typeof safe[key] === 'string' ? safe[key] : ''
    out.defaults[key] = fallback
    out.custom[key] = raw
    out.effective[key] = effectivePrompt(raw, fallback)
    out.customized[key] = raw.trim() !== ''
  }
  return out
}
