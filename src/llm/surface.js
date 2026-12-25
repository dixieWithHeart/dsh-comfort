/**
 * 会话事件文本帮助函数（不依赖 dsh-comfort 与 dsh-session-rewind）。
 */

export function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Join the text blocks of one message content array. */
export function textOf (content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type !== undefined && block.type !== 'text') continue
    if (typeof block.text === 'string' && block.text !== '') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** A genuinely user-authored message (`source.kind === 'user'`). */
export function isHumanUserMessage (event) {
  return isRecord(event)
    && event.type === 'user/message'
    && isRecord(event.data)
    && isRecord(event.data.source)
    && event.data.source.kind === 'user'
}
