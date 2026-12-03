# 结束 agent 的动作叫 kill，stop 只表示这一轮结束

> **部分被取代**：通知 `It stopped without replying.` 不再由等待方在 `idle` / `done` 时发；停住提醒改由收件方在 `agent_before_settle` 里处理，见 [ADR-0016](0016-reply-duty-and-event-driven-ledger.md)。`kill` / `exited` / `stopped` 的命名结论仍然有效。

## 背景

`agent_job` 的第三个动作曾经叫 `kill`，`agent-messaging-redesign` 那轮改成了 `stop`（历史设计，已被后续 ADR 取代）。改名之后 `stop` 一词承担了三件事：

| 出现的对方 | 实际含义 |
|---|---|
| `agent_job stop` 动作 | 结束一个后代 agent（先 ctrl+d 请它自己退出，宽限内没走再 `hc.kill` 硬杀） |
| 通知 `It stopped without replying.` | 目标这一轮干完了（`idle` / `done`），进程还活着，还能 `send` 过去 |
| 动作返回 `Stopped agent 7f3a.` | 上表第一行执行完了 |

模型读到的三句话都用 stop，却指两件完全不同的事：一件事让终端消失，另一件事说明对方只是暂时不干活。它没有别的线索区分，读 「Stopped agent 7f3a.」 和 「It stopped without replying.」 只能靠猜。

## 决策

- **`stop` 让给「这一轮结束」**：`WorkState` 的 `stopped`、通知 `It stopped without replying.`、代码里的 `stoppedBody` / `stoppedWithoutReply` 都不动——它们说的都是同一件事：这一轮停了、进程还在。
- **动作改回 `kill`**：`agent_ops` 的第三个动作叫 `kill`，返回 `Killed agent 7f3a.`，报错说 "only your own subtree can be killed"。它仍然是先礼后兵（ctrl+d 最多两下，各 5 秒宽限，再 `hc.kill`）：名字只讲结果，不讲手法。
- **`exited` 留给进程消失**：通知 `It exited without replying.` 与报错 `agent '7f3a' has exited.` 说的是终端没了，此时唯一能做的只有按 id `resume`。
- **三个词一一对应**：`kill` = 我结束它，`exited` = 它自己没了，`stopped` = 它这一轮干完了。三者互不重叠。
- **工具名同步收口**：`agent_job` → `agent_ops`，`bg_job` → `bg_ops`。两个工具都是「动作 + 参数」的多动作工具，`job` 只描述了手上那个对象（子 agent / 后台任务），`ops` 描述的是工具本身。`bg_ops` 的描述同步从 `stop` 改成 `kill`，同一套词表。

## 被否决的选项

- **把通知改成 `It finished its turn without replying.`，动作留 `stop`**：也能分开，但 `stop` 仍然是「我结束了它」这个含义，而 `stopped` 仍然是「它这一轮停了」；句子长了 11 个字符，歧义只从词级挪到了句级。
- **动作叫 `terminate` / `end`**：与 `hc kill`、`/bg kill`、`bg_ops kill` 三处已有的叫法不一致，模型要在两套词之间做映射。`kill` 本来就是这套系统里「结束一个终端」的词。
- **给动作加 `force` 参数区分「请它退出」与「硬杀」**：手法是实现细节，宽限期只有 5 秒；暴露成参数只会让模型多一个没用过的旋钮。
- **保留 `agent_job` / `bg_job` 工具名**：`job` 在 `pi-cron` 里指的是「用户排定的一段 prompt」，旧 `bg_job` 工具名里指的是「后台任务」，两个领域同名不同义，所以工具名改用 `ops`。任务本体仍叫 bg job，引用写作 `bg_job <id>`。

## 后果

- 旧名不兼容：`action: "stop"` 现在不在枚举里，会直接被 schema 拒绝；`agent_job` / `bg_job` 两个工具名消失。只有本仓库自己的提示词与文档引用它们，没有外部契约。任务引用仍写作 `bg_job <id>`，那是任务前缀，不是工具名。
- 工具名收口不等于任务改名：后台任务本体仍叫 bg job，引用写作 `bg_job <id>`；`bg_ops` 只表示工具本身。
- 常驻体积不变：`stop` → `kill`、`agent_job` → `agent_ops`、`bg_job` → `bg_ops` 都是同长度替换。
- 「等回信」的两种结局现在各有专名（`exited` / `stopped`），`blocked` / `error` 另有通知，四条路径在文案层不再互相借用动词。
