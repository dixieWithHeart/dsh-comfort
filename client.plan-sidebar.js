/* global window */
// dsh-comfort 的包内动态 chunk：计划侧栏自动打开守卫。
//
// 宿主 `@deepseek-ai/dsh-client-ui-plan` 在待审计划出现后会自动调用
// `sidebarRight.openResource(dsh-resource://plan/... 或 plan-review/...)`。
// 设置 `planSuppressSidebarOpen=true` 时，本 chunk 只拦截“非用户点击触发”的
// 计划资源打开；手动点击计划卡片或“查看全文”仍原样放行。
// 默认关闭（false）= 完全不改变宿主行为。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.plan-sidebar.js',
  factory: () => {
    const LOG = '[dsh-comfort:plan-sidebar]'

    /** 只匹配计划与计划评审预览两类资源地址。 */
    function isPlanResourceAddress (address) {
      return typeof address === 'string'
        && (address.startsWith('dsh-resource://plan/') || address.startsWith('dsh-resource://plan-review/'))
    }

    /**
     * @param {object} ctx - 宿主客户端上下文
     * @param {{ setting: Function }} deps - 主模块传入的设置读取函数
     * @returns {() => void} disposer
     */
    function mount (ctx, deps) {
      const setting = deps && typeof deps.setting === 'function' ? deps.setting : () => false
      if (typeof ctx.inject !== 'function') return () => {}
      let disposed = false
      let cleanup = null

      ctx.inject(['sidebarRight'], (child) => {
        if (disposed) return undefined
        const sidebar = child.sidebarRight || (typeof child.get === 'function' ? child.get('sidebarRight') : undefined)
        if (!sidebar || typeof sidebar.openResource !== 'function') return undefined
        const original = sidebar.openResource
        let userInitiated = false
        const markUserInitiated = () => {
          userInitiated = true
          Promise.resolve().then(() => { userInitiated = false })
        }
        const listen = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        if (listen) window.addEventListener('click', markUserInitiated, true)
        const wrapped = function (address, options) {
          try {
            if (setting('planSuppressSidebarOpen', false) === true && !userInitiated && isPlanResourceAddress(address)) {
              return undefined
            }
          } catch { /* 设置读取失败时按未开启处理，不阻断宿主 */ }
          return original.call(this, address, options)
        }
        let installed = false
        try {
          sidebar.openResource = wrapped
          installed = sidebar.openResource === wrapped
        } catch (error) {
          console.warn(LOG, 'install failed:', error)
        }
        if (!installed) {
          if (listen) window.removeEventListener('click', markUserInitiated, true)
          console.warn(LOG, 'sidebarRight.openResource is not writable; auto-open guard skipped')
          return undefined
        }
        const uninstall = () => {
          if (listen) window.removeEventListener('click', markUserInitiated, true)
          try {
            if (sidebar.openResource === wrapped) sidebar.openResource = original
          } catch (error) {
            console.warn(LOG, 'restore failed:', error)
          }
        }
        cleanup = uninstall
        return () => {
          const fn = cleanup
          cleanup = null
          if (typeof fn === 'function') fn()
        }
      })

      return () => {
        disposed = true
        const fn = cleanup
        cleanup = null
        if (typeof fn === 'function') fn()
      }
    }

    return { mount, isPlanResourceAddress }
  },
})
