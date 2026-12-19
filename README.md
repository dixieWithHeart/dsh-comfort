# dsh-comfort · 多功能质量改善

把日常操作里最费手的事收进一个插件：**右键交付卡片或改动卡用系统默认程序打开**、**Ctrl+F 会话内查找**、**每条用户消息旁 ↶ 撤回**、**工作区自动排序**、**历史轮改动文件**、**回合中断后自动继续**。左键保留宿主自己的预览与审阅。

每个功能一张卡片、各自独立开关；关掉总开关只停动作，设置页仍可打开。

## 安装

```sh
dsh plugin --profile desktop add dsh-comfort
```

或在插件管理里搜索 `dsh-comfort` 安装。装完刷新页面（`Ctrl+R`），设置 →“多功能质量改善”。

从源码目录安装（开发用，符号链接，改源码即生效）：

```js
// plugin_manager
{ action: 'install_bundle', target: '<仓库绝对路径>/plugins/dsh-comfort' }
```

## 功能

| 功能 | 默认 | 行为 |
| --- | --- | --- |
| 默认应用打开 | 开 | 在 `present` 交付卡片或轮末改动卡上**右键** → 用系统默认程序打开原文件；**左键保留宿主自己的预览 / 审阅** |
| 会话内查找 | 开 | Ctrl+F 打开查找条，只搜当前会话消息流；带结果列表（角色 / 回合 / 上下文）、角色过滤、正则、大小写与全词开关；Enter 或 ↑↓ 跳转；命中在折叠块里会自动展开 |
| 会话撤回 | 开 | 每条用户消息右侧 ↶（复制按钮右边）：默认**点两次确认**后撤回该消息及其后的上下文（可在设置页关掉确认），原文回到输入框，被撤回的回合在界面上隐藏 |
| 撤回时恢复文件 | 关 | 只恢复该回合改过的文本文件；二进制与 shell 直写不覆盖。默认关，误恢复会覆盖你后来的修改 |
| 工作区自动排序 | 开 | 按最近一次对话时间排列左侧工作区；宿主 `workspaces.insertBefore` 持久化，刷新与重启保持。鼠标停在侧栏列表上时暂停（可关）；可切换为只在回合结束时排序 |
| 工作区不自动排序 | — | 项目右键菜单“不自动排序”：该项目固定在最前并停止参与按时间的排序；再点“恢复自动排序”放回自动排序 |
| 历史轮改动文件 | 开 | 宿主摘要只在内存；DSH 重启或会话重开后，旧轮次的改动卡仍能列出文件名与增删行数，点击打开 |
| 中断继续 | 开 | 回合因临时故障（超时 / 限流 / 服务器错误 / 网络错误 / 空响应 / 流提前结束）中断后自动补发 `continue`；默认白名单，可切黑名单；余额或配额不足等终态默认不续跑；同一会话连续失败上限默认 20 次，成功或手动发消息后重置 |

### 中断继续

回合因可重试错误结束时，插件等一会儿向该会话补发一条 `continue`，让长任务在临时故障后自己接着跑。错误识别直接使用 DSH 的 `LlmFailure.code`（含 `cause` 链）与 `turn/end` 的 `reason`，不靠解析错误文案；常见错误在设置页提示与“最近一次续跑”里显示 DSH 同款中文标签（如 `超时（TIMEOUT）`、`请求限流（RATE_LIMIT）`）。

DSH 自带的 `dsh-llm-retry` 已在回合内重试 `EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`（默认最多 5 次）；本插件是这些重试耗尽、回合真正结束后的回合级兜底。

| 情形 | 行为 |
| --- | --- |
| 名单模式 | 默认 `whitelist`（白名单）：只续跑名单里命中的错误；设置页可切 `blacklist`（黑名单） |
| 默认白名单 | `TIMEOUT` 超时、`RATE_LIMIT` 请求限流、`SERVER` 服务器错误、`TRANSPORT` 网络错误、`EMPTY_RESPONSE` 空响应、`STREAM_CLOSED` 流提前结束 |
| 余额 / 配额不足 | `QUOTA` 配额已用尽、`ACCOUNT_QUOTA` 账户余额或配额不足属于终态错误，默认不续跑；可在白名单模式手动加入，或在黑名单模式从默认黑名单移除 |
| 黑名单模式 | 名单外且不属于“永不续跑”的错误都续跑；默认黑名单 `QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR` |
| 永不续跑 | 鉴权、凭据、配置、上下文、请求无效、中止等不可恢复错误在两种模式下都跳过，例如 `AUTH`、`INVALID_CREDENTIAL`、`MISSING_CREDENTIAL`、`CONTEXT_WINDOW_EXCEEDED`、`INVALID_REQUEST`、`ABORTED`；名单与 DSH 0.3.0-rc.4 的 `LLM_FAILURE_CODES` 对齐（除可重试 / 可配置码外的 42 个码） |
| 名单匹配 | 逗号或换行分隔，最多 50 项、每项 100 字符；先按错误 `code`（含 `cause` 链）不区分大小写精确匹配，再对整棵错误对象的文本做包含匹配 |
| 输出截断 | `continueMaxTokens`（默认开）；`max-tokens` 回合也续跑，关掉后按正常完成处理 |
| 延迟 | 慢速指数退避：`RATE_LIMIT`、`QUOTA`、`ACCOUNT_QUOTA`、`TIMEOUT`、`SERVER`、`TRANSPORT`、`STREAM_CLOSED`，2s → 4s → 8s → 16s → 30s 封顶，另加 0–20% 抖动；`EMPTY_RESPONSE`、`max-tokens` 与其他错误 1–2 秒 |
| 计数 | 每个会话独立；成功回合重置该会话，用户手动发消息重置全部会话并取消待发 continue |
| 上限 | 连续失败达到 `continueMaxRetries`（默认 20，1–100）后停止，等下一回合成功或用户消息重置 |
| 发送前复查 | 延迟窗口内关掉开关则取消发送并回退计数；找不到 agent 或 `followup` 抛错也回退计数 |

注入消息带随机 `id`、`role: 'user'` 与 `source.kind: 'plugin:dsh-comfort'`，满足 v4 会话加载校验；同一条消息也用来与用户手动消息区分。设置页“中断继续”卡片显示当前名单模式（白名单 / 黑名单切换）、当前模式名单文本框、当前最高连续失败计数与最近一次续跑（时间、第几次、结果与中文错误标签，只存内存）。

逻辑移植自 [dsh-auto-continue](https://github.com/spix18/dsh-auto-continue) 0.4.7（MIT）。旧插件 `dsh-auto-continue` 需禁用或卸载，否则两个插件会在同一回合各发一条 `continue`。

### 历史轮改动文件

宿主的改动摘要只存在内存：会话关闭或 DSH 重启后，旧轮次的 `/api/changes.summary` 返回 404，改动卡就空了。插件在每轮 `workspace/changes` 后抓一份文件列表，存到 `~/.dsh/dsh-comfort-changes.json`；历史轮在宿主卡片缺失时补一份简表，外观与宿主原生改动卡一致（头部图标 + “已编辑 N 个文件” + 增删统计、前 4 行折叠、“全部 N 个文件 / 收起”按钮），单文件轮用单文件布局。宿主卡片能显示时不重复渲染。简表只列文件名与增删行数，没有 diff，也没有 hover 差异预览；点击文件打开侧边栏文件预览，右键用默认应用打开。

### 工作区不自动排序

在左侧工作区标题的右键菜单里（“重命名”上方）选“不自动排序”，该项目固定在最前并停止参与按时间的排序；菜单项会随状态变成“恢复自动排序”。

它不是位置锁定：拖动仍然生效，但下一次互动触发重排时会被放回最前。清单存在 `~/.dsh/dsh-comfort-workspaces.json`，与设置文件分开；组内按标记先后排列，最近标记的排在后面。被标记的项目会显示一枚 14px 实心图钉并把标题加粗，与普通项目区分。

查找条是包内动态 chunk（`client.find.js`），由主模块 `require.async` 加载；加载失败只影响查找，不影响其他功能。

### 撤回用法

| 操作 | 行为 |
| --- | --- |
| 第一次点 ↶ | 按钮变成“确认撤回”，tooltip 显示“撤回这条及之后 N 条”；3 秒内不点自动恢复 |
| 再点一次 | 执行撤回：该消息及之后的回合从界面隐藏，原文回到输入框 |
| 点别处 / 等 3 秒 | 取消，不撤回 |
| 恢复文件的结果 | 打开“撤回时恢复文件”后，撤回成功会在输入框上方提示“已恢复 N 个文件（跳过 M 个）”，3 秒后自动消失 |
| 新消息的按钮 | 发送后约 1 秒内出现；宿主还没把该消息写进会话日志时，最迟在本回合结束时补齐 |

撤回后原消息里的**图片与文件**会一起回到输入框：图片走宿主的会话附件通道（`remote.session.attachment`）回读，文件走插件路由（宿主 `attachments.readFileStream`）。单个附件读不到时只跳过它，文本与其余附件照常回填。

按钮外观与复制按钮同款（克隆宿主动作按钮的类名），hover 背景、尺寸、圆角一致。撤回按钮位于每条用户消息动作行的最右侧。

### 查找用法

| 操作 | 键 / 控件 |
| --- | --- |
| 打开 / 关闭 | Ctrl+F 切换（macOS：Cmd+F）；仅会话页接管，设置页等保持原生行为 |
| 切换正则模式 | 查找条上的 `.*` 按钮（状态记在 localStorage） |
| 下一个 / 上一个 | Enter / Shift+Enter，或 F3 / Shift+F3，或 ↑ / ↓ |
| 在结果列表里移动 | 点击任意一条直接跳过去；↑↓ 移动时列表会跟随滚动 |
| 角色过滤 | 过滤行的“全部 / 用户 / 助手 / 思考 / 工具”；改的是**搜索范围**，会重新扫描 |
| 区分大小写 | `Aa` 按钮；开启后字面量与正则都按原样匹配 |
| 全词匹配 | `词` 按钮；只认两侧不是字母数字的命中，中文不受影响 |
| 折叠块 | 跳到被折叠的命中时自动逐层展开，等动画落定再滚动 |
| 关闭 | Esc 或 × |

字面量模式默认不区分大小写。正则模式默认 `gi`，开启区分大小写后变 `g`，写错时查找条下方红字报错，不执行搜索。

### 查找结果列表

查找条下方列出命中（默认 100 条，设置页可调 20–500）。每条显示角色徽标、回合号，以及命中前后各若干字的上下文（默认 50，可调 20–200），命中词本身高亮。

- 超出列表上限时，末尾提示剩余数量；当前激活项若在列表之外，额外提示“当前第 N 条不在列表里”
- 列表是搜索时的快照：改查询、切过滤、切开关都会重建；改了设置里的条数或上下文长度，重新输入一次才生效
- 列表的开关、条数上限（20–500）与上下文长度（20–200）都在设置页的“会话内查找”卡片里
- 查找条宽度固定（`min(620px, 视口宽 − 32px)`）：上下文长短、计数位数、滚动条有无都不会让条变宽或左右移动
- 点击任意一条直接跳转；跳到折叠块里的命中仍会先逐层展开

折叠块只认宿主的可展开折叠（`hidden="until-found"`）：整轮过程、过程分组、思维链摘要行都属这一类。展开靠向块元素派发 `beforematch`，由宿主的 `useSearchableHidden` 完成；展开四层后仍被遮住就停止，红字提示“折叠块没有展开”，控制台打印 `[dsh-comfort:find] 跳转诊断`。

## 配置

设置页：设置 →“多功能质量改善”。总开关一张卡片，五个功能各一张卡片，**改动即时保存**，没有保存按钮。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关。关闭只停功能动作，设置页与路由照常可用 |
| `openNative` | `true` | 交付卡片与改动卡的右键默认应用打开（两处共用一个开关） |
| `findEnabled` | `true` | Ctrl+F 会话内查找 |
| `findList` | `true` | 查找条下方显示结果列表；关掉只保留计数与上下跳转 |
| `findListLimit` | `100` | 结果列表最多显示多少条（20–500）；超出仍可跳转 |
| `findContextChars` | `50` | 每条结果上下文前后各显示多少字（20–200） |
| `rewindEnabled` | `true` | 用户消息旁的 ↶ 撤回 |
| `rewindConfirm` | `true` | 撤回要点两次确认；关掉后一次点击直接执行 |
| `rewindRestoreFiles` | `false` | 撤回时恢复该回合改过的文本文件（撤回卡片内的子开关） |
| `rewindMaxFileMB` | `16` | 文件附件回填的单个文件上限（1–256 MB，设置页滑条）。超限的文件不读取、不回填 |
| `autoOrderWorkspaces` | `true` | 工作区按最近互动自动排序；开启期间手动拖拽顺序会被覆盖 |
| `autoOrderPauseOnHover` | `true` | 鼠标位于左侧工作区 / 会话列表时暂停排序；移开后 2 秒再排 |
| `autoOrderTurnEndOnly` | `false` | 只在回合结束时触发排序；关闭时用户消息与回合结束都会触发（用户消息始终更新排序权重） |
| `continueEnabled` | `true` | 中断继续：回合因可重试错误中断后自动补发 `continue` |
| `continueMaxRetries` | `20` | 同一会话连续失败上限（1–100），达到后停止续跑 |
| `continueFilterMode` | `whitelist` | 名单模式：`whitelist` 只续跑白名单命中；`blacklist` 续跑黑名单之外且非永不续跑的错误 |
| `continueWhitelist` | `TIMEOUT, RATE_LIMIT, SERVER, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED` | 白名单（逗号或换行分隔，≤2000 字符）；留空不续跑任何错误 |
| `continueBlacklist` | `QUOTA, ACCOUNT_QUOTA, UNKNOWN, PI_AI_ERROR` | 黑名单（仅 `blacklist` 模式生效，逗号或换行分隔，≤2000 字符） |
| `continueMaxTokens` | `true` | 输出被长度上限截断（`max-tokens`）时也续跑 |
| `continueMessage` | `continue` | 续跑发送的文本；只作 patch 覆盖，不在设置页显示 |

存储位置：`~/.dsh/dsh-comfort.json`。`cordis.patch.yml` 的 `config` 是启动默认值，设置页写入的文件优先。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/dsh-comfort/state` | `{ ok, version, settings, features, settingsPath, pinnedWorkspaces, continue }` |
| POST | `/api/dsh-comfort/set` | 只接受已知设置键（布尔 / 范围整数 / 限长字符串）；未知键与错类型被忽略 |
| POST | `/api/dsh-comfort/rewind` | `{ sessionId, seq }`；成功返回 `prompt` 与 `hiddenTurns`，失败带 `reason`（`not-live` / `turn-not-stopped` / `marker-rejected`） |
| GET | `/api/dsh-comfort/rewind/candidates?sessionId=` | 可撤回的用户消息（含 `turn`、`seq` 与 `messageId`） |
| GET | `/api/dsh-comfort/rewind/cuts?sessionId=` | 已撤回的回合与起始 seq |
| GET | `/api/dsh-comfort/rewind/file?sessionId=&seq=&index=` | 读回该消息引用的文件附件（base64）；只接受该消息自身的附件 |
| POST | `/api/dsh-comfort/workspace/pin` | `{ workspaceId, pinned }`；置顶或取消置顶工作区，并立即重排 |
| POST | `/api/dsh-comfort/workspace/hold` | `{ held, ttlMs? }`；侧栏悬停期间挂起自动排序，`held:false` 解除 |
| GET | `/api/dsh-comfort/changes?sessionId=&seq=&turn=` | 历史轮改动文件列表（插件持久化）；`seq` 为 `workspace/changes` 事件 seq，`turn` 为回合号（按 turn 取该轮最新一条，返回带 `seq`）；两者至少给一个；没有记录时 404 + `not-found` |

九条路由都带 `cache-control: no-store`，未捕获异常统一转 500。路由注册时显式声明 `auth: 'required'`，由宿主 WebServer 经 Connection 的 `webserver/authorize` 做来源与凭证准入（401 / 403 / 503 在进入 handler 之前拒绝）；入口 `guard` 只在旧宿主仍提供 `connection.requestRejection` 时兜底复查。`rewind/file` 只读该 `sessionId + seq` 消息里第 `index` 个文件附件，不接受任意 attachment id。

## 测试

```sh
node tools/smoke-test.mjs                                  # 结构契约与路由往返
node tools/test-rewind.mjs                                 # surface 计划与撤回执行
node tools/test-archive.mjs                                # 文件归档与恢复
node tools/test-workspace-order.mjs                        # 工作区排序与执行器
node tools/test-interrupt-continue.mjs                     # 中断继续：错误判定、计数、重置与消息契约
node ../../tools/test-client-render.mjs client.js          # 组件真渲染
node ../../tools/test-locale.mjs client.js                 # 中英字典一致
node ../../tools/check-plugin-contract.mjs                 # 插件契约
```

smoke-test 使用独立的临时 `DSH_HOME`，不会读写用户真实设置。

## 已知限制

- 历史轮改动卡复刻宿主原生外观（头部、前 4 行折叠、全部文件按钮），但只列文件名与增删行数，没有 diff / hover 差异预览；点击打开侧边栏预览，右键用默认应用打开。宿主摘要可用时由宿主卡片显示，插件不重复渲染。
- `present` 卡片只接管**卡片本体**的右键；卡片右下角的动作按钮放行，左键完全走宿主的侧栏预览。
- 改动卡只接管**文件行与单文件标题**的右键。多文件时卡片标题是“打开审阅”入口，没有单个路径，不接管。
- 左键：交付卡片进侧栏预览；宿主自己的改动卡打开 diff 审阅；插件补显的历史轮改动卡打开侧边栏文件预览（无 diff）。
- 识别依赖三处 DOM 特征：`[data-presented-file]`、`button[class*="cardPreview"]`、`[data-changed-files]` + `aria-describedby`。`cardPreview` 有退路（退回“第一个 title 是绝对路径的按钮”），另外两处没有——DSH 大版本改结构时可能失效。
- 改动卡路径来自隐藏的 `<span>`（宿主为无障碍关联而写），若宿主改成别的地方，右键会安静失效（不接管、不报错）。
- 查找只搜**当前已挂载到 DOM** 的文本：被虚拟化或分页掉的历史不计，滚动加载后需重新输入一次。
- 折叠内容分两类：宿主用 `hidden="until-found"` 遮住的可展开折叠块**纳入搜索**，跳到这类命中会自动展开；思维链折叠时正文不渲染，只能搜到可见的预览行，要搜全文先手动展开该行。普通 `hidden` 与 `aria-hidden` 的内容仍跳过。
- 高亮被流式输出或 React 重渲染擦掉后，点上一个 / 下一个会自动重扫一次再跳转；跳转只滚动消息流自己的容器，不会带动整个页面。
- 查找不搜输入框、编辑器与侧栏（把可编辑区域包 `<mark>` 会让编辑器丢字）。
- 查找期间不持续跟踪流式输出：正在生成的回合可能暂时没有高亮，重新输入即重扫。
- 查找条固定在窗口顶部居中（top 64px），窗口很窄时可能压住会话头部按钮。
- 正则固定 `gi`（不区分大小写、全局），不支持自定义 flags 与跨元素匹配；单个文本节点内匹配，跨标签的句式不会被拼起来。
- 命中上限 2000 处，超出后只高亮前 2000 处。
- 结果列表默认 100 条（可调 20–500）；更多时只提示剩余数量，用 ↑↓ 继续翻。列表是搜索快照，不随流式输出实时追加。
- 每条结果的上下文只取命中所在文本节点两侧（默认各 50 字，可调 20–200）；越过加粗、链接、代码等元素边界的内容不进入摘要。
- 文件最终由系统扩展名关联决定；打开成 WPS 还是 Office 与插件无关。
- 桌面端打开：DSH 0.3.0+ 走宿主 `remote.desktopFiles.open({ path })`；旧宿主退回 `session.openWorkspacePath`。
- 会话撤回：DSH 0.3.0+ 走 `conversation.chat.user-actions` 槽位按钮；旧宿主由 DOM 注入兜底，同一条消息只显示一枚 ↶。
- 撤回需要会话**在线**（`sessions` 服务）；`agents` 只在需要取消正在生成的回合时使用，空闲会话没有 agent 也能撤回。DSH 重启后旧会话不在线，不能再撤回；已撤回的隐藏记录仍从日志重算。
- 撤回会在日志里追加一条 marker，**不删除事件**；被撤回的内容仍能在轨迹里查到。
- 撤回正在生成的回合会先取消它，最多等 20 秒；超时返回 `turn-not-stopped`，日志不改。**撤回旧消息也会中断当前正在生成的回合**（surface 不能在流式中裁剪）。
- 撤回按钮只覆盖最近 100 条仍在上下文里的用户消息；更早的消息没有按钮。
- 刚发出的消息若还停留在宿主的待提交区（尚未进入回合容器），插件读不到它的回合号，按钮会在它进入正式消息流后出现；控制台会打印一次 `用户行暂时没有回合号` 的结构诊断。
- 问答卡片（`ask_user_question`）里的**回答**是 `tool/result`，不是用户消息，没有独立撤回入口；该入口已于 0.7.8 搁置。需要撤回整轮时，用**提问前那条用户消息**右侧的 ↶，会把输入、提问与回答一起撤回。
- 同一回合有多条用户消息（steering）时，撤回后按回合隐藏，会把该回合里未被撤回的早先消息一起藏起来。
- 原文回填走宿主的 `InputActions.setDraft`（session 作用域 slot 的标准 props），直接改 Lexical 编辑器状态，重渲染不会擦掉；该通道不可用时退回 DOM 写入，极端情况下需要手动粘贴。
- 附件回填靠模拟一次只含文件的粘贴事件（`DataTransfer` + `paste`），由宿主输入框自己的粘贴处理创建草稿附件。宿主改掉粘贴处理、校验 `isTrusted`，或该消息附件超过宿主上限（`maxImagesPerMessage` / `maxMessageImageBytes`）时，附件回不来，控制台会打 `附件回填失败`。
- 附件回填重新产生的是**草稿附件**：发送时会再走一次上传流程。附件按内容寻址存储不会多存一份，但这次上传会真实发生。
- 文件附件超过“单个文件上限”（默认 16 MB，可在设置页调）时跳过回填，输入框上方提示“已跳过 N 个过大的文件”；图片不受该上限约束，按宿主图片限制处理。
- 撤回失败会在输入框上方显示原因：会话已关闭、回合 20 秒内没停下、宿主拒绝撤回标记；未知原因显示原始错误。
- 工作区排序的“互动时间”取自运行期的 `user/message` / `turn/end`；DSH 重启后，在这些工作区产生新事件之前按工作区的最后变更时间兜底，顺序可能与重启前略有不同。
- 悬停暂停靠客户端监听 `[data-sidebar-list-area]`，并每 5 秒续一次 15 秒 TTL；页面崩溃或直接关闭后，最多 15 秒自动恢复排序。
- “只在回合结束时排序”开启后，用户消息仍会更新排序权重，只是不单独触发重排；关闭时两种事件都触发。
- 开启自动排序时，手动拖拽的顺序会在下一次互动后被覆盖；需要固定顺序时关闭该开关，已排好的顺序会保留。
- 工作区自动排序只调整**项目（工作区块）**的顺序，不改项目内的会话顺序。项目内会话由宿主负责：视图菜单选“最新”按会话更新时间排，选“手动”按你拖拽的顺序；插件不写会话级顺序。
- “不自动排序”只作用于项目：被标记的项目固定在最前，不参与按时间的排序，组内按标记先后排列；取消后回到按最近互动排序的位置。它不阻止拖拽——自动排序开着时，拖走会在下一次互动后回到最前；关着时不会自动回位。入口在项目标题的右键菜单里，不在设置页。
- 文件附件需要宿主提供 `attachments.readFileStream`（本地附件实现有）；图片需要 `remote.session.attachment`。两者都拿不到时只回填文本，不影响撤回本身。
- 文件恢复只恢复**文本**文件，且直接写 Node、不经过宿主 fs 服务；默认关闭。回合**新建**的文件不在归档里，撤回不会删除它们；被回合删除的文件会保留删除前内容，撤回时重建。
- 归档上限：单文件 2 MiB、每回合 200 文件、保留 100 回合；超出后只记原因，不存内容。
- 关闭“会话撤回”后再打开，需要刷新页面才会加载撤回 chunk；查找不受此限（查找 chunk 总是加载，关着时只是不接管按键）。
- 浏览器端界面无法脚本断言，装完需刷新页面目视确认。
- 中断继续要求会话仍有在线 agent；DSH 重启后的旧会话不续跑。
- 重试计数只存在内存，DSH 重启后归零。
- `aborted` 会重置该会话计数并取消待发；未命中白名单、命中黑名单或属于永不续跑的错误不续跑，计数保持。
- 最近一次续跑记录只存在内存，DSH 重启后清空。
- 与旧 `dsh-auto-continue` 同时启用会重复发送 continue，只保留一边。

## License

MIT

“中断继续”的检测与续跑逻辑移植自 dsh-auto-continue（MIT，Copyright (c) 2026 dsh-auto-continue-429 contributors），见 `src/interrupt-continue.js`。
