/**
 * 插件版本单一来源。
 * 升版时同步改 package.json 与本文件；主入口与 notify / title / conditional 模块都从这里读，
 * 不再各自保留 VERSION 常量（publish-precheck 的 version.sync 会核对这里与 package.json）。
 */
export const VERSION = '0.32.0'
