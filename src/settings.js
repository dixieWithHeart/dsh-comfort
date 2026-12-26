/**
 * 配置的读取、校验与持久化。
 *
 * 两个来源，优先级从低到高：
 *   1. Host 行（cordis.patch.yml）的 `config`
 *   2. `$DSH_HOME/dsh-comfort.json`（设置页写入）
 *
 * 白名单是硬要求：只接受 DEFAULTS 里出现过的键——布尔按布尔校验，数值按
 * `NUMBER_LIMITS` 的范围校验。当前设置项都是标量，非法值回退到原值即可，
 * 不存在“集合被过滤后语义反转”的风险（踩坑第 33 条的边界）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { SETTINGS_FILENAME, DEFAULTS, NUMBER_LIMITS, STRING_LIMITS, STRING_CHOICES } from './constants.js'
import {
  DEFAULTS as LLM_DEFAULTS,
  LEGACY_MODEL_KEY_MAP,
  LEGACY_LLM_SETTINGS_FILENAME,
} from './llm/constants.js'
import { normalizeSettings as normalizeNotify } from './notify/host.js'
import { sanitize as sanitizeTitle } from './title/settings.js'
import { sanitize as sanitizeConditional } from './conditional/rules.js'
import { resolveOptions as resolveDoomLoopOptions, sanitize as sanitizeDoomLoop } from './doom-loop/settings.js'

/** 合并前独立插件的设置文件；首次加载时只补缺失的命名空间，旧文件不改。 */
const LEGACY_MODULE_FILES = {
  notify: 'dsh-notify-chime.json',
  title: 'dsh-session-title-rules.json',
  conditional: 'dsh-conditional-rules.json',
  doomLoop: 'dsh-doom-loop-guard.json',
}

/**
 * 模块加载即校验：每个整数 / 字符串默认值都必须有范围或上限。
 * 缺上限时 sanitize / resolveOptions 会静默跳过该键——不会报错，但永远存不进去，
 * 用户只会看到“改了设置没反应”。所以把它变成启动期错误。
 */
for (const [key, value] of Object.entries(DEFAULTS)) {
  if (Number.isInteger(value) && NUMBER_LIMITS[key] === undefined) {
    throw new TypeError(`dsh-comfort: ${key} 是整数默认值，但 NUMBER_LIMITS 缺少范围`)
  }
  if (typeof value === 'string' && STRING_LIMITS[key] === undefined) {
    throw new TypeError(`dsh-comfort: ${key} 是字符串默认值，但 STRING_LIMITS 缺少上限`)
  }
}
for (const [key, choices] of Object.entries(STRING_CHOICES)) {
  if (!Array.isArray(choices) || !choices.includes(DEFAULTS[key])) {
    throw new TypeError(`dsh-comfort: STRING_CHOICES.${key} 必须包含 DEFAULTS.${key} 的默认值`)
  }
}

export function settingsPath () {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, SETTINGS_FILENAME)
}

/** 读 JSON 文件并剥掉 UTF-8 BOM（记事本等编辑器会写入）；解析失败照常抛出，由调用方处理。 */
function readJsonFile (file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

/** 读取当前持久化设置原文（不做补全 / 迁移）；文件缺失或损坏时返回 null。 */
export function readSavedSettings () {
  try {
    const parsed = readJsonFile(settingsPath())
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

const settingsListeners = new Set()
let latestKnownSettings = null

/** 订阅设置变更（同一进程内主插件与 preset 子入口共享）；返回取消订阅函数。 */
export function subscribeSettings (listener) {
  if (typeof listener !== 'function') return () => {}
  settingsListeners.add(listener)
  return () => { settingsListeners.delete(listener) }
}

/** 主插件最近一次发布的有效设置（含 patch 默认值）；尚未发布时返回 null。 */
export function latestKnownSettingsSnapshot () {
  return latestKnownSettings
}

/** 主插件保存设置后广播；单个监听者异常不影响其他监听者。 */
export function notifySettingsChanged (next) {
  if (next && typeof next === 'object') latestKnownSettings = next
  for (const listener of [...settingsListeners]) {
    try { listener(next) } catch { /* 监听者异常不影响其他监听者 */ }
  }
}

function legacyLlmSettingsPath () {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, LEGACY_LLM_SETTINGS_FILENAME)
}

function readLegacyModuleSettings (fileName, log) {
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const file = path.join(home, fileName)
    if (!fs.existsSync(file)) return null
    const parsed = readJsonFile(file)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch (e) {
    if (log && typeof log.warn === 'function') log.warn(`legacy settings ${fileName} load failed: ${e && e.message ? e.message : e}`)
    return null
  }
}

/** 把旧插件设置复制进统一文件的对应命名空间；已有命名空间优先，旧文件保持原样。 */
function migrateLegacyModules (raw, log) {
  const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  let out = current
  let migrated = false
  for (const [ns, fileName] of Object.entries(LEGACY_MODULE_FILES)) {
    if (Object.hasOwn(current, ns)) continue
    const legacy = readLegacyModuleSettings(fileName, log)
    if (!legacy) continue
    if (out === current) out = { ...current }
    out[ns] = legacy
    migrated = true
  }
  return { value: out, migrated }
}

const LLM_KEYS = Object.keys(LLM_DEFAULTS)

/** 0.8.0 之前的共用模型键（assist*）映射到优化功能的独立键；旧键随后由 sanitize 过滤掉。 */
function migrateSharedModelKeys (raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  let out = raw
  for (const [legacyKey, targets] of Object.entries(LEGACY_MODEL_KEY_MAP)) {
    if (!Object.hasOwn(raw, legacyKey)) continue
    for (const target of targets) {
      if (Object.hasOwn(raw, target)) continue
      if (out === raw) out = { ...raw }
      out[target] = raw[legacyKey]
    }
  }
  return out
}

/**
 * 首次加载合并插件时，把原 `dsh-comfort-by-llm.json` 的 14 个 LLM 设置并入
 * `dsh-comfort.json`：原总开关 `enabled` 映射为 `llmEnabled`，其余键沿用原名；
 * 只补齐当前文件缺少的 LLM 键，不覆盖已存在值。旧文件保留原样供回退。
 */
function mergeLegacyLlmSettings (raw) {
  const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (LLM_KEYS.every((key) => Object.hasOwn(current, key))) return { value: current, migrated: false }
  try {
    const file = legacyLlmSettingsPath()
    if (!fs.existsSync(file)) return { value: current, migrated: false }
    const parsed = readJsonFile(file)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { value: current, migrated: false }
    const legacy = migrateSharedModelKeys(parsed)
    let out = current
    let migrated = false
    const fill = (key, value) => {
      if (value === undefined || Object.hasOwn(out, key)) return
      if (out === current) out = { ...current }
      out[key] = value
      migrated = true
    }
    if (Object.hasOwn(legacy, 'enabled')) fill('llmEnabled', legacy.enabled)
    for (const key of LLM_KEYS) {
      if (key === 'llmEnabled') continue
      if (Object.hasOwn(legacy, key)) fill(key, legacy[key])
    }
    return { value: out, migrated }
  } catch (e) {
    return { value: current, migrated: false, error: e }
  }
}

/** 用 base 兜底，只覆盖 raw 里合法且已知的字段（布尔按布尔校验，数值按范围校验）。 */
export function sanitize (raw, base) {
  const o = { ...base }
  if (!raw || typeof raw !== 'object') {
    return {
      ...o,
      notify: normalizeNotify({}, base.notify),
      title: sanitizeTitle({}, base.title),
      conditional: sanitizeConditional({}, base.conditional),
      doomLoop: sanitizeDoomLoop({}, base.doomLoop),
    }
  }
  for (const key of Object.keys(DEFAULTS)) {
    const value = raw[key]
    if (typeof o[key] === 'boolean') {
      if (typeof value === 'boolean') o[key] = value
      continue
    }
    if (Number.isInteger(o[key])) {
      const limits = NUMBER_LIMITS[key]
      if (limits === undefined) continue
      if (Number.isInteger(value) && value >= limits.min && value <= limits.max) o[key] = value
      continue
    }
    if (typeof o[key] === 'string') {
      const limit = STRING_LIMITS[key]
      if (limit === undefined) continue
      if (typeof value === 'string' && value.length <= limit) {
        const choices = STRING_CHOICES[key]
        if (choices !== undefined && !choices.includes(value)) continue
        o[key] = value
      }
    }
  }
  o.notify = normalizeNotify(raw.notify && typeof raw.notify === 'object' && !Array.isArray(raw.notify) ? raw.notify : {}, base.notify)
  o.title = sanitizeTitle(raw.title, base.title)
  o.conditional = sanitizeConditional(raw.conditional, base.conditional)
  o.doomLoop = sanitizeDoomLoop(raw.doomLoop, base.doomLoop)
  return o
}

/**
 * 旧版本键兼容：`contextMenuOpen` 的关闭状态并入 `openNative`。
 * 任一旧入口被用户关过，新的右键开关就保持关闭，避免升级后突然开始接管。
 */
function migrate (raw, defaults) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const normalized = migrateSharedModelKeys(raw)
  const next = { ...normalized }
  if (typeof raw.contextMenuOpen === 'boolean') {
    next.openNative = raw.openNative !== false && raw.contextMenuOpen !== false
  }
  delete next.contextMenuOpen
  delete next.modifierPreview
  delete next.rewindReask
  // 0.23.0：单一“额外错误码”拆为白名单/黑名单；旧值合并进白名单
  if (Object.prototype.hasOwnProperty.call(next, 'continueErrorCodes')) {
    const legacy = typeof raw.continueErrorCodes === 'string' ? raw.continueErrorCodes : ''
    const extras = legacy.split(/[\n,，]+/).map((code) => code.trim()).filter(Boolean)
    if (extras.length > 0) {
      const limit = STRING_LIMITS.continueWhitelist
      const rawBase = typeof raw.continueWhitelist === 'string' && raw.continueWhitelist.length <= limit
        ? raw.continueWhitelist
        : (defaults && typeof defaults.continueWhitelist === 'string' ? defaults.continueWhitelist : DEFAULTS.continueWhitelist)
      const merged = rawBase.split(/[\n,，]+/).map((code) => code.trim()).filter(Boolean)
      const seen = new Set(merged.map((code) => code.toLowerCase()))
      let length = merged.join(', ').length
      for (const extra of extras) {
        const key = extra.toLowerCase()
        if (seen.has(key)) continue
        const nextLength = length + (merged.length > 0 ? 2 : 0) + extra.length
        // 合并结果必须仍满足 STRING_LIMITS；超限时 sanitize 会整份丢弃并回退默认值，旧码反而全丢
        if (nextLength > limit) break
        merged.push(extra)
        seen.add(key)
        length = nextLength
      }
      next.continueWhitelist = merged.join(', ')
    }
    delete next.continueErrorCodes
  }
  return next
}

export function loadSettings (log, defaults) {
  try {
    const file = settingsPath()
    if (!fs.existsSync(file)) {
      const legacy = mergeLegacyLlmSettings({})
      if (legacy.error) log.warn(`legacy LLM settings migration failed: ${legacy.error && legacy.error.message ? legacy.error.message : legacy.error}`)
      const modules = migrateLegacyModules(legacy.value, log)
      if (modules.migrated) log.info('migrated legacy module settings into dsh-comfort.json')
      const next = sanitize(modules.value, defaults)
      // 有旧设置可迁移时落盘新文件；否则保持首次运行不创建文件的旧行为
      if (legacy.migrated || modules.migrated) saveSettings(log, next)
      return next
    }
    const parsed = readJsonFile(file)
    const normalized = migrate(parsed, defaults)
    const legacy = mergeLegacyLlmSettings(normalized)
    if (legacy.error) log.warn(`legacy LLM settings migration failed: ${legacy.error && legacy.error.message ? legacy.error.message : legacy.error}`)
    if (legacy.migrated) log.info(`migrated LLM settings from ${LEGACY_LLM_SETTINGS_FILENAME}`)
    const modules = migrateLegacyModules(legacy.value, log)
    if (modules.migrated) log.info('migrated legacy module settings into dsh-comfort.json')
    const next = sanitize(modules.value, defaults)
    // 旧结构（含已移除的键 / 缺新键 / 新并入的 LLM 键）在启动时写回，避免每次靠默认值兜底
    if (JSON.stringify(parsed) !== JSON.stringify(next)) saveSettings(log, next)
    return next
  } catch (e) {
    log.warn(`settings load failed: ${e && e.message ? e.message : e}`)
    return sanitize({}, defaults)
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
  const out = {
    ...DEFAULTS,
    notify: normalizeNotify({}, DEFAULTS.notify),
    title: sanitizeTitle({}, DEFAULTS.title),
    conditional: sanitizeConditional({}, DEFAULTS.conditional),
    doomLoop: resolveDoomLoopOptions({}),
  }
  for (const key of Object.keys(DEFAULTS)) {
    const value = raw === undefined ? undefined : raw[key]
    if (value === undefined) continue
    if (typeof out[key] === 'boolean') {
      if (typeof value !== 'boolean') throw new TypeError(`dsh-comfort: config.${key} must be a boolean`)
      out[key] = value
      continue
    }
    if (Number.isInteger(out[key])) {
      const limits = NUMBER_LIMITS[key]
      if (limits === undefined) continue
      if (!Number.isInteger(value) || value < limits.min || value > limits.max) {
        throw new TypeError(`dsh-comfort: config.${key} must be an integer ${limits.min}..${limits.max}`)
      }
      out[key] = value
      continue
    }
    if (typeof out[key] === 'string') {
      const limit = STRING_LIMITS[key]
      if (limit === undefined) continue
      if (typeof value !== 'string' || value.length > limit) {
        throw new TypeError(`dsh-comfort: config.${key} must be a string of at most ${limit} characters`)
      }
      const choices = STRING_CHOICES[key]
      if (choices !== undefined && !choices.includes(value)) {
        throw new TypeError(`dsh-comfort: config.${key} must be one of ${choices.join(', ')}`)
      }
      out[key] = value
    }
  }
  if (raw !== undefined) {
    for (const ns of ['notify', 'title', 'conditional', 'doomLoop']) {
      const value = raw[ns]
      if (value === undefined) continue
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`dsh-comfort: config.${ns} must be a mapping`)
      }
      if (ns === 'notify') out.notify = normalizeNotify(value, DEFAULTS.notify)
      else if (ns === 'title') out.title = sanitizeTitle(value, DEFAULTS.title)
      else if (ns === 'conditional') out.conditional = sanitizeConditional(value, DEFAULTS.conditional)
      else out.doomLoop = resolveDoomLoopOptions(value)
    }
  }
  return out
}
