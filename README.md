# dsh-comfort · 多功能质量改善

把日常操作里最费手的事收进一个插件：**右键交付卡片或改动卡用系统默认程序打开**、**Ctrl+F 会话内查找**、**每条用户消息旁 ↶ 撤回**。左键保留宿主自己的预览与审阅。

每个功能一张卡片、各自独立开关；关掉总开关只停动作，设置页仍可打开。

## 安装

```sh
dsh plugin --profile desktop add dsh-comfort
```

或在插件管理里搜索 `dsh-comfort` 安装。装完刷新页面（`Ctrl+R`），设置 →「多功能质量改善」。

从源码目录安装（开发用，符号链接，改源码即生效）：

```js
// plugin_manager
{ action: 'install_bundle', target: '<仓库绝对路径>/plugins/dsh-comfort' }
```

## 功能

| 功能 | 默认 | 行为 |
| --- | --- | --- |
| 默认应用打开 | 开 | 在 `present` 交付卡片或轮末改动卡上**右键** → 用系统默认程序打开原文件；**左键保留宿主自己的预览 / 审阅** |
| 会话内查找 | 开 | Ctrl+F 打开查找条，只搜当前会话消息流；支持正则模式；Enter / Shift+Enter 或 F3 跳转，Esc 关闭 |
| 会话撤回 | 开 | 每条用户消息右侧 ↶（复制按钮右边）：**点两次确认**后撤回该消息及其后的上下文，原文回到输入框，被撤回的回合在界面上隐藏 |
| 撤回时恢复文件 | 关 | 只恢复该回合改过的文本文件；二进制与 shell 直写不覆盖。默认关，误恢复会覆盖你后来的修改 |

查找条是包内动态 chunk（`client.find.js`），由主模块 `require.async` 加载；加载失败只影响查找，不影响其他功能。

### 撤回用法

| 操作 | 行为 |
| --- | --- |
| 第一次点 ↶ | 按钮变成「确认撤回」，tooltip 显示「撤回这条及之后 N 条」；3 秒内不点自动恢复 |
| 再点一次 | 执行撤回：该消息及之后的回合从界面隐藏，原文回到输入框 |
| 点别处 / 等 3 秒 | 取消，不撤回 |

按钮外观与复制按钮同款（克隆宿主动作按钮的类名），hover 背景、尺寸、圆角一致。撤回按钮位于每条用户消息动作行的最右侧。

### 查找用法

| 操作 | 键 / 控件 |
| --- | --- |
| 打开 / 关闭 | Ctrl+F 切换（macOS：Cmd+F）；仅会话页接管，设置页等保持原生行为 |
| 切换正则模式 | 查找条上的 `.*` 按钮（状态记在 localStorage） |
| 下一个 / 上一个 | Enter / Shift+Enter，或 F3 / Shift+F3 |
| 关闭 | Esc 或 × |

字面量模式不区分大小写。正则模式用 `gi`（不区分大小写），写错时查找条下方红字报错，不执行搜索。

## 配置

设置页：设置 →「多功能质量改善」。总开关一张卡片，三个功能各一张卡片，**改动即时保存**，没有保存按钮。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关。关闭只停功能动作，设置页与路由照常可用 |
| `openNative` | `true` | 交付卡片与改动卡的右键默认应用打开（两处共用一个开关） |
| `findEnabled` | `true` | Ctrl+F 会话内查找 |
| `rewindEnabled` | `true` | 用户消息旁的 ↶ 撤回 |
| `rewindRestoreFiles` | `false` | 撤回时恢复该回合改过的文本文件（撤回卡片内的子开关） |

存储位置：`~/.dsh/dsh-comfort.json`。`cordis.patch.yml` 的 `config` 是启动默认值，设置页写入的文件优先。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/dsh-comfort/state` | `{ ok, version, settings, features, settingsPath }` |
| POST | `/api/dsh-comfort/set` | 只接受已知布尔键；未知键与错类型被忽略 |
| POST | `/api/dsh-comfort/rewind` | `{ sessionId, seq }`；成功返回 `prompt` 与 `hiddenTurns`，失败带 `reason`（`not-live` / `turn-not-stopped` / `marker-rejected`） |
| GET | `/api/dsh-comfort/rewind/candidates?sessionId=` | 可撤回的用户消息（含 `turn` 与 `seq`） |
| GET | `/api/dsh-comfort/rewind/cuts?sessionId=` | 已撤回的回合与起始 seq |

五条路由都带 `cache-control: no-store`，未捕获异常统一转 500。

## 测试

```sh
node tools/smoke-test.mjs                                  # 结构契约与路由往返
node tools/test-rewind.mjs                                 # surface 计划与撤回执行
node tools/test-archive.mjs                                # 文件归档与恢复
node ../../tools/test-client-render.mjs client.js          # 组件真渲染
node ../../tools/test-locale.mjs client.js                 # 中英字典一致
node ../../tools/check-plugin-contract.mjs                 # 插件契约
```

smoke-test 使用独立的临时 `DSH_HOME`，不会读写用户真实设置。

## 已知限制

- `present` 卡片只接管**卡片本体**的右键；卡片右下角的动作按钮放行，左键完全走宿主的侧栏预览。
- 改动卡只接管**文件行与单文件标题**的右键。多文件时卡片标题是「打开审阅」入口，没有单个路径，不接管。
- 两处左键行为都不变：交付卡片进侧栏预览，改动卡打开 diff 审阅。
- 识别依赖三处 DOM 特征：`[data-presented-file]`、`button[class*="cardPreview"]`、`[data-changed-files]` + `aria-describedby`。`cardPreview` 有退路（退回「第一个 title 是绝对路径的按钮」），另外两处没有——DSH 大版本改结构时可能失效。
- 改动卡路径来自隐藏的 `<span>`（宿主为无障碍关联而写），若宿主改成别的地方，右键会安静失效（不接管、不报错）。
- 查找只搜**当前已挂载到 DOM** 的文本：被虚拟化或分页掉的历史不计，滚动加载后需重新输入一次。
- 查找不搜输入框、编辑器与侧栏（把可编辑区域包 `<mark>` 会让编辑器丢字）。
- 流式输出与 React 重渲染会擦掉已有高亮；重新输入即重扫，第一版不做自动跟踪。
- 查找条固定在窗口顶部居中（top 64px），窗口很窄时可能压住会话头部按钮。
- 正则固定 `gi`（不区分大小写、全局），不支持自定义 flags 与跨元素匹配；单个文本节点内匹配，跨标签的句式不会被拼起来。
- 命中上限 2000 处，超出后只高亮前 2000 处。
- 文件最终由系统扩展名关联决定；打开成 WPS 还是 Office 与插件无关。
- 撤回需要会话**在线**（`sessions` 服务）；`agents` 只在需要取消正在生成的回合时使用，空闲会话没有 agent 也能撤回。DSH 重启后旧会话不在线，不能再撤回；已撤回的隐藏记录仍从日志重算。
- 撤回会在日志里追加一条 marker，**不删除事件**；被撤回的内容仍能在轨迹里查到。
- 撤回正在生成的回合会先取消它，最多等 20 秒；超时返回 `turn-not-stopped`，日志不改。**撤回旧消息也会中断当前正在生成的回合**（surface 不能在流式中裁剪）。
- 撤回按钮只覆盖最近 100 条仍在上下文里的用户消息；更早的消息没有按钮。
- 问答卡片（`ask_user_question`）里的**回答**是 `tool/result`，不是用户消息，没有独立撤回入口；该入口已于 0.7.8 搁置。需要撤回整轮时，用**提问前那条用户消息**右侧的 ↶，会把输入、提问与回答一起撤回。
- 同一回合有多条用户消息（steering）时，撤回后按回合隐藏，会把该回合里未被撤回的早先消息一起藏起来。
- 原文回填依赖宿主输入框的 contenteditable 实现；编辑器拒绝外部写入时退回直接赋值，极端情况下需要手动粘贴。
- 文件恢复只恢复**文本**文件，且直接写 Node、不经过宿主 fs 服务；默认关闭。回合**新建**的文件不在归档里，撤回不会删除它们；被回合删除的文件会保留删除前内容，撤回时重建。
- 归档上限：单文件 2 MiB、每回合 200 文件、保留 100 回合；超出后只记原因，不存内容。
- 浏览器端界面无法脚本断言，装完需刷新页面目视确认。

## License

MIT
