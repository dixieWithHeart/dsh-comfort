/**
 * 配置的读取、校验与持久化。
 *
 * 两个来源，优先级从低到高：
 *   1. Host 行（cordis.patch.yml）的 `config`
 *   2. `$DSH_HOME/dsh-comfort.json`（设置页写入）
 *
 * 白名单是硬要求：只接受 DEFAULTS 里出现过的布尔键。当前设置项都是标量，
 * 非法值回退到原值即可，不存在「集合被过滤后语义反转」的风险（踩坑第 33 条的边界）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { SETTINGS_FILENAME, DEFAULTS } from './constants.js'

export function settingsPath () {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, SETTINGS_FILENAME)
}

/** 用 base 兜底，只覆盖 raw 里合法且已知的布尔字段。 */
export function sanitize (raw, base) {
  const o = { ...base }
  if (!raw || typeof raw !== 'object') return o
  for (const key of Object.keys(DEFAULTS)) {
    if (typeof raw[key] === 'boolean') o[key] = raw[key]
  }
  return o
}

/**
 * 旧版本键兼容：`contextMenuOpen` 的关闭状态并入 `openNative`。
 * 任一旧入口被用户关过，新的右键开关就保持关闭，避免升级后突然开始接管。
 */
function migrate (raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const next = { ...raw }
  if (typeof raw.contextMenuOpen === 'boolean') {
    next.openNative = raw.openNative !== false && raw.contextMenuOpen !== false
  }
  delete next.contextMenuOpen
  delete next.modifierPreview
  delete next.rewindReask
  return next
}

export function loadSettings (log, defaults) {
  try {
    const file = settingsPath()
    if (!fs.existsSync(file)) return { ...defaults }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const next = sanitize(migrate(parsed), defaults)
    // 旧结构（含已移除的键 / 缺新键）在启动时写回，避免每次靠默认值兜底
    if (JSON.stringify(parsed) !== JSON.stringify(next)) saveSettings(log, next)
    return next
  } catch (e) {
    log.warn(`settings load failed: ${e && e.message ? e.message : e}`)
    return { ...defaults }
  }
}

export function saveSettings (log, settings) {
  try {
    const file = settingsPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 临时文件 + rename：写一半崩掉不会留下半截 JSON（否则下次启动全部开关回默认）
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify(settings, null, 2))
    fs.renameSync(temp, file)
    return true
  } catch (e) {
    log.warn(`settings save failed: ${e && e.message ? e.message : e}`)
    return false
  }
}

/**
 * 合并默认值 + 对类型错误 fail-loud。
 * patch 里把布尔写成字符串属于开发者失误，静默兜底会让人以为配置生效了。
 */
export function resolveOptions (raw) {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    throw new TypeError('dsh-comfort: config must be a mapping')
  }
  const out = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS)) {
    const value = raw === undefined ? undefined : raw[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') throw new TypeError(`dsh-comfort: config.${key} must be a boolean`)
    out[key] = value
  }
  return out
}
