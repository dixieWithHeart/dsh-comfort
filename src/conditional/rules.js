/**
 * 规则表的校验、合并与严格提交检查（设置文件统一由 src/settings.js 读写，本文件不落盘）。
 *
 * 校验是白名单式的：未知字段丢弃、类型不对丢弃、数量超限截断，**不抛错**。
 * 理由：规则由用户在设置页编辑，写坏一条不该让整页失效；真正致命的（不是对象）
 * 才回退到默认值并记日志。
 */

import {
  CONDITION_TYPES, DEFAULTS, MATCH_MODES, MAX_CONDITIONS, MAX_RULES, MAX_TEXT_LENGTH, SCOPE_TYPES,
} from './constants.js'

function str (value, max) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function num (value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 校验单条条件；不认识就返回 null（该条被丢弃）。 */
export function sanitizeCondition (raw) {
  if (!raw || typeof raw !== 'object') return null
  const type = CONDITION_TYPES.includes(raw.type) ? raw.type : null
  if (!type) return null

  if (type === 'context') {
    const op = ['gte', 'lte', 'between'].includes(raw.op) ? raw.op : 'gte'
    const value = Math.min(100, Math.max(0, num(raw.value)))
    const out = { type, op, value }
    if (op === 'between') out.value2 = Math.min(100, Math.max(0, num(raw.value2)))
    return out
  }

  if (type === 'keyword') {
    const pattern = str(raw.pattern, 200)
    if (!pattern) return null
    // 先验编译：非法正则直接丢弃，避免每步求值时抛错
    try {
       
      new RegExp(pattern)
    } catch {
      return null
    }
    const flags = str(raw.flags, 5).replace(/[^gimsuy]/g, '')
    return { type, pattern, flags }
  }

  if (type === 'turn') {
    const op = ['eq', 'gte', 'lte', 'every'].includes(raw.op) ? raw.op : 'gte'
    return { type, op, value: Math.max(0, Math.round(num(raw.value))) }
  }

  // tool
  const name = str(raw.name, 120)
  if (!name) return null
  return { type, name, phase: raw.phase === 'after' ? 'after' : 'before' }
}

function sanitizeScope (raw) {
  const type = raw && SCOPE_TYPES.includes(raw.type) ? raw.type : 'global'
  if (type === 'global') return { type }
  const value = str(raw && raw.value, 400)
  // 声明了 project / session 却没给值，等同于全局，避免规则永不命中
  return value ? { type, value } : { type: 'global' }
}

/** 缺 id 时的确定性兜底 id：同一内容每次校验得到同一个 id（不用时间戳，避免预览/保存漂移）。 */
function fallbackRuleId (raw, index) {
  let hash = 5381
  const basis = [raw.name, raw.match, raw.action && raw.action.text, raw.scope && raw.scope.type].join('\u0000')
  for (let i = 0; i < basis.length; i++) hash = ((hash << 5) + hash + basis.charCodeAt(i)) | 0
  return `r-${index}-${(hash >>> 0).toString(36)}`
}

/** 校验单条规则；不合法返回 null。 */
export function sanitizeRule (raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  // 条件允许为空：空条件 = 无条件，始终命中（常驻注入）。
  // 但仍要求有注入文本，否则这条规则没有任何效果。
  const conditions = Array.isArray(raw.conditions)
    ? raw.conditions.map(sanitizeCondition).filter(Boolean).slice(0, MAX_CONDITIONS)
    : []
  // 声明了条件却一条都无法识别 → 整条规则不合法。
  // 若退化成“无条件”，一次误存就把“工具触发”变成“每步注入”，属语义反转
  // （2026-11-15 用户实测：把条件切成工具/关键字触发后规则自动变无条件）。
  if (Array.isArray(raw.conditions) && raw.conditions.length > 0 && conditions.length === 0) return null
  const text = str(raw.action && raw.action.text, MAX_TEXT_LENGTH)
  if (!text.trim()) return null

  return {
    id: str(raw.id, 60) || fallbackRuleId(raw, index),
    name: str(raw.name, 60) || `规则 ${index + 1}`,
    enabled: raw.enabled !== false,
    scope: sanitizeScope(raw.scope),
    match: MATCH_MODES.includes(raw.match) ? raw.match : 'all',
    conditions,
    action: {
      text,
      once: raw.action.once === true,
      cooldownTurns: Math.max(0, Math.round(num(raw.action.cooldownTurns))),
    },
  }
}

/** 合并 patch 配置与默认值，并对规则表做完整校验。 */
export function resolveOptions (raw) {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    throw new TypeError(`${'dsh-conditional-rules'}: config must be a mapping`)
  }
  const source = raw || {}
  return {
    enabled: source.enabled !== false,
    version: DEFAULTS.version,
    rules: sanitizeRules(source.rules),
  }
}

export function sanitizeRules (raw) {
  if (!Array.isArray(raw)) return []
  return raw.map(sanitizeRule).filter(Boolean).slice(0, MAX_RULES)
}

/**
 * 严格校验设置页 / 外部提交的整张规则表：任何一条规则或条件无效都返回错误说明，不做静默丢弃。
 * 与 sanitizeRules 的分工：sanitizeRules 用于加载设置文件与预览（宽容）；本函数用于 /set（拒绝）。
 * @returns {string|null} 错误文案；null 表示全部合法
 */
export function validateRules (raw) {
  if (!Array.isArray(raw)) return 'rules 必须是数组'
  if (raw.length > MAX_RULES) return `规则最多 ${MAX_RULES} 条（收到 ${raw.length} 条）`
  const ids = new Set()
  for (let i = 0; i < raw.length; i++) {
    const rule = raw[i]
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return `第 ${i + 1} 条规则不是对象`
    if (rule.conditions !== undefined && !Array.isArray(rule.conditions)) {
      return `第 ${i + 1} 条规则的 conditions 必须是数组`
    }
    const conditions = Array.isArray(rule.conditions) ? rule.conditions : []
    if (conditions.length > MAX_CONDITIONS) {
      return `第 ${i + 1} 条规则最多 ${MAX_CONDITIONS} 个条件（收到 ${conditions.length} 个）`
    }
    for (let j = 0; j < conditions.length; j++) {
      const cond = conditions[j]
      // sanitize 对纯空白不 trim（保留成永不命中的条件）；提交侧按客户端同一口径拦住
      const blank = cond && typeof cond === 'object' && (
        (cond.type === 'tool' && !str(cond.name, 120).trim()) ||
        (cond.type === 'keyword' && !str(cond.pattern, 200).trim())
      )
      if (sanitizeCondition(cond) === null || blank) {
        return `第 ${i + 1} 条规则的第 ${j + 1} 个条件无效（检查正则语法，或关键词/工具名是否填写）`
      }
    }
    const text = str(rule.action && rule.action.text, MAX_TEXT_LENGTH)
    if (!text.trim()) return `第 ${i + 1} 条规则缺少注入内容`
    if (sanitizeRule(rule, i) === null) return `第 ${i + 1} 条规则无效`
    if (rule.scope !== undefined) {
      if (!rule.scope || typeof rule.scope !== 'object' || Array.isArray(rule.scope)) {
        return `第 ${i + 1} 条规则的 scope 必须是对象`
      }
      if (!SCOPE_TYPES.includes(rule.scope.type)) {
        return `第 ${i + 1} 条规则的 scope.type 无效（应为 ${SCOPE_TYPES.join(' / ')}）`
      }
      if (rule.scope.type !== 'global' && !str(rule.scope.value, 400).trim()) {
        return `第 ${i + 1} 条规则的 scope.value 不能为空（${rule.scope.type} 作用域）`
      }
    }
    if (rule.match !== undefined && !MATCH_MODES.includes(rule.match)) {
      return `第 ${i + 1} 条规则的 match 无效（应为 ${MATCH_MODES.join(' / ')}）`
    }
    const id = str(rule.id, 60)
    if (id) {
      if (ids.has(id)) return `第 ${i + 1} 条规则的 id 与前面规则重复`
      ids.add(id)
    }
  }
  return null
}

/**
 * 就地合并一次 patch 到当前设置。
 * 只支持两条：`enabled` 与 `rules`（后者整表覆盖）。设置页每次提交的都是整张表，
 * 不做“按 id 局部改一条”——那需要额外维护合并语义，收益不抵复杂度。
 */
export function sanitize (patch, current) {
  const next = { ...current }
  if (!patch || typeof patch !== 'object') return next
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (Array.isArray(patch.rules)) next.rules = sanitizeRules(patch.rules)
  return next
}
