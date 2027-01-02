# dsh-comfort · 多功能质量改善

把日常操作里最费手的事收进一个插件：**右键交付卡片或改动卡用系统默认程序打开**、**每条用户消息旁的撤回按钮**、**工作区自动排序**、**历史轮改动文件**、**回合中断后自动继续**、**提示音与系统通知**、**会话标题规则**、**条件规则**、**推理死循环防护**，以及并入的 **LLM 体验优化**（推荐继续提示词、优化输入提示词、上下文自压缩）。左键保留宿主自己的预览与审阅。DSH 0.4 起宿主自带会话全文搜索，本插件的 Ctrl+F 当前会话查找已于 0.34.0 移除并归档。

设置页只有一个导航项（设置 →“多功能质量改善”），页头右侧是总开关。首页以两列卡片展示全部 13 项功能，按功能相近 / 联动分四组小标题，组内与组间按模块体量从大到小：“规则与注入”（条件规则 / 会话标题 / 自动进入计划模式）、“LLM 与上下文”（上下文自压缩 / 推荐继续提示词 / 优化输入提示词）、“对话与回合”（会话撤回 / 推理死循环防护 / 中断继续）、“界面与交互”（提示音 / 历史轮改动文件 / 工作区自动排序 / 右键打开原文件）；点击卡片进入对应详情页（共 12 个：条件规则 / 会话标题 / 计划模式 / 上下文自压缩 / LLM 辅助 / 会话撤回 / 推理死循环防护 / 中断继续 / 提示音 / 历史轮改动文件 / 工作区自动排序 / 右键打开原文件），详情页顶部“返回首页”回到卡片目录，不再显示标签栏。每个功能独立开关，关掉页头总开关只停动作，设置页仍可打开。原独立插件 `dsh-comfort-by-llm`、`dsh-notify-chime`、`dsh-session-title-rules`、`dsh-conditional-rules`、`dsh-doom-loop-guard` 已分别并入本插件并归档到 `plugins\_archive\`，无需再同时安装；会话内查找 chunk 归档在 `plugins\_archive\dsh-comfort-find\`。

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

## 兼容性

- `engines.dsh` 为 `>=0.2.2-rc.5`；DSH 0.4 的插件兼容性检查使用 `semver.satisfies(..., { includePrerelease: true })`，因此同时接受 0.3.x 与 `0.4.0-rc.1`。
- 0.34.0 已按 DSH `0.4.0-rc.1` 升级指南做静态适配：客户端对 `remote.session` / `remote.desktopFiles` / `remote.models` 采用 `remote:<name>`（0.4）与 `remote.<name>`（0.3）双键注入；不使用 0.4 已移除的 `agent/request-error`、`agentCarrier`、`agentLoop.create`、`@deepseek-ai/dsh-agent-tool-presentation`、`compactionRetries`、`remote.session.search` 等接口。
- 本机运行环境已于 2026-12-27 升级到 `0.4.0-rc.1`（用户目测无异常）；登录、旧设置与迁移、UI 槽位与内置搜索的逐项实机确认仍以用户验证为准。0.4 的 `compaction-basic` 阈值语义变化见项目知识库 `DSH0.4适配清单_2026-12-27.md`。
- 0.4 起宿主自带会话全文搜索；本插件原 Ctrl+F 当前会话查找已移除并归档在 `plugins\_archive\dsh-comfort-find\`。

## 功能

| 功能 | 默认 | 行为 |
| --- | --- | --- |
| 默认应用打开 | 开 | 在 `present` 交付卡片或轮末改动卡上**右键** → 用系统默认程序打开原文件；**左键保留宿主自己的预览 / 审阅** |
| 会话撤回 | 开 | 每条用户消息右侧 ↶（复制按钮右边）：默认**点两次确认**后撤回该消息及其后的上下文（可在设置页关掉确认），原文回到输入框，被撤回的回合在界面上隐藏 |
| 撤回时恢复文件 | 关 | 只恢复该回合改过的文本文件；二进制与 shell 直写不覆盖。默认关，误恢复会覆盖你后来的修改 |
| 工作区自动排序 | 开 | 按最近一次对话时间排列左侧工作区；宿主 `workspaces.insertBefore` 持久化，刷新与重启保持。鼠标停在侧栏列表上时暂停（可关）；可切换为只在回合结束时排序 |
| 工作区不自动排序 | — | 项目右键菜单“不自动排序”：该项目固定在最前并停止参与按时间的排序；再点“恢复自动排序”放回自动排序 |
| 历史轮改动文件 | 开 | 宿主摘要只在内存；DSH 重启或会话重开后，旧轮次的改动卡仍能列出文件名与增删行数，点击打开；设置页“历史轮改动文件”详情页内可关闭显示（只隐藏持久卡片，已保存记录保留） |
| 中断继续 | 开 | 回合因临时故障（超时 / 限流 / 服务器错误 / 网络错误 / 空响应 / 流提前结束）中断后自动补发 `continue`；默认白名单，可切黑名单；余额或配额不足等终态默认不续跑；同一会话连续失败上限默认 20 次，成功或手动发消息后重置 |
| 推荐继续提示词 | 开 | 回合结束后复用当前会话完整对话前缀预测后续提示词。默认 “输入框内预测”：输入框为空时把 1 条预测以占位文字显示在框内，按 Tab 或 → 填入（不发送），建议字数自动 ×1.5（默认 32→48，封顶 96，仅提示词里的参考、不截断）；可切 “输入框上方卡片”：3 条可点选（原行为）。`suggestMode` 选模式；`suggestMaxChars` 控制建议字数（8–64）；可关自动生成改手动；模型固定跟随当前会话 |
| 优化输入提示词 | 开 | 发送按钮前“优化”按钮按“目标 / 对象或范围 / 当前问题 / 期望结果”改写草稿并替换，可撤销 30 秒；可跟随当前会话或指定 DSH 模型目录中的模型 |
| 上下文自压缩 | 开 | 六个 Agent 工具（`context_compact_sessions` / `list` / `read` / `apply` / `search` / `original`）：只读分段、可选预览正文、确认删减影响后由 Agent 亲自写摘要替换旧范围；支持跨会话手术、跨会话写入要求目标空闲；被压缩原文可检索/回读，日志不删 |
| 自动进入计划模式 | 开（需 personal preset） | 模型工具 `enter_plan_mode`：在顶层 Agent 的人类直接轮次、尚未开始改动且无 goal 冲突时调用官方 `ctx.planMode.set(agent, true)` 进入 Plan 模式；需 preset 的 `planning` 组加载子入口 `dsh-comfort/plan-auto-enter`；可在设置页“计划模式”详情页关闭，关闭后动态注销工具；计划模式提示词与侧栏自动打开开关见下 |

### LLM 体验优化（原 `dsh-comfort-by-llm`）

推荐继续提示词与优化输入提示词在设置页“LLM 辅助”详情页内（首页“LLM 与上下文”组），受 LLM 段总开关 `llmEnabled`（原 `enabled`）与页面总开关 `enabled` 共同控制；上下文自压缩已独立为“上下文自压缩”详情页（同组），只受页面总开关与 `surgeryEnabled` 控制，不受 `llmEnabled` 影响。

- **推荐继续提示词**：Host 复用当前会话活 Agent/Session 的完整对话前缀（`session.deriveMessages()` + `requestHeader().tools` + `session.toolHistory()` + `sessionId`），在末尾追加 request-only 用户指令生成 JSON 字符串数组建议；不设 `system`、不写会话、不进入上下文；找不到活会话返回 `session-not-live`（404）。请求与官方 `compaction-basic` 摘要请求同款，可复用上游 KV 缓存。显示方式由 `suggestMode` 决定（默认 `inline`）：
  - **输入框内预测（`inline`，默认）**：只生成 1 条，建议字数为 `suggestMaxChars` ×1.5（默认 32→48，封顶 96）——只在提示词里作参考建议（“约 N 个字，仅供参考、不是硬性限制”）；解析不做字数截断，长建议原样保留。不渲染建议卡片：客户端动态注册 `conversation.input.placeholder` 链式槽位（selector 只命中当前会话、文本收在注册闭包），在空输入框中以占位文字显示预测与“Tab / → 填入”提示；按 Tab 或 → 时用 `inputActions.setDraft` 填入草稿（输入法组合中、带修饰键、框外按键不拦截）。草稿非空 / 回合运行中 / 输入处理中 / 卸载时注销注册，占位回退宿主默认文案。
  - **输入框上方卡片（`cards`）**：3 条可点选卡片（原行为），点一条填入；含“换一批”“重试”。草稿非空 / 回合运行中 / 输入处理中时建议区只做视觉隐藏并保留占位；对话区距底部超过 24px 淡出、回到 24px 内淡入。
  缓存按 `sessionId + 最后 turn/end seq + 条数 + 字数上限 + 提示词` 放内存（最多 200 会话）；自动模式在新回合结束后请求，手动模式点“推荐下一步”（两种模式共用），“换一批”带 `force:true`。默认提示词要求“预测的内容符合用户的语言习惯，模仿用户说话”“进行尽可能短的思考”。
- **优化输入提示词**：只把草稿文本发给模型（不带会话上下文），返回后剥掉外层代码围栏；单次草稿上限 12000 字、输出上限 16000 字符；返回前草稿变化或会话切换则丢弃不覆盖；含 `@` 引用的草稿禁用。模型配置（`optimizeModelSource` / `optimizeProvider` / `optimizeModel` / `optimizeReasoningEffort`）在“优化输入提示词”卡片内的“模型配置”区选择，默认跟随当前会话，可指定 `remote.models.catalog()` 中的 provider / 模型 / 推理强度；失效直接报 `configured-model-unavailable`（503），不静默回退。辅助调用带 `sessionId`（推荐用活会话 id；优化用请求里的会话 id，缺省 `dsh-comfort-llm-<uuid>`）；超时 60 秒（客户端 90 秒）。
- **上下文自压缩**：六个工具都能带可选 `sessionId` 指向当前 DSH 进程的另一个活会话；工具按设置动态注册 / 注销（页面总开关或 `surgeryEnabled` 关闭时不暴露；不受 `llmEnabled` 影响）。`context_compact_list` 按保护规则切出已闭合可压缩分段；`context_compact_read` 可选预览（含 `[推理]` 块，分页 6000/200–16000，返回 `fullyRead` 进度，不参与 apply 门槛）；`context_compact_apply` 先全量校验所有分段（每段 `confirm: true` + `impact` ≤500 字、保护内容、配对、未闭合 compaction 锁、重叠、摘要变小等），全部通过再按 surface 顺序逐段写入 `user/message` + `surfaceOp: { op:'replace', ... }`，摘要头自动写入 `原范围` 与 `删减确认`；`context_compact_search` 按不区分大小写字面子串检索曾被压缩遮蔽的原文；`context_compact_original` 按同条压缩记录内的原范围分页回读；`context_compact_apply` 成功返回附带 `recallHint` 字段提醒可回查原文（失败返回不带，幂等重放携带）。跨会话写入要求目标空闲（`target-busy` 409）；读取进度与幂等缓存按会话隔离；`source.kind` 为 `dsh-comfort-by-llm-surgery`；完整契约见 [docs/surgery-operations.md](docs/surgery-operations.md)。
- **触发方式**：`surgeryTrigger=user-only`（默认，仅用户点名）或 `proactive`（允许 Agent 主动；通过 `systemPrompt.context` 注入恒定提示，绕开 complete persona 对 section 的裁剪）。
- **提示词自定义**：三个功能各有一份可编辑提示词（`suggestPrompt` / `optimizePrompt` / `surgeryPrompt`，空串=内置默认，单条上限 8000 字符），失焦保存或一键恢复默认；界面语言切英文时默认提示词仍保持中文，除非手动改英文。

### 自动进入计划模式（enter_plan_mode）

只在 `personal` preset 的 `planning` 组挂载（preset 行 `name: 'dsh-comfort/plan-auto-enter'`，与 `@deepseek-ai/dsh-plan-mode` 同级；`ctx.planMode` 在该组内隔离，profile 侧的 dsh-comfort 宿主行看不到它）。不新增独立插件包，也不修改官方 `plan-mode` / `/plan` / `exit_plan_mode`。

可在设置页“计划模式”详情页内开关“自动进入计划模式”（`planAutoEnterEnabled`，默认开）；关闭或页面总开关关闭时，子入口通过设置广播即时注销 `enter_plan_mode`，执行时也兜底返回 `disabled`，无需重启 DSH。

**计划模式提示词**：设置页“计划模式”详情页文本框（`planAutoEnterPrompt`，留空=内置默认，上限 8000 字符；默认文本见 `src\plan-prompt.js`）。默认只含保守的进入触发规则（复杂且需对齐多处需求 / 用户明确要求先计划 / 返工成本高；拿不准不自动进入），不含详细计划习惯。子入口以 `systemPrompt.context`（名称 `dsh-comfort:plan-auto-enter`，order 120）注入，失焦保存后下一次模型请求生效，无需重启 DSH。进入 Plan 模式后的规则：普通用户由 DSH 官方 `plan:policy` 提供；本项目 personal preset 因 `complete: true` 会裁掉该段，故由 `appendix.zh.md` A.5 指向 `Plan模式行动指南.md`；本机也可在设置页覆盖提示词。关闭自动进入开关时仍注入提示词并明确提示工具已关闭；页面总开关关闭时不注入。

**不自动在侧边栏打开计划**：客户端开关（`planSuppressSidebarOpen`，默认 `false` = 保持宿主原逻辑）。开启后由 `client.plan-sidebar.js` 在 `sidebarRight.openResource` 外层拦截“无用户点击触发”的计划资源打开（`dsh-resource://plan/...` 与 `dsh-resource://plan-review/...`）；手动点击计划卡片或“查看全文”仍正常打开。

工具 `enter_plan_mode` 校验顶层 Agent 的活跃 driver、人类直接轮次、当前轮无 `source.kind === 'goal'` 消息、无 active goal；已 active / pending 时返回 `already` 不重复切换。通过后调用官方 `planMode.set(agent, true)`，返回其结果（通常 `queued`，下一步生效）并提示。子 Agent、Goal Round、active goal、非人类来源与已开启时拒绝且不改状态；触发规则由上述热编辑提示词控制，进入后的计划习惯由 `Plan模式行动指南.md` 负责，preset 的 `appendix.zh.md` A.5 仅保留启用说明、指南读取与硬性边界。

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

### 会话内查找（已移除，0.34.0）

DSH 0.4.0-rc.1 起宿主自带会话全文搜索（侧边栏跨会话搜索标题、正文、思考与工具调用，并接入模型搜索工具）。本插件原 Ctrl+F 当前会话查找条、结果列表、正则 / 大小写 / 全词开关与 4 个设置键（`findEnabled` / `findList` / `findListLimit` / `findContextChars`）已从 0.34.0 移除；旧设置文件中的残留键会在下次启动加载时被白名单清理。原 chunk 逐字节归档在 `plugins\_archive\dsh-comfort-find\`，恢复说明见该目录 `README.md`。

### 并入的提示音 / 会话标题 / 条件规则（0.30.0）

原三个独立插件自 2026-12-25 起并入本插件，设置页首页新增对应三张卡片（0.35.0 起分别归入“规则与注入”“界面与交互”组），点击后进入各自详情页；旧源码归档在 `plugins\_archive\`，旧 npm / GitHub 仓库保留但不再加载。

- **提示音**：事件提示音（finished / interrupted / error / question / approval / plan-review / goal-blocked / job-failed）、六套内置音色 + 自定义 WAV/MP3/M4A 上传、静音当前会话、系统通知；音效资源在 `assets/`，设置保存在 `dsh-comfort.json` 的 `notify` 命名空间；数据目录 `~/.dsh/dsh-comfort-sounds/`（旧 `dsh-notify-chime-sounds/` 自动复制迁移）。
- **会话标题**：`session_title` 工具（get / set / check / history）与 `titleAudit` 投影、标题质量检查与审计；设置保存在 `title` 命名空间，审计写入 `~/.dsh/dsh-comfort-title-audit.json`（旧 `dsh-session-title-audit.json` 自动回退读取并迁移）；`session-title-guidance` 上下文保留。
- **条件规则**：`cond_inject` 工具、条件注入引擎与规则试算/统计/最近注入；设置保存在 `conditional` 命名空间，统计写入 `~/.dsh/dsh-comfort-conditional-stats.json`（旧 `dsh-conditional-rules-stats.json` 回退并迁移）；`conditional-inject-notice`（order 121）与 `conditional-inject`（order 122）上下文保留。
- **兼容**：旧 `dsh-notify-chime.json` / `dsh-session-title-rules.json` / `dsh-conditional-rules.json` 首次加载时自动复制进 `dsh-comfort.json`（不覆盖已有命名空间，旧文件保留原样）；路由为 `/api/dsh-comfort/notify/*`、`/api/dsh-comfort/title/*`、`/api/dsh-comfort/rules/*`；`/api/dsh-comfort/state` 的 `modules` 给出三模块状态；页头总开关关闭时三模块动作同时停用（各模块内部开关仍可单独设置）。

### 推理死循环防护（原 `dsh-doom-loop-guard`，0.33.0）

原独立插件 `dsh-doom-loop-guard@1.6.3` 自 2026-12-26 起并入本插件，首页新增“推理死循环防护”卡片（0.35.0 起在“对话与回合”组），点击进入独立详情页；旧源码归档在 `plugins\_archive\dsh-doom-loop-guard\`，旧 npm / GitHub 仓库保留但不再加载。

- **实时检测**：包装 `llm/stream`，识别推理/回复中的破折号填充、括号嵌套、短句重复、任意单元连续重复（3–40 字符单元达到档位次数与跨度）；标点刷屏（连续感叹号/问号）只作弱信号，不提醒、不记录；不含语义打转。
- **处置与门槛**：`observe` 只记录 / `nudge` 注入收敛提醒 / `cut` 截断并可选自动续跑（上限 `maxConsecutiveCuts`）；`warnAbovePercent` 到达后生效并在高占用时自动收紧阈值；防护等级 `preset` 分宽松 / 普通 / 敏感三档。
- **提醒方式**：命中时播放约 5.6 秒循环提示音（六套音色 `pulse / triple / rise / sting / ticks / alarm`，可试听；自定义 `soundPath` 优先），可弹桌面系统通知（`notifyEnabled`，与声音共用 `soundCooldownMs` 冷却）。
- **防护记录**：每次命中写入 `~/.dsh/dsh-comfort-doom-loop-events.json`（旧 `dsh-doom-loop-guard-events.json` 首次加载自动迁移并保留旧文件；上限 500 条、原子写盘）；设置页“防护记录”卡片支持按处置筛选与清空，显示日期时间、项目名 / 会话名、类型、处置、上下文占用与摘要，点行展开注入原文与命中片段。
- **配置与迁移**：统一设置为 `dsh-comfort.json` 的 `doomLoop` 命名空间（旧 `dsh-doom-loop-guard.json` 首次加载自动复制迁移，旧文件保留）；`cordis.patch.yml` 的 `doomLoop` 段为启动默认值；保留旧 `sanitize` 白名单语义（只接受布尔 / 数值范围 / 枚举 / 字符串 `soundPath`，切档重算阈值）。
- **路由与资源**：`/api/dsh-comfort/doom-loop/{state,set,sound,events/clear}`；音效资源在 `assets/doom-loop/`；注入消息沿用 `source.kind: 'dsh-doom-loop-guard'`，仍带随机 `id` 与 `role: 'user'`；上下文压力投影 key 为 `doomLoopPressure`。旧前缀 `/api/dsh-doom-loop-guard/*` 不再注册。

## 配置

设置页：设置 →“多功能质量改善”。页头右侧为总开关；首页为 13 张功能卡片（四组：规则与注入 / LLM 与上下文 / 对话与回合 / 界面与交互，组内与组间按模块体量从大到小），点击进入 12 个详情页（条件规则 / 会话标题 / 计划模式 / 上下文自压缩 / LLM 辅助 / 会话撤回 / 推理死循环防护 / 中断继续 / 提示音 / 历史轮改动文件 / 工作区自动排序 / 右键打开原文件），详情页顶部“返回首页”（回到首页时恢复离开前的滚动位置，并让刚进入的卡片边框闪烁 2 秒；`prefers-reduced-motion` 下改为静态描边）；**改动即时保存**，没有保存按钮。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关。关闭只停功能动作，设置页与路由照常可用 |
| `openNative` | `true` | 交付卡片与改动卡的右键默认应用打开（两处共用一个开关） |
| `turnChangesEnabled` | `true` | 历史轮改动文件：旧回合改动卡的持久显示；关闭只隐藏持久卡片，已保存记录保留 |
| `planAutoEnterEnabled` | `true` | 自动进入计划模式：注册 / 注销 `enter_plan_mode`（需 personal preset 的 planning 组加载子入口；页面总开关关闭时也停用） |
| `planAutoEnterPrompt` | `''` | 计划模式提示词（空=内置默认短触发规则，上限 8000 字符）；控制进入频率与例外，失焦保存后热生效；进入后的习惯由 DSH 官方 `plan:policy` 或本项目行动指南负责 |
| `planSuppressSidebarOpen` | `false` | 不自动在侧边栏打开计划（默认关 = 保持宿主原逻辑；UI 可随时开关） |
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
| `llmEnabled` | `true` | LLM 体验优化总开关（原 `dsh-comfort-by-llm` 的 `enabled`）；只管推荐继续提示词与优化输入提示词，与 `enabled` 为“与”关系；不影响上下文自压缩 |
| `suggestEnabled` | `true` | 推荐继续提示词 |
| `suggestAuto` | `true` | 回合结束后自动生成推荐；关闭后仅手动生成 |
| `suggestMode` | `inline` | 推荐显示方式：`inline` 输入框内占位预测（1 条，Tab / → 填入）；`cards` 输入框上方卡片（3 条） |
| `suggestMaxChars` | `32` | 每条推荐建议字数（8–64，参考值）；`inline` 模式在此基础上自动 ×1.5（封顶 96）；默认提示词按该值给模型作建议，解析不截断 |
| `optimizeEnabled` | `true` | 优化输入提示词 |
| `optimizeModelSource` | `session` | 优化功能的模型来源：`session` 跟随当前会话；`configured` 指定模型 |
| `optimizeProvider` | `''` | 优化功能指定模型的 provider（`configured` 必填） |
| `optimizeModel` | `''` | 优化功能指定模型的 model id（`configured` 必填） |
| `optimizeReasoningEffort` | `''` | 优化功能指定模型的推理强度；空=模型默认 |
| `surgeryEnabled` | `true` | 启用上下文自压缩（注册 / 注销六个工具） |
| `surgeryTrigger` | `user-only` | `user-only` 仅用户点名；`proactive` 允许 Agent 主动 |
| `suggestPrompt` | `''` | 推荐继续提示词的追加指令（request-only 用户消息）；空=内置默认；上限 8000 字符 |
| `optimizePrompt` | `''` | 优化输入提示词的自定义 system 提示词；空=内置默认；上限 8000 字符 |
| `surgeryPrompt` | `''` | 上下文自压缩提示词（apply 工具说明 + 主动模式提示）；空=内置默认；上限 8000 字符 |

存储位置：`~/.dsh/dsh-comfort.json`（合并后唯一设置文件；临时文件 + rename 原子写）。`cordis.patch.yml` 的 `config` 是启动默认值，设置页写入的文件优先。首次加载会从旧 `~/.dsh/dsh-comfort-by-llm.json` 迁移 14 个 LLM 键（原 `enabled` 映射为 `llmEnabled`，其余键沿用原名），并把旧 `dsh-notify-chime.json` / `dsh-session-title-rules.json` / `dsh-conditional-rules.json` / `dsh-doom-loop-guard.json` 分别复制进 `notify` / `title` / `conditional` / `doomLoop` 命名空间；旧文件保留原样，不覆盖已有命名空间。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/dsh-comfort/state` | `{ ok, version, settings, features, modules, settingsPath, pinnedWorkspaces, continue, prompts, planPrompt }`；`features` 含基础功能（含 `turn-changes` / `plan-auto-enter`）与 `suggest` / `optimize` / `surgery`；`modules` 含 `notify` / `title` / `conditional` / `doomLoop` 四模块状态；`prompts` 含 `defaults` / `custom` / `effective` / `customized` / `maxChars`；`planPrompt` 含 `default` / `effective` / `customized` / `maxChars` |
| POST | `/api/dsh-comfort/set` | 合并设置白名单（常用 + LLM 键，含三个提示词键）；未知键与错类型被忽略；先持久化成功再改内存并触发工具同步钩子 |
| POST | `/api/dsh-comfort/rewind` | `{ sessionId, seq }`；成功返回 `prompt` 与 `hiddenTurns`，失败带 `reason`（`not-live` / `turn-not-stopped` / `marker-rejected`） |
| GET | `/api/dsh-comfort/rewind/candidates?sessionId=` | 可撤回的用户消息（含 `turn`、`seq` 与 `messageId`） |
| GET | `/api/dsh-comfort/rewind/cuts?sessionId=` | 已撤回的回合与起始 seq |
| GET | `/api/dsh-comfort/rewind/file?sessionId=&seq=&index=` | 读回该消息引用的文件附件（base64）；只接受该消息自身的附件 |
| POST | `/api/dsh-comfort/workspace/pin` | `{ workspaceId, pinned }`；置顶或取消置顶工作区，并立即重排 |
| POST | `/api/dsh-comfort/workspace/hold` | `{ held, ttlMs? }`；侧栏悬停期间挂起自动排序，`held:false` 解除 |
| GET | `/api/dsh-comfort/changes?sessionId=&seq=&turn=` | 历史轮改动文件列表（插件持久化）；`seq` 为 `workspace/changes` 事件 seq，`turn` 为回合号（按 turn 取该轮最新一条，返回带 `seq`）；两者至少给一个；没有记录时 404 + `not-found` |
| GET | `/api/dsh-comfort/notify/state` | 提示音状态（设置、八类事件元数据、音色套、路径、patch 初值） |
| POST | `/api/dsh-comfort/notify/set` | 提示音设置（白名单校验、reset、落盘）；`POST /api/dsh-comfort/notify/preview` 试听，`POST /api/dsh-comfort/notify/sound` 上传自定义音效（≤5 MB） |
| GET | `/api/dsh-comfort/title/state` | 会话标题状态（当前会话标题与历史、统计、提示词与默认值）；`POST /api/dsh-comfort/title/set` / `rename` / `locale` 写设置、改名与上报界面语言 |
| GET | `/api/dsh-comfort/doom-loop/state` | 死循环防护状态：`version`、`settings`（`doomLoop` 分片）、`lastEvent` 与最近 50 条 `events`；`POST /api/dsh-comfort/doom-loop/set` 写设置，`POST /api/dsh-comfort/doom-loop/sound` 试听（可带 `{ soundset }`），`POST /api/dsh-comfort/doom-loop/events/clear` 清空记录 |
| GET | `/api/dsh-comfort/rules/state` | 条件规则状态（规则、统计、最近注入、会话摘要）；`POST /api/dsh-comfort/rules/set` / `preview` / `trace/clear` / `stats/clear` |
| POST | `/api/dsh-comfort/llm/suggest` | `{ sessionId, force? }`；复用当前会话前缀生成推荐；找不到活会话 404 `session-not-live` |
| POST | `/api/dsh-comfort/llm/optimize` | `{ sessionId?, text }`；优化输入提示词 |
| GET | `/api/dsh-comfort/llm/surgery/sessions` | 列出当前 DSH 进程的活会话 |
| POST | `/api/dsh-comfort/llm/surgery/list` | `{ sessionId }`；列出目标活会话可压缩分段 |
| POST | `/api/dsh-comfort/llm/surgery/read` | `{ sessionId, start_seq, end_seq, offset?, max_chars? }`；分页读取候选正文并记录读取进度 |
| POST | `/api/dsh-comfort/llm/surgery/apply` | `{ sessionId, segments:[{ start_seq, end_seq, summary, confirm, impact }], callId? }`；目标忙碌 409 |

旧前缀 `/api/dsh-comfort-by-llm/*` 保留为兼容别名：`state` / `set` 指向统一设置路由，`suggest` / `optimize` / `surgery/*` 指向对应的新 LLM 路由（共 8 条别名）。所有路由都带 `cache-control: no-store`，未捕获异常统一转 500。路由注册时显式声明 `auth: 'required'`，由宿主 WebServer 经 Connection 的 `webserver/authorize` 做来源与凭证准入（401 / 403 / 503 在进入 handler 之前拒绝）；入口 `guard` 只在旧宿主仍提供 `connection.requestRejection` 时兜底复查。`rewind/file` 只读该 `sessionId + seq` 消息里第 `index` 个文件附件，不接受任意 attachment id。

## 测试

```sh
node tools/smoke-test.mjs                                  # 结构契约与路由往返
node tools/test-rewind.mjs                                 # surface 计划与撤回执行
node tools/test-archive.mjs                                # 文件归档与恢复
node tools/test-workspace-order.mjs                        # 工作区排序与执行器
node tools/test-interrupt-continue.mjs                     # 中断继续：错误判定、计数、重置与消息契约
node tools/test-plan-auto-enter.mjs                        # 自动进入 Plan 模式：投影、权限校验与工具契约
node tools/test-llm-assist.mjs                             # LLM 助手：前缀复用/解析/模型回退/缓存/超时/两条路由
node tools/test-assist-client.mjs                          # 提示词助手 chunk：推荐条、优化、撤销与竞态
node tools/test-surgery.mjs                                # 上下文自压缩：保护规则/分段/确认/回查/跨会话/工具契约
node tools/test-llm-smoke.mjs                              # 合并后的设置迁移、统一路由与 LLM 装配冒烟
node tools/test-llm-panel.mjs                              # LLM 面板 chunk 结构、渲染与挂载
node tools/test-dsh04-compat.mjs                           # DSH 0.4.0-rc.1 兼容性静态检查（移除 API、双键注入、查找归档）
node tools/test-conditional-core.mjs                       # 条件规则：条件求值、组合判定、渲染与规则校验
node tools/test-conditional-integration.mjs                # 条件规则：事件→注入文本集成链路
node tools/test-conditional-routes.mjs                     # 条件规则：路由契约（mock req/res）
node tools/test-conditional-smoke.mjs                      # 条件规则：结构自洽冒烟
node tools/test-conditional-stats.mjs                      # 条件规则：持久化统计契约
node tools/test-conditional-tool.mjs                       # 条件规则：cond_inject 工具契约
node tools/test-conditional-trace.mjs                      # 条件规则：最近注入记录契约
node tools/test-notify-smoke.mjs                           # 提示音：宿主侧契约冒烟
node tools/test-title-core.mjs                             # 会话标题：归一截断、事件折叠、来源、白名单、工具契约
node tools/test-title-smoke.mjs                            # 会话标题：装配与结构契约冒烟
node tools/test-settings-migration.mjs                     # 统一设置与旧数据迁移（旧文件→命名空间）
node tools/test-doom-loop-smoke.mjs                        # 推理死循环防护：检测/截断阈值契约
node tools/test-doom-loop-events.mjs                       # 防护记录：持久化、标题回填与旧事件迁移
node tools/test-doom-loop-live.mjs                         # 实时链路：处置模式、上下文门槛与续跑
node tools/test-doom-loop-locale.mjs                       # 死循环防护 chunk 双语契约
node tools/test-doom-loop-sound.mjs                        # 死循环防护音效契约与路径解析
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
- 关闭“会话撤回”后再打开，需要刷新页面才会加载撤回 chunk。
- 浏览器端界面无法脚本断言，装完需刷新页面目视确认。
- 中断继续要求会话仍有在线 agent；DSH 重启后的旧会话不续跑。
- 重试计数只存在内存，DSH 重启后归零。
- `aborted` 会重置该会话计数并取消待发；未命中白名单、命中黑名单或属于永不续跑的错误不续跑，计数保持。
- 最近一次续跑记录只存在内存，DSH 重启后清空。
- 与旧 `dsh-auto-continue` 同时启用会重复发送 continue，只保留一边。
- 上下文自压缩的 token 数是按字符数估算（非提供方分词器），用于比较摘要是否变小与返回报告；真实计费以提供方为准。
- 推荐继续提示词复用当前会话的派生消息、请求头工具与路由；只有请求到达时存在该会话的活 Agent/Session 才能发起，找不到返回 `session-not-live`（404）。模型固定跟随最近一次回答该会话的路由；前缀命中取决于提供方的 KV 缓存实现。
- 上下文自压缩工具在模型工具调用中同步写入 surface 替换；跨会话只支持当前 DSH 进程的活会话（`session-not-live`），跨会话写入要求目标空闲（`target-busy`），无独立 token；`context_compact_search` 是字面、不区分大小写子串检索（不支持正则），只覆盖曾被压缩遮蔽的原文；`context_compact_original` 须在同一条压缩记录内回读；两者仅作为 Agent 工具，未提供 HTTP 路由。
- 规范文档保护按路径识别；同一批次只要有一条受保护工具结果，同批工具调用与结果整体保留（工具配对不可拆分）。`user-only` 模式依赖工具描述约束模型不要主动调用；需要强约束时保持默认并配合用户侧规则。

## License

MIT

“中断继续”的检测与续跑逻辑移植自 dsh-auto-continue（MIT，Copyright (c) 2026 dsh-auto-continue-429 contributors），见 `src/interrupt-continue.js`。
