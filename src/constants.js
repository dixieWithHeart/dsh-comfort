/**
 * 插件的全部常量与默认值。
 *
 * DEFAULTS / NUMBER_LIMITS / STRING_LIMITS / STRING_CHOICES 定义配置契约：
 * 设置页、路由、客户端开关三处都从这里取，新增功能时先加配置键，再加功能元数据。
 */

export const VERSION = '0.23.2'

/** 用户设置的落盘文件名（在 $DSH_HOME 下）。 */
export const SETTINGS_FILENAME = 'dsh-comfort.json'

/** POST /set 的请求体上限，防手滑提交大对象。 */
export const MAX_BODY_BYTES = 16384

/** 白名单默认：临时故障（宿主自带重试耗尽后仍失败时兜底续跑）。 */
export const CONTINUE_WHITELIST_DEFAULT = 'TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED'

/** 黑名单默认：已知终态 / 可疑错误，默认不续跑；可手动从名单移除后放开。 */
export const CONTINUE_BLACKLIST_DEFAULT = 'QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR'

/** 启动默认值。Host 行（cordis.patch.yml）的 config 会覆盖它。 */
export const DEFAULTS = {
  enabled: true,
  openNative: true,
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

/**
 * 数值型配置的合法范围。设置页滑条与后端校验共用同一份，
 * 避免出现“页面能滑到 300，服务端却拒绝”的错位。
 */
export const NUMBER_LIMITS = {
  rewindMaxFileMB: { min: 1, max: 256 },
  findListLimit: { min: 20, max: 500 },
  findContextChars: { min: 20, max: 200 },
  continueMaxRetries: { min: 1, max: 100 },
}

/** 字符串型配置的长度上限；与数字键一样，缺上限会在模块加载时报错。 */
export const STRING_LIMITS = {
  continueFilterMode: 16,
  continueWhitelist: 2000,
  continueBlacklist: 2000,
  continueMessage: 200,
}

/** 字符串枚举键：只接受列出的取值；其余由 sanitize 丢弃、resolveOptions 拒绝。 */
export const STRING_CHOICES = {
  continueFilterMode: ['whitelist', 'blacklist'],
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
  { id: 'find', settingsKey: 'findEnabled' },
  { id: 'rewind', settingsKey: 'rewindEnabled' },
  { id: 'rewind-restore', settingsKey: 'rewindRestoreFiles' },
  { id: 'workspace-order', settingsKey: 'autoOrderWorkspaces' },
  { id: 'interrupt-continue', settingsKey: 'continueEnabled' },
]

/**
 * 每个功能此刻是否生效。
 * 总开关与功能开关是“与”关系：关掉总开关时全部停用，但设置页仍可打开。
 * @param {{ enabled: boolean, openNative: boolean, findEnabled: boolean, rewindEnabled: boolean, rewindRestoreFiles: boolean, autoOrderWorkspaces: boolean, continueEnabled: boolean }} settings
 * @returns {Record<string, boolean>}
 */
export function featureState (settings) {
  const out = {}
  for (const feature of FEATURES) {
    out[feature.id] = Boolean(settings.enabled && settings[feature.settingsKey])
  }
  return out
}
