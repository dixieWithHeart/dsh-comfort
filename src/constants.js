/**
 * 插件的全部常量与默认值（含并入的 LLM 段）。
 *
 * DEFAULTS / NUMBER_LIMITS / STRING_LIMITS / STRING_CHOICES 定义配置契约：
 * 设置页、路由、客户端开关三处都从这里取，新增功能时先加配置键，再加功能元数据。
 * LLM 段的默认值与范围来自 `./llm/constants.js`（原 `dsh-comfort-by-llm` 插件）。
 */

import {
  DEFAULTS as LLM_DEFAULTS,
  NUMBER_LIMITS as LLM_NUMBER_LIMITS,
  STRING_LIMITS as LLM_STRING_LIMITS,
  STRING_CHOICES as LLM_STRING_CHOICES,
} from './llm/constants.js'
import { PLAN_PROMPT_MAX_CHARS } from './plan-prompt.js'
import { DEFAULTS as NOTIFY_OPTIONS, settingsFromOptions as notifySettingsFromOptions } from './notify/host.js'
import { DEFAULTS as TITLE_DEFAULTS } from './title/constants.js'
import { DEFAULTS as CONDITIONAL_DEFAULTS } from './conditional/constants.js'
import { resolveOptions as resolveDoomLoopOptions } from './doom-loop/settings.js'

export { VERSION } from './version.js'

/** 用户设置的落盘文件名（在 $DSH_HOME 下）。 */
export const SETTINGS_FILENAME = 'dsh-comfort.json'

/** POST /set 的请求体上限：需容纳 3 条提示词（每条上限 8000 字符）与满批压缩摘要。 */
export const MAX_BODY_BYTES = 524288

/** 白名单默认：临时故障（宿主自带重试耗尽后仍失败时兜底续跑）。 */
export const CONTINUE_WHITELIST_DEFAULT = 'TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED'

/** 黑名单默认：已知终态 / 可疑错误，默认不续跑；可手动从名单移除后放开。 */
export const CONTINUE_BLACKLIST_DEFAULT = 'QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR'

/** 基础功能启动默认值。Host 行（cordis.patch.yml）的 config 会覆盖它。 */
const BASE_DEFAULTS = {
  enabled: true,
  openNative: true,
  /** 历史轮改动文件：旧回合改动卡的持久补显（只控制显示，已落盘记录保留）。 */
  turnChangesEnabled: true,
  /** 自动进入计划模式：personal preset 的 plan-auto-enter 子入口是否注册 enter_plan_mode 工具。 */
  planAutoEnterEnabled: true,
  /** 计划模式提示词：空串 = 内置默认（保守短触发规则，只控制自动进入频率与例外）。 */
  planAutoEnterPrompt: '',
  /** 不自动在侧边栏打开计划：客户端行为，默认关闭 = 保持宿主原逻辑。 */
  planSuppressSidebarOpen: false,
  findEnabled: true,
  findList: true,
  findListLimit: 100,
  findContextChars: 50,
  rewindEnabled: true,
  rewindConfirm: true,
  rewindRestoreFiles: false,
  rewindMaxFileMB: 16,
  autoOrderWorkspaces: true,
  /** 只在回合结束时触发排序；关闭时用户消息与回合结束都会触发，用户消息始终更新排序权重。 */
  autoOrderTurnEndOnly: false,
  /** 鼠标位于侧栏工作区 / 会话列表时暂停排序，离开后重新调度。 */
  autoOrderPauseOnHover: true,
  /** 中断继续：回合因临时故障结束时按白/黑名单判定自动补发 continue。 */
  continueEnabled: true,
  continueMaxRetries: 20,
  /** 名单模式：whitelist 只续跑白名单命中；blacklist 排除硬性不可恢复错误与黑名单命中后都续跑。 */
  continueFilterMode: 'whitelist',
  /** 白名单错误码 / 场景：逗号或换行分隔；空表示不续跑任何错误。 */
  continueWhitelist: CONTINUE_WHITELIST_DEFAULT,
  /** 黑名单错误码 / 场景：逗号或换行分隔；仅 blacklist 模式生效。 */
  continueBlacklist: CONTINUE_BLACKLIST_DEFAULT,
  /** 输出被长度上限截断（max-tokens）时是否也续跑。 */
  continueMaxTokens: true,
  /** 续跑时发送的文本；只作 patch 覆盖，不在设置页显示。 */
  continueMessage: 'continue',
}

/** 提示音（原 dsh-notify-chime）在统一设置里的默认值：只含设置页可见字段。 */
const NOTIFY_DEFAULTS = notifySettingsFromOptions(NOTIFY_OPTIONS)

/** 合并默认值：基础功能 + LLM 体验优化 + 并入的提示音 / 会话标题 / 条件规则。 */
export const DEFAULTS = {
  ...BASE_DEFAULTS,
  ...LLM_DEFAULTS,
  notify: NOTIFY_DEFAULTS,
  title: { ...TITLE_DEFAULTS },
  conditional: { ...CONDITIONAL_DEFAULTS },
  doomLoop: resolveDoomLoopOptions({}),
}

/**
 * 数值型配置的合法范围。设置页滑条与后端校验共用同一份，
 * 避免出现“页面能滑到 300，服务端却拒绝”的错位。
 */
const BASE_NUMBER_LIMITS = {
  rewindMaxFileMB: { min: 1, max: 256 },
  findListLimit: { min: 20, max: 500 },
  findContextChars: { min: 20, max: 200 },
  continueMaxRetries: { min: 1, max: 100 },
}

export const NUMBER_LIMITS = {
  ...BASE_NUMBER_LIMITS,
  ...LLM_NUMBER_LIMITS,
}

/** 字符串型配置的长度上限；与数字键一样，缺上限会在模块加载时报错。 */
const BASE_STRING_LIMITS = {
  continueFilterMode: 16,
  continueWhitelist: 2000,
  continueBlacklist: 2000,
  continueMessage: 200,
  planAutoEnterPrompt: PLAN_PROMPT_MAX_CHARS,
}

export const STRING_LIMITS = {
  ...BASE_STRING_LIMITS,
  ...LLM_STRING_LIMITS,
}

/** 字符串枚举键：只接受列出的取值；其余由 sanitize 丢弃、resolveOptions 拒绝。 */
const BASE_STRING_CHOICES = {
  continueFilterMode: ['whitelist', 'blacklist'],
}

export const STRING_CHOICES = {
  ...BASE_STRING_CHOICES,
  ...LLM_STRING_CHOICES,
}

/**
 * 功能注册表（宿主侧只用到 id 与配置键）。
 * 客户端内联同一份元数据；漂移由 tools/smoke-test.mjs 的 id 集合断言守住。
 *
 * 2026-11-28 收敛：present 与改动卡统一为“左键宿主预览/审阅、右键默认应用”，
 * 原来的 `contextMenuOpen` 并入 `openNative`；`rewindReask` 与 `modifierPreview`
 * 随交互调整停用。
 */
export const FEATURES = [
  { id: 'open-native', settingsKey: 'openNative' },
  { id: 'turn-changes', settingsKey: 'turnChangesEnabled' },
  { id: 'plan-auto-enter', settingsKey: 'planAutoEnterEnabled' },
  { id: 'find', settingsKey: 'findEnabled' },
  { id: 'rewind', settingsKey: 'rewindEnabled' },
  { id: 'rewind-restore', settingsKey: 'rewindRestoreFiles' },
  { id: 'workspace-order', settingsKey: 'autoOrderWorkspaces' },
  { id: 'interrupt-continue', settingsKey: 'continueEnabled' },
]

/**
 * 每个功能此刻是否生效。
 * 总开关与功能开关是“与”关系：关掉总开关时全部停用，但设置页仍可打开。
 * @param {{ enabled: boolean, openNative: boolean, turnChangesEnabled: boolean, planAutoEnterEnabled: boolean, findEnabled: boolean, rewindEnabled: boolean, rewindRestoreFiles: boolean, autoOrderWorkspaces: boolean, continueEnabled: boolean }} settings
 * @returns {Record<string, boolean>}
 */
export function featureState (settings) {
  const out = {}
  for (const feature of FEATURES) {
    out[feature.id] = Boolean(settings.enabled && settings[feature.settingsKey])
  }
  return out
}
