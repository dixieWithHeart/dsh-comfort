/**
 * 插件的全部常量与默认值。
 *
 * 三个键就是当前全部配置契约：设置页、路由、客户端开关三处都从这里取，
 * 新增功能时先加一个布尔键，再加一条功能元数据。
 */

export const VERSION = '0.8.0'

/** 用户设置的落盘文件名（在 $DSH_HOME 下）。 */
export const SETTINGS_FILENAME = 'dsh-comfort.json'

/** POST /set 的请求体上限，防手滑提交大对象。 */
export const MAX_BODY_BYTES = 16384

/** 启动默认值。Host 行（cordis.patch.yml）的 config 会覆盖它。 */
export const DEFAULTS = {
  enabled: true,
  openNative: true,
  findEnabled: true,
  rewindEnabled: true,
  rewindRestoreFiles: false,
}

/**
 * 功能注册表（宿主侧只用到 id 与配置键）。
 * 客户端内联同一份元数据；漂移由 tools/smoke-test.mjs 的 id 集合断言守住。
 *
 * 2026-11-28 收敛：present 与改动卡统一为「左键宿主预览/审阅、右键默认应用」，
 * 原来的 `contextMenuOpen` 并入 `openNative`；`rewindReask` 与 `modifierPreview`
 * 随交互调整停用。
 */
export const FEATURES = [
  { id: 'open-native', settingsKey: 'openNative' },
  { id: 'find', settingsKey: 'findEnabled' },
  { id: 'rewind', settingsKey: 'rewindEnabled' },
  { id: 'rewind-restore', settingsKey: 'rewindRestoreFiles' },
]

/**
 * 每个功能此刻是否生效。
 * 总开关与功能开关是「与」关系：关掉总开关时全部停用，但设置页仍可打开。
 * @param {{ enabled: boolean, openNative: boolean, findEnabled: boolean, rewindEnabled: boolean, rewindRestoreFiles: boolean }} settings
 * @returns {Record<string, boolean>}
 */
export function featureState (settings) {
  const out = {}
  for (const feature of FEATURES) {
    out[feature.id] = Boolean(settings.enabled && settings[feature.settingsKey])
  }
  return out
}
