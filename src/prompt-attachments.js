/**
 * 从一条 user/message 里取出附件引用（图片与文件）。
 *
 * 用户消息的 content 是宿主准入后的形态：
 *   · `{ type: 'text', text }`
 *   · `{ type: 'image', attachment: ImageAttachmentRef }`
 *   · `{ type: 'file', attachment: FileAttachmentRef }`
 * 引用里只有 id 与元数据，字节在宿主附件库；撤回后由客户端按引用读回并放回输入框。
 *
 * 只放纯函数，方便单测（tools/test-rewind.mjs）。
 */

function isRecord (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 该 seq 的用户消息里按消息顺序排列的附件引用。
 * @param {readonly object[]} events
 * @param {number} seq
 * @returns {Array<{ kind: 'image' | 'file', attachment: object }>}
 */
export function promptAttachmentsOf (events, seq) {
  const list = Array.isArray(events) ? events : []
  const target = list.find((event) => event?.seq === seq)
  if (!isRecord(target) || target.type !== 'user/message') return []
  const content = target.data?.content
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (!isRecord(block) || !isRecord(block.attachment)) continue
    if (block.type === 'image' || block.type === 'file') {
      out.push({ kind: block.type, attachment: block.attachment })
    }
  }
  return out
}

/** 附件引用是否具备读回所需的字段（缺字段时客户端会放弃该张）。 */
export function isReadableAttachment (item) {
  if (!isRecord(item) || !isRecord(item.attachment)) return false
  const ref = item.attachment
  if (typeof ref.attachmentId !== 'string' || ref.attachmentId === '') return false
  if (typeof ref.bytes !== 'number' || !Number.isFinite(ref.bytes) || ref.bytes <= 0) return false
  if (item.kind === 'image') {
    return typeof ref.mediaType === 'string' && ref.mediaType.startsWith('image/')
  }
  return item.kind === 'file'
}
