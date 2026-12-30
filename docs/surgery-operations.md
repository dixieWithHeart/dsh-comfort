# 跨会话上下文手术操作手册

适用插件：`dsh-comfort@0.26.0` 起（原 `dsh-comfort-by-llm` 已于 2026-12-24 并入；`0.9.0` 起不再要求 apply 前 read 全文）。

面向：在另一个 DSH 会话里的 Agent（或在已认证 DSH 连接上的外部调用方）。

目标：只读查看目标活会话的可压缩分段，基于对分段内容的理解写摘要并明确确认删减，再以替换消息的方式批量压缩旧历史；必要时可用 `context_compact_read` 预览正文（非强制），压缩后仍可检索并回读压缩前的原文。

## 1. 范围与安全边界

- **只支持当前 DSH 进程中的活会话**。`context_compact_sessions` 只列出活会话；已关闭/仅存在于磁盘的历史会话返回 `session-not-live`（HTTP 404），不提供写入。
- **只有用户明确指派才对其他会话操作**。不得主动枚举、读取或修改其他会话；工具描述也要求这一点。
- **跨会话写入要求目标空闲**：若目标有运行中的 Agent 或未闭合的 turn，`context_compact_apply` 返回 `target-busy`（HTTP 409）；`list` / `read` / `search` / `original` 仍可只读使用。当前会话自己压缩（省略 `sessionId`）不受新限制，仍走原有验证。
- **删减透明性与确认（0.9.0 起：不再强制先读全文）**：
  - 摘要应基于 Agent 对当前会话上下文的理解来写；需要核对某段细节时可用 `context_compact_read` 可选预览（正文包含文本、`[推理]` 推理块、工具调用与工具结果）；
  - apply 不要求先调用 `context_compact_read`（`fullyRead` 仅作读取覆盖提示，不参与校验）；0.5.0–0.8.0 的 `range-not-read` 门槛已移除；
  - 每个 segment 必须带 `confirm: true` 与 `impact`（删减影响确认），否则返回 `unconfirmed` / `empty-impact` / `impact-too-long`；
  - 摘要消息头会自动写入 `原范围：seq A..B（N 个节点）` 与 `删减确认：<impact>`，删减决策对后续接手可见；同一回合反向压缩出现非单调范围时写 `seq A → B（N 个节点，按表层顺序；回查时请原样传入起止 seq）`。
- **原文可追溯**：替换摘要只遮蔽模型可见表层。原始事件仍保留在会话日志，压缩记录由 replace 事件的 `surfaceOp` + `sourceEventSeqs` 重建（重启/回放后仍有效）；`context_compact_search` 可检索被压缩原文，`context_compact_original` 可按原范围分页回读全文（含推理块，支持嵌套压缩）。
- **沿用上下文自压缩的全套保护**：人类用户消息、用户回答（含 `user-question-reply` 延迟回答）、`exit_plan_mode` 计划评审结果、注入规范/环境消息、Agent 最终回复、规范文档与 `skill` 载入内容不进入分段；范围不能包含 system 消息、未闭合 turn、未配对的 tool call/result，不能拆开工具批次；有活动官方压缩锁（`compaction/start`）时拒绝（`list` 同样返回 `compaction-active`）；每批最多 32 段，每段摘要上限 12000 字符、impact 上限 500 字符，摘要估算（含摘要头）必须小于被替换范围。
- **批量校验原子性**：`apply` 先校验全部 `segments`（确认、范围、保护、摘要变小），任何一段失败都不写入；真正追加时若某条写入失败，返回 `append-failed` 并带已完成的 `applied` 列表。
- **HTTP 需要认证**：所有手术路由都声明 `auth: 'required'`，沿用 DSH 的 Web 连接认证；POST 还要求同源（带 `Origin` 头时必须与 `Host` 同源）。不要尝试绕过认证或新增未认证入口。另一个 DSH 会话里的 Agent 通常直接使用 Agent 工具，不需要走 HTTP。

## 2. 推荐工作流（给另一会话的 Agent）

1. 确认用户明确指定了目标会话（id 或标题）。
2. 调 `context_compact_sessions` 找到目标 `sessionId`，确认 `busy=false` / `openTurn=null`。若目标忙，先告知用户或等待，不要写入。
3. 调 `context_compact_list({ sessionId })` 拿候选分段。每段有 `startSeq`、`endSeq`、`turnStart`/`turnEnd`、`nodeCount`、`estimatedTokens`、`preview` 等。
4. （可选）需要核对某段细节时调 `context_compact_read({ sessionId, start_seq, end_seq, offset: 0, max_chars: 6000 })` 分页预览；apply 不要求先读全文，摘要应基于你对当前会话上下文的理解。
5. 按当前自压缩提示词写摘要（见设置页/工具说明中的第一人称工作回顾格式：我刚刚做了… / 大致步骤 / 最终结果 / 关键引用 / 下一步）。只写该段实际发生的事，不抄保留消息或规范，不粘贴推理链。
6. 为每段确认可以移除并填写 `impact`（为何可移除、对后续工作的影响、需要时如何找回原文），一次性提交：
   `context_compact_apply({ sessionId, segments: [{ start_seq, end_seq, summary, confirm: true, impact: '…' }, ...], callId? })`
   - 工具调用自动带当前 `exec.callId` 作为幂等键；HTTP 调用建议显式传 `callId`（≤200 字符）。
   - 同目标会话 + 同 `callId` 重试返回原结果（`duplicate: true`），不会重复写入。
   - 不同会话使用相同 `callId` 或相同 seq 范围互不影响（幂等缓存按目标会话隔离）。
7. 检查返回的 `appendedCount`、`segments[]`（含 `shadowedSeqs` 与 `impact`）、`estimatedTokensFreed`；把结果摘要告诉用户。不要在未获用户确认的情况下继续改其他会话。
8. **压缩后的回查**：摘要消息自带原范围与回查提示。需要找回被删掉的细节时：
   - `context_compact_search({ sessionId?, query, limit? })` 在所有已被压缩的原文中做字面、不区分大小写的子串检索；
   - 命中项带 `seq`、`label`、`kind`、`snippet` 与 `record { summarySeq, startSeq, endSeq }`；
   - 用 `record.startSeq`/`record.endSeq` 或命中 `seq` 调 `context_compact_original({ sessionId?, start_seq, end_seq, offset?, max_chars? })` 分页回读压缩前原文。

## 3. Agent 工具

工具由插件在 `surgeryEnabled` 开启时注册（共六个），参数与返回值均为 JSON 可序列化对象（`ok` + 结构）。

### `context_compact_sessions`

列出当前 DSH 进程里的活会话。

- 参数：无。
- 返回：`{ ok, count, sessions: [{ sessionId, title, cwd, current, busy, openTurn, surfaceNodes }] }`
  - `title` 查不到时为 `null`；`cwd` 未知时为 `null`；`current` 只在 Agent 工具里对调用方当前会话为 `true`；`busy` 为运行中 Agent 或未闭合 turn；`openTurn` 为当前未闭合回合号或 `null`。

### `context_compact_list`

列出当前会话或指定活会话的可压缩候选分段（只读）。

- 参数：`{ sessionId?: string }`；省略 `sessionId` 表示当前会话。
- 返回在原来自压缩分段结构上附加 `sessionId`、`external`、`busy`：
  - `segments[]` 字段：`startSeq`, `endSeq`, `turnStart`, `turnEnd`, `nodeCount`, `counts { user, text, reasoning, toolCalls, toolResults }`, `estimatedTokens`, `preview`
  - 顶层：`sessionId`, `external`, `busy`, `trigger`, `contextWindow`, `openTurn`, `surfaceNodes`, `estimatedSurfaceTokens`, `protectedCount`, `protectedCounts`
- 注意：分段返回字段是 camelCase（`startSeq` / `endSeq`），提交给 `read` / `apply` 时用 snake_case（`start_seq` / `end_seq`）。
- `busy=true` 时仍可读，但不能跨会话 `apply`。
- `context_compact_read` 为可选预览；压缩后可用 `context_compact_search` / `context_compact_original` 回查原文。

### `context_compact_read`

读取一个已校验可压缩分段的正文（只读）。

- 参数：
  - `sessionId?: string`（省略=当前会话）
  - `start_seq: integer >= 0`（必填，来自 `context_compact_list`）
  - `end_seq: integer >= 0`（必填，含）
  - `offset?: integer >= 0`（默认 0，按字符偏移）
  - `max_chars?: integer`（默认 6000，范围 200–16000）
- 返回：
  - `ok`, `sessionId`, `external`, `busy`, `fullyRead`（读取覆盖进度，仅供核对；不参与 apply 校验）
  - `startSeq`, `endSeq`, `turnStart`, `turnEnd`, `nodeCount`, `estimatedTokens`, `preview`
  - `offset`, `maxChars`, `totalChars`, `nextOffset`（读完为 `null`）, `truncated`（布尔）, `text`
- 文本含每段 seq 与角色标题（如 `—— [seq 6] 助手 ——`），保留文本块、`[推理]` 推理块、工具调用（`[工具调用 名称] 参数`）与工具结果文本；`totalChars` 与 `offset` 按 JavaScript 字符串长度（UTF-16 码元）计。
- 只能读取与 `apply` 相同的合法可压缩范围；受保护节点、开放 turn、工具配对不完整、不在表层或功能关闭时返回错误。**分页循环读取直到 `truncated=false`；`fullyRead` 仅作提示，apply 不要求先读完。**

### `context_compact_apply`

批量替换一个或多个已校验分段（写入型）。

- 参数：
  - `sessionId?: string`（省略=当前会话）
  - `segments: [{ start_seq, end_seq, summary, confirm: true, impact }]`（1–32 段；summary 1–12000 字符；impact 1–500 字符）
    - `confirm`：必须为 `true` —— 确认已理解该段内容，并确认移除该段不会对后续工作产生重大影响；
    - `impact`：删减影响确认（为何可移除、对后续工作的影响、需要时如何找回原文），会写入摘要的“删减确认”行。
- 工具调用自动使用宿主 `exec.callId` 幂等；跨会话目标忙碌时返回 `target-busy`。
- `context_compact_read` 的 `fullyRead` 进度按“读取方 + 目标会话 + 分段范围”记录在 Host 内存，仅作提示，不影响 apply（重启/换调用方均可直接 apply）。
- 返回成功：`{ ok: true, sessionId, external, appendedCount, segments: [{ ok, seq, startSeq, endSeq, turnStart, turnEnd, shadowedSeqs, shadowedCount, estimatedTokensBefore, estimatedTokensAfter, estimatedTokensFreed, summaryChars, impact, sourceKind }], shadowedCount, estimatedTokensBefore, estimatedTokensAfter, estimatedTokensFreed, summaryChars, sourceKind, recallHint }`；重复 `callId` 时带 `duplicate: true`。成功返回的 `recallHint` 固定提醒“原文未丢失：可用 context_compact_search 检索被压缩原文、用 context_compact_original 按原范围回读”，让刚压完的 Agent 重新注意到这两个回查工具（失败返回不带）。
- 返回失败：`{ ok: false, reason, error, ... }`；`append-failed` 带 `applied` 列表。
- 写入的摘要消息头固定为：
  ```
  【上下文压缩摘要】
  原范围：seq A..B（N 个节点）；原文可回查：context_compact_search / context_compact_original
  删减确认：<impact>

  <summary>
  ```
  非单调范围（同一回合内先压后段、再压前段后可能出现）显示为 `seq A → B（N 个节点，按表层顺序；回查时请原样传入起止 seq）`，起止 seq 按原样传给 `context_compact_original` 即可。

### `context_compact_search`

在已被压缩替换的原文中检索（只读）。

- 参数：
  - `sessionId?: string`（省略=当前会话）
  - `query: string`（必填，1–300 字符；字面子串、不区分大小写）
  - `limit?: integer`（默认 10，范围 1–50）
- 返回：`{ ok, sessionId, external, busy, query, limit, compressedNodes, hits, truncated }`
  - `hits[]`：`{ seq, label, kind, snippet, record: { summarySeq, startSeq, endSeq } }`
    - `label`：角色标签（用户 / 助手 / 工具结果 / 注入消息 / 旧压缩摘要等）
    - `kind`：`text` / `reasoning` / `tool-call` / `tool-result` / `other`
    - `record`：该事件所属的压缩摘要 seq 与整条压缩记录的原范围
  - 检索按事件可读正文拼接后进行，跨内容块（例如同一条事件内的多个文本块/推理块与工具调用）的短语也能命中；只检索曾被压缩遮蔽的事件（含嵌套压缩），仍留在表层的消息不在此列。`truncated=true` 表示还有更多命中，可调大 `limit` 或改用更精确的 query。

### `context_compact_original`

按原范围回读压缩前原文（只读）。

- 参数：
  - `sessionId?: string`（省略=当前会话）
  - `start_seq: integer >= 0`（必填，来自摘要的“原范围”或 `context_compact_search` 的 `record.startSeq`）
  - `end_seq: integer >= 0`（必填，含，来自同一压缩记录）
  - `offset?: integer >= 0`（默认 0）
  - `max_chars?: integer`（默认 6000，范围 200–16000）
- 返回：`{ ok, sessionId, external, busy, startSeq, endSeq, recordStartSeq, recordEndSeq, summarySeq, nodeCount, offset, maxChars, totalChars, nextOffset, truncated, text }`
- 文本格式与 `context_compact_read` 一致（含 `[推理]` 块、工具调用与工具结果）；`start_seq` / `end_seq` 必须在同一条压缩记录的已遮蔽范围内（可以是整条记录或其中一段）；跨记录或未压缩范围返回 `not-compressed`。

## 4. HTTP 接口

基础路径：`/api/dsh-comfort/llm/surgery/`（旧前缀 `/api/dsh-comfort-by-llm/surgery/` 保留为兼容别名）。全部路由 `auth: 'required'`，响应 `cache-control: no-store`，POST 带同源校验。HTTP 路由仍为四条（`search` / `original` 作为 Agent 工具提供，支持可选 `sessionId` 跨会话只读）：

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/surgery/sessions` | — | 列出活会话；返回 `{ ok, count, sessions }`（HTTP 下 `current` 恒为 `false`） |
| POST | `/surgery/list` | `{ sessionId }` | 列出目标候选分段；`sessionId` 必填 |
| POST | `/surgery/read` | `{ sessionId, start_seq, end_seq, offset?, max_chars? }` | 读取正文并记录读取进度（按调用方作用域 + 目标会话 + 范围隔离）；兼容 `startSeq` / `endSeq` / `maxChars` 别名 |
| POST | `/surgery/apply` | `{ sessionId, segments, callId? }` | 批量替换；`sessionId` 必填；每段需 `confirm: true` 与 `impact`；不要求先经 `/surgery/read`；兼容 legacy 单段字段 `start_seq`/`end_seq`/`summary`/`confirm`/`impact` |

请求示例：

```json
POST /api/dsh-comfort/llm/surgery/read
{
  "sessionId": "session-33f5e83d-...",
  "start_seq": 6,
  "end_seq": 8,
  "offset": 0,
  "max_chars": 6000
}
```

```json
POST /api/dsh-comfort/llm/surgery/apply
{
  "sessionId": "session-33f5e83d-...",
  "callId": "external-call-20261219-1",
  "segments": [
    {
      "start_seq": 6,
      "end_seq": 8,
      "summary": "我刚刚做了：实现功能A。\n大致步骤：\n1. 运行测试 → 通过\n最终结果：功能A完成。",
      "confirm": true,
      "impact": "功能A已完成并验证；若需细节可用 context_compact_search 回查。"
    }
  ]
}
```

### HTTP 状态码与错误码

响应体都是 JSON，失败为 `{ ok: false, reason, error }`（`apply` 失败可能附带 `sessionId`、`applied` 等）。

| HTTP | reason |
|---|---|
| 200 | `ok: true` |
| 400 | `missing-session`, `bad-session-id`, `bad-range`, `bad-offset`, `bad-read-options`, `bad-call-id`, `empty-segments`, `too-many-segments`, `empty-summary`, `summary-too-long`, `unconfirmed`, `empty-impact`, `impact-too-long`, `not-shrinking`, `overlapping-segments`, `bad-query`, `empty-query`, `query-too-long`, `bad-limit`, `not-compressed` 及其他参数错误 |
| 404 | `session-not-live`（目标不在当前进程活会话中） |
| 409 | `disabled`, `target-busy`, `already-applied`, `compaction-active`, `open-turn-in-range`, `protected-in-range`, `unbalanced-range`, `not-on-surface`, `system-in-range`, `range-reversed`, `corrupt-surface` |
| 500 | `append-failed`, `internal-error`, `session-lookup-failed`, `session-list-failed`, `corrupt-log` |
| 503 | `surgery-unavailable`, `session-service-unavailable` |

> 表中为手术工具与 HTTP 路由的错误码并集：`bad-query` / `empty-query` / `query-too-long` / `bad-limit` / `not-compressed` / `corrupt-log` 由 `context_compact_search` / `context_compact_original` Agent 工具返回（这两个工具没有 HTTP 路由）；其余适用于对应工具与 HTTP 路由。

## 5. 错误与处置建议

| 现象 | 原因 | 处置 |
|---|---|---|
| `session-not-live` | 目标已关闭或不在当前 DSH 进程内存 | 在界面重新打开该会话，或改目标；不要尝试写已关闭会话 |
| `target-busy` | 目标有运行中 Agent 或未闭合 turn | `list`/`read`/`search`/`original` 可继续；等目标回合结束或让用户先停止目标回合后再 `apply` |
| `unconfirmed` / `empty-impact` / `impact-too-long` | 缺少显式确认或影响说明，或 impact 超过 500 字符 | 每段补 `confirm: true` 与一句 `impact`；不要把确认当形式 |
| `not-compressed` | 回读范围不在已压缩原文里，或起止跨了多条压缩记录 | 用摘要里的“原范围”或 `context_compact_search` 命中的 `record`；逐条记录回读 |
| `not-on-surface` / `already-applied` | 范围已被压缩/撤回/不在当前表层，或同 `callId` 已知该范围已替换 | 重新 `list` 取最新分段；不要重复提交旧范围 |
| `protected-in-range` / `unbalanced-range` / `open-turn-in-range` | 选了受保护节点、拆开工具配对或包含开放 turn | 只能用 `context_compact_list` 返回的候选段；不要手拼范围 |
| `not-shrinking` | 摘要估算（含摘要头与删减确认）不小于被替换范围 | 精简摘要或跳过该段；不要靠加长摘要“压缩” |
| `disabled` | 总开关或 `surgeryEnabled` 关闭 | 让用户在设置页开启上下文自压缩后再操作 |
| `session-service-unavailable` | 宿主 sessions 服务暂不可用 | 稍后重试或检查宿主状态 |

## 6. 给另一会话 Agent 的委托模板

```text
请先阅读 <当前仓库>/plugins/dsh-comfort/docs/surgery-operations.md。
用户已明确指派：对目标会话 <sessionId 或标题> 做上下文手术，只处理该会话。
按流程：context_compact_sessions 确认目标与空闲状态 → context_compact_list({ sessionId })
→（可选）用 context_compact_read 预览需要核对的分段（不强制读完）
→ 依据当前 surgeryPrompt 写摘要，并为每段填写 confirm: true 与 impact
→ context_compact_apply({ sessionId, segments })。
要求：目标忙碌时不要写入；只压缩 list 返回的候选分段；每段摘要必须基于你对当前会话上下文的理解；
保留原有受保护消息；压缩前明确确认删减影响；需要找回旧细节时用 context_compact_search 与
context_compact_original 回查；最后汇报 appendedCount、替换范围与 estimatedTokensFreed。
```

## 7. 已知限制

- 只支持活会话，不能跨 DSH 进程操作；目标会话在重启后失效。
- 外部写入的忙碌检查与追加在同一同步区段完成；若多个外部调用方同时写同一目标，仍建议用 `callId` 做幂等，并串行执行。
- 读取正文含 `[推理]` 块、文本、工具调用与工具结果；非文本内容块输出身份/元数据摘要（图片/文件引用只写 id 与显示名等，不展开二进制/附件内容；未知扩展块保留截断后的 JSON 摘要）。
- 读取覆盖进度（`fullyRead`）保存在 Host 内存的 surgery-service 中，仅作提示，不参与 apply 门槛；apply 可直接执行（仍受 confirm/impact/保护等校验）。
- `context_compact_search` 是字面子串检索（不区分大小写），不支持正则；按事件可读正文跨内容块匹配；只覆盖已被压缩遮蔽的事件，不检索仍留在表层的消息。
- `context_compact_original` 只能在单条压缩记录的已遮蔽范围内回读；嵌套压缩时旧记录仍可按其原范围回读。
- 检索与回读工具目前仅作为 Agent 工具提供（支持可选 `sessionId` 跨会话只读），未新增 HTTP 路由。
- token 数是按字符数估算，不是提供方分词器；真实计费以提供方为准。
- HTTP 接口没有独立鉴权 token；沿用 DSH 连接认证与同源校验，适用于已认证页面/客户端。外部无认证脚本无法直接调用是预期行为。
