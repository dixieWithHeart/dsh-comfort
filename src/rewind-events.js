/**
 * 撤回用的日志事件解析：目标回合起点、被撤回区间最后一个提问调用与问题参数提取。
 *
 * 纯函数，不接触宿主服务；撤回状态与写入在 `rewind.js`。
 */

export function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const QUESTION_TOOLS = new Set(['ask_user_question', 'request_user_input'])

function toolNameOf (event) {
  const name = event?.data?.name ?? event?.data?.tool
  return typeof name === 'string' ? name : ''
}

function argsOf (event) {
  const raw = event?.data?.arguments ?? event?.data?.input
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return isRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return isRecord(raw) ? raw : null
}

/** 从提问调用的参数里取出第一个问题的文本与选项（拿不到就返回 null）。 */
export function questionOf (event) {
  const args = argsOf(event)
  if (args === null) return null
  const list = Array.isArray(args.questions) ? args.questions : []
  const first = isRecord(list[0]) ? list[0] : null
  if (first === null) return null
  const text = typeof first.question === 'string'
    ? first.question
    : typeof first.prompt === 'string' ? first.prompt : ''
  const options = Array.isArray(first.options)
    ? first.options
      .map((option) => {
        if (!isRecord(option)) return null
        const label = typeof option.label === 'string' ? option.label : (typeof option.text === 'string' ? option.text : '')
        return label === '' ? null : { label }
      })
      .filter(Boolean)
    : []
  return { question: text, options }
}

/**
 * 目标消息所在回合的起始 seq；撤回覆盖从该回合到日志末尾。
 * 用回合起点而不是 surface 起点，才不会漏掉回合后半段的 `tool/call`。
 */
export function turnStartOf (events, seq) {
  let start = null
  for (const event of Array.isArray(events) ? events : []) {
    if (typeof event?.seq !== 'number' || event.seq > seq) break
    if (event.type === 'turn/start') start = event.seq
  }
  return start ?? seq
}

/**
 * 被撤回区间里最后一个提问调用。
 * 撤回后模型看不到它，所以要把问题原文带回给客户端，由客户端让 Agent 重问。
 */
export function lastQuestionCall (events, fromSeq, toSeq) {
  let found = null
  for (const event of Array.isArray(events) ? events : []) {
    if (typeof event?.seq !== 'number' || event.seq < fromSeq || event.seq > toSeq) continue
    if (event.type !== 'tool/call') continue
    if (!QUESTION_TOOLS.has(toolNameOf(event))) continue
    found = event
  }
  return found
}
