/**
 * 推理死循环防护模块的设置归一化（纯函数）。
 *
 * 统一设置由主 src/settings.js 读写；这里只保留原 dsh-doom-loop-guard 的
 * resolveOptions / sanitize 语义：白名单字段、preset 切换时重算阈值、枚举与数值范围校验。
 */

import { DEFAULTS, PRESETS, SOUNDSETS } from './constants.js'

const BOOLEAN_KEYS = ['enabled', 'remindOncePerAttempt', 'autoResume', 'banList', 'soundEnabled', 'notifyEnabled']
const NUMBER_KEYS = {
  warnAbovePercent: { min: 0, max: 100, decimals: 0 },
  soundCooldownMs: { min: 0, max: 600000, decimals: 0 }
}
const STRING_KEYS = ['soundPath']
const ENUM_KEYS = {
  intervention: ['nudge', 'cut', 'observe'],
  preset: ['relaxed', 'standard', 'sensitive'],
  soundset: SOUNDSETS
}

/** 合并默认值与 patch 配置（预设阈值在前，patch 覆盖在后）。 */
export function resolveOptions (config) {
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const presetName = PRESETS[source.preset] ? source.preset : DEFAULTS.preset
  const out = { ...DEFAULTS, ...PRESETS[presetName], preset: presetName }
  for (const key of Object.keys(DEFAULTS)) {
    if (key === 'preset') continue
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

/** 只接受已知字段与合法范围，其余忽略；与旧插件 sanitize 语义保持一致。 */
export function sanitize (patch, current) {
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : resolveOptions({})
  const next = { ...base }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return next
  for (const key of BOOLEAN_KEYS) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key]
  }
  for (const [key, range] of Object.entries(NUMBER_KEYS)) {
    const value = patch[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    const clamped = Math.min(range.max, Math.max(range.min, value))
    next[key] = range.decimals > 0
      ? Number(clamped.toFixed(range.decimals))
      : Math.round(clamped)
  }
  for (const key of STRING_KEYS) {
    if (typeof patch[key] === 'string' && patch[key].length <= 2000) next[key] = patch[key]
  }
  for (const [key, allowed] of Object.entries(ENUM_KEYS)) {
    if (typeof patch[key] === 'string' && allowed.includes(patch[key])) next[key] = patch[key]
  }
  // 等级变化时套用对应阈值组；阈值本身不接受设置文件直接写
  if (next.preset !== base.preset && PRESETS[next.preset]) {
    Object.assign(next, PRESETS[next.preset])
  }
  return next
}
