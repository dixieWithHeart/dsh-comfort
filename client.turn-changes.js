/* global fetch */
// dsh-comfort 的包内动态 chunk：历史轮改动文件列表。
//
// 宿主 `workspaceChanges` 只把改动摘要存在内存，会话关闭或 DSH 重启后旧轮次的
// `/api/changes.summary` 返回 404，宿主的改动卡就空了。这个 chunk 在
// `conversation.chat.turnTail` 挂一个补偿组件：
//   1. 先探测宿主摘要；宿主能提供时不渲染，避免两张卡；
//   2. 宿主缺失时读取插件持久化的文件列表（`/api/dsh-comfort/changes`）；
//   3. 只渲染文件行，diff 留给后续版本。
//
// 约定同 client.find.js：只导出 mount，所有注册在 mount 内完成并返回 disposer。

window.__ModuleLoader__.load({
  id: 'dsh-comfort',
  chunk: 'client.turn-changes.js',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const API = '/api/dsh-comfort'
    const LOG = '[dsh-comfort:changes]'
    const NS = 'comfort'

    /** 插件路由结果缓存：滚动回同一轮时不重复请求。 */
    const cache = new Map()

    const S = {
      root: {
        marginTop: 8,
        border: '1px solid var(--dsw-alias-border-secondary, rgba(128, 128, 128, 0.25))',
        borderRadius: 8,
        padding: '6px 8px',
        fontSize: 12,
        background: 'var(--dsw-alias-bg-secondary, transparent)',
      },
      title: {
        color: 'var(--dsw-alias-text-secondary, #666)',
        marginBottom: 4,
      },
      row: {
        display: 'flex',
        width: '100%',
        gap: 8,
        alignItems: 'center',
        border: 0,
        background: 'transparent',
        padding: '2px 0',
        cursor: 'pointer',
        color: 'var(--dsw-alias-text-primary, inherit)',
        textAlign: 'left',
        font: 'inherit',
      },
      name: {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        flex: 1,
      },
      count: {
        color: 'var(--dsw-alias-text-secondary, #666)',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      },
    }

    function sessionIdOf (props) {
      if (typeof props.sessionId === 'string' && props.sessionId !== '') return props.sessionId
      if (typeof props.useSession === 'function') {
        return props.useSession((snapshot) => (
          snapshot && typeof snapshot.sessionId === 'string' ? snapshot.sessionId : null
        ))
      }
      return null
    }

    /** 宿主摘要可用时返回 true；404 / 网络失败都视为不可用。 */
    async function hostHasSummary (sessionId, seq) {
      try {
        const response = await fetch(
          `/api/changes.summary?sessionId=${encodeURIComponent(sessionId)}&seq=${seq}`,
          { cache: 'no-store' },
        )
        return response.ok
      } catch {
        return false
      }
    }

    async function loadEntry (sessionId, seq) {
      const key = `${sessionId}:${seq}`
      if (cache.has(key)) return cache.get(key)
      try {
        const response = await fetch(
          `${API}/changes?sessionId=${encodeURIComponent(sessionId)}&seq=${seq}`,
          { cache: 'no-store' },
        )
        if (!response.ok) {
          cache.set(key, null)
          return null
        }
        const data = await response.json()
        const entry = data && data.ok && Array.isArray(data.files) && data.files.length > 0 ? data : null
        cache.set(key, entry)
        return entry
      } catch (error) {
        console.warn(LOG, 'load failed', error)
        return null
      }
    }

    function TurnChangesTail (props) {
      const sessionId = sessionIdOf(props)
      const seq = props.seq
      const turn = props.turn
      const [entry, setEntry] = useState(null)
      const [hostOwns, setHostOwns] = useState(true)

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '' || !Number.isInteger(seq)) return undefined
        let alive = true
        setEntry(null)
        setHostOwns(true)
        ;(async () => {
          if (await hostHasSummary(sessionId, seq)) return
          const loaded = await loadEntry(sessionId, seq)
          if (!alive || loaded === null) return
          setHostOwns(false)
          setEntry(loaded)
        })()
        return () => { alive = false }
      }, [sessionId, seq])

      if (hostOwns || entry === null || !Array.isArray(entry.files) || entry.files.length === 0) return null
      const title = typeof props.t === 'function'
        ? props.t('turnChanges.title', { count: entry.files.length })
        : `本轮改动 ${entry.files.length} 个文件`
      return h('div', { style: S.root, 'data-comfort-turn-changes': '', 'data-turn': turn }, [
        h('div', { key: 'title', style: S.title }, title),
        ...entry.files.map((file, index) => h('button', {
          key: `${file.path}:${index}`,
          type: 'button',
          style: S.row,
          title: file.path,
          onClick: () => {
            if (typeof props.openFile === 'function') props.openFile(file.path)
          },
        }, [
          h('span', { key: 'name', style: S.name }, file.display || file.path),
          h('span', { key: 'count', style: S.count }, `+${file.added} -${file.deleted}`),
        ])),
      ])
    }

    /**
     * @param {object} ctx - 宿主客户端上下文
     * @param {{ t: Function }} deps - 主模块传入的翻译函数
     * @returns {() => void} disposer
     */
    function mount (ctx, deps) {
      const t = deps && typeof deps.t === 'function' ? deps.t : (key) => key
      const Tail = (props) => h(TurnChangesTail, { ...props, t })
      if (!ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
        return () => {}
      }
      return ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        {
          name: 'conversation.chat.turnTail',
          id: 'dsh-comfort-turn-changes',
          order: 91,
          locale: NS,
          label: () => t('turnChanges.aria'),
        },
        Tail,
      ))
    }

    return { mount }
  },
})
