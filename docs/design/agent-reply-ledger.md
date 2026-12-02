# 回信责任与 ask / send / reply 账本

> 状态：已实现，E2E 已验证（commit `b1ae06d`）。
> 决策：[ADR-0016](../adr/0016-reply-duty-and-event-driven-ledger.md)。相关：[ADR-0007](../adr/0007-herdr-subagents-live-in-hc-terminal-tree.md)、[ADR-0012](../adr/0012-agent-replies-are-sends.md)、[ADR-0014](../adr/0014-message-envelope-is-xml.md)。

## 目标

- 回信责任放在收件方：收到 `ask` 的 agent 自己保证回信。
- 等待方只看 hc 事件，不轮询目标状态。
- 模型可发三种类型：`ask` / `send` / `reply`；`notice` 只由扩展发。
- 通知先发成功、再销账；发不出去留账，等下一次事件。

## 消息类型

| type | 语义 | 谁发 | 账 |
|---|---|---|---|
| `ask` | 请求，期望对方回 `reply` | 模型 | 发送方记 outbound；接收方记 inbound |
| `send` | 单向消息，不需要回 | 模型 | 双方都不记 |
| `reply` | 对 `ask` 的回答 | 模型 | 接收方销 outbound；发送方销 inbound |
| `notice` | 扩展内部报告（blocked / error / exit / 放弃回信） | 只有扩展 | 收到 notice 销对应 outbound，不记 inbound |

- `ask` 带 `<note>`：输出不会自动回传，要回就用 `agent_ops send` 的 `type="reply"`。
- `send` / `reply` 不带这个 `<note>`。
- `notice` 不进 `agent_ops send` 的枚举；扩展直接走 `hc.send` 或本地 `pi.sendMessage`。
- 旧 `task` 不再解析；升级时所有 agent 一起重启（与 ADR-0014 同一取舍）。

## 两份账

每个目标/发送方一条记录，没有计数；一条 `reply` / `notice` 清掉对应整笔。

### outbound：我等谁回信

- 发出 `ask`（`agent` 拉起时的首条 prompt，或 `agent_ops send` 默认 `ask`）时建。
- 收到该目标的 `reply` → 销。
- 收到该目标的 `notice` → 静默销。
- 目标 `blocked` / `error` / `finished` / `removed`：扩展补一条本地 notice，发成功后销。
- 自己 `kill` 目标 → 销。

### inbound：我欠谁回信

- 收到 `ask` 时建，记发送方 id / name；同一发送方只留一条。
- 自己成功发出 `type="reply"` 给该发送方 → 销。
- `send` / `notice` 不销 inbound。
- 账只在进程内存里；`/reload`、`/new` 会丢失，不做持久化。

## 等待方：只看事件

订阅：

- 直接子终端：`children_of: self`。
- 非直接子终端：按目标单独订阅。
- `lost` / `missed`：重新订阅；快照只补 `blocked` / `error` / 已退出，不把「本来就 idle」当成新停止。

事件处理：

| hc 事件 | 动作 |
|---|---|
| `status` = `blocked` / `error` | 账还在 → 本地补 `It is blocked …` / `It hit an error …`，发成功后销 |
| `status` = `working` / `idle` / `done` | 不动账；`idle` / `done` 的收工提醒归收件方 |
| `finished` / `removed` | 一次性 `terminal.list` 核 id / 子树；真没了 → `It exited without replying.`，发成功后销 |
| `lost` / `missed` | 重新订阅，不退回轮询 |

删除的旧机制：

- `checkReplies`、`replyWatchTimer`、10 秒轮询、失败通知的轮询重试。
- `REPLY_WATCH_MS` 与「事件不可用就退回轮询」的分支。
- 通知失败不建定时器：留账，等下一次事件再试。
- 旧 core 没有 `events.subscribe` 时不再有「没回信」提醒；`reply` / `notice` 仍能销账。

## 收件方：`agent_before_settle` 自催

- inbound 只在收到 `ask` 时建；`send` / `reply` / `notice` 不进账。
- 第一次 `agent_before_settle`：
  - 找出 `nudged=false` 的账；
  - 标成 `nudged=true`；
  - 追加一条 `custom_message`（`customType = "agent-reply-reminder"`，`display: true`），列出每个发送方；
  - 返回 `{ entries, continue: true }`，让本轮继续跑一次。
- 提醒在 transcript 里显示为 `reply_reminder` 卡片（`extensions/lib/tui/reply-reminder.ts`）：
  ```
  reply_reminder  ↻ still owes a reply
  You still owe a reply to asker (aaaa). Use agent_ops send with type="reply" now.
  ```
- 第二次 `agent_before_settle`：不再 continue（每笔 `ask` 最多催一次）。
- `agent_settled`：仍有未回的账 → 逐条直接 `hc.send` 一条 `type="notice"`，正文 `I stopped without replying.`，然后清账；notice 不进自己的模型上下文。
- `agent_settled(aborted)`：`agent_before_settle` 被跳过，没催过的账直接发 notice 并清账。
- notice 发送失败：记日志并清账；对方可能已退出，由等待方的 exit 事件兜底。不做长期重试。

## 竞态与顺序

- 收件方强制续轮期间 hc 仍显示 `working`；等待方只在最终 settle 时看到 `idle` / `done`，而等待方不处理这两个状态。
- 收件方的 notice 在 `agent_settled` 发出；等待方的 exit notice 有一次性宽限。先到的 notice 销账，后到的不再补。
- 若等待方的 notice 先发、收件方的 notice 后到：等待方账已销，后者只作为普通消息显示，可接受。
- 收件方的 `hc.send` 与等待方的 hc 事件来自不同通道，不保证顺序；等待方不处理 `idle` / `done` 就是为了不在这里抢跑。

## 测试

单测（`tests/pi-herdr-agent.test.ts`）：

- A：`blocked` / `error` / exit 各只报一次；`idle` / `done` 不报；无事件时不轮询、不报；notice 到达销账；先发成功再销账。
- B：ask 入账；reply 销账；第一次 settle 催一次；第二次 settle 发 notice；强制轮里回了就不发；aborted 直接发 notice；notice 发送失败清账。
- 双 agent：合并回信、多发送方、A 与 B 同时重载、B 先发 notice 后退出。

E2E（2026-12，hc 终端 `verify-ledger-lgr3693`）：

- A：launch `ask` 带 note → 子 `agent_ops send type=reply` → 根收到 reply，无 notice。
- B：`agent_ops send` 不传 type → 默认 ask + note；子 reply 后无 notice。
- C：显式 `type=send` → 无 note、不欠账；子 idle 后根无 notice。
- D：子 idle/done 不由根侧抢报。
- E：收件方第一次 settle 追加 `reply_reminder` 卡片并多跑一轮，模型补 reply。
- E2：催过仍不回 → 收件方发且只发一条 `I stopped without replying.`。

## 边界

- 账本不持久化：`/reload`、`/new` 丢失，与旧实现一致。
- 旧 core / 旧版 agent 没有事件订阅时，只失去「没回信」提醒，不影响正常消息。
- `notice` 只由扩展发；模型不能通过 `agent_ops` 选择它。
