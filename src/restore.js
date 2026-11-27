/**
 * 把一个回合改过的文本文件恢复到变更前。
 *
 * 只处理归档里带 blob 的文本文件：
 *   · 二进制与超大文件在捕获阶段就记了 `reason`，这里返回 skipped；
 *   · 回合新建的文件不在归档里（捕获只存已存在的文件），因此不会被删除；
 *   · 直接写 Node，不经过宿主 fs 服务：恢复是插件主动动作，版本守卫在这里不适用，
 *     代价是可能覆盖你在撤回之后对该文件的修改——所以这个功能默认关闭。
 */

import { writeFile } from 'node:fs/promises'

/** 单次结果里最多带回多少条明细，防止 payload 过大。 */
export const MAX_REPORTED = 20

/**
 * @param {object} deps
 * @param {{ get: Function, readBlob: Function }} deps.archive - 归档
 * @param {string} deps.sessionId
 * @param {number} deps.turn
 * @param {{ warn: Function }} deps.log
 * @returns {Promise<{ available: boolean, files: number, restored: number, skipped: number, failed: number, results: object[] }>}
 */
export async function restoreTurn ({ archive, sessionId, turn, log }) {
  const record = await archive.get(sessionId, turn)
  if (record === null) {
    return { available: false, files: 0, restored: 0, skipped: 0, failed: 0, results: [] }
  }

  const results = []
  let restored = 0
  let skipped = 0
  let failed = 0

  for (const file of record.files) {
    // 继续恢复全部文件，只限制回传的明细条数（提前 break 会少恢复文件）
    const push = (entry) => {
      if (results.length < MAX_REPORTED) results.push(entry)
    }
    if (typeof file.blob !== 'string') {
      skipped += 1
      push({ path: file.displayPath, status: 'skipped', reason: file.reason ?? 'no-content' })
      continue
    }
    const bytes = await archive.readBlob(file.blob)
    if (bytes === null) {
      skipped += 1
      push({ path: file.displayPath, status: 'skipped', reason: 'missing-blob' })
      continue
    }
    try {
      await writeFile(file.path, bytes)
      restored += 1
      push({ path: file.displayPath, status: 'restored' })
    } catch (error) {
      failed += 1
      const message = error && error.message ? error.message : String(error)
      log.warn(`restore failed for ${file.displayPath}: ${message}`)
      push({ path: file.displayPath, status: 'failed', message })
    }
  }

  return {
    available: true,
    files: record.files.length,
    restored,
    skipped,
    failed,
    results,
  }
}
