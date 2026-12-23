# agent 消息走 hc 文档收件箱，不再打进终端输入框

## 背景

消息一直由 `hc` 的 `terminal.send` 投递：粘贴文本 + 回车，落进目标终端的输入框。这会和人类共享同一个输入面：

- hc 会等输入框草稿（默认最多 60 秒，可用 `draft_wait` 调短），超时后把消息接在草稿后面回车；
- pi 先分派扩展命令（`/cron`、`/agent`、`/bg`……），再分派内置斜杠命令（`/model`、`/name`、`!`……），最后才发 `input` 事件；
- 于是 `/cron list` 的草稿被拼成 `/cron list <hc ...><agent_message ...>`，按 `/cron` 的 args 执行，消息被吞，命令还带着脏参数跑了一遍；
- 现有 `splitDraftFromEnvelope` 只能兜住走到 `input` 的普通输入，对扩展命令与内置命令无能为力；`terminal.send` 也没有“遇到草稿就放弃”的选项。

也考虑过重试：必须先给信封加 id、回 ack、超时重发并去重；即使补全，第一次发送对用户命令的污染已经发生，草稿还在时重试仍可能继续被吞。

## 决策

- 每个 agent 在 hc core 上有一个文档收件箱 `am.<agentId>`（文档名按 hc 规则压成 32 位以内小写安全名）。
- 发送方 `doc.get` 读当前数组与 version，追加 `{ id, text }`（`text` 是完整 `<agent_message>` 信封）后 `doc.set` 写回；`conflict` 就重读重试。
- 接收方在 `session_start` 后订阅 `events.subscribe({ docs: ["am.<id>"] })`，收到 `doc` 事件（或 `snapshot` / `missed`）就 `doc.get` 取队列，逐条交给与 `input` 共用的 `handleEnvelope`（同一个卡片、同一个 `pi.sendMessage(..., { deliverAs: "steer", triggerTurn: true })`、同一套回信台账），再用 CAS 把文档写成 `null` 清空。冲突重读时按文档内 message id 跳过已投递的条目。
- 订阅成功后在自己终端写 label `pi.agent.inbox=doc1`；发送方只在目标带该 label 时走文档，否则退回 `terminal.send`。刚由同代代码拉起的子 agent 直接走文档（消息会留在文档里等它启动后 drain）。
- 旧 core 没有 `doc.get` / `doc.set`（`method_not_found` / `unsupported` / `needs_update`）时缓存不支持并退回 `terminal.send`，收端继续由 `input` hook（含 `splitDraftFromEnvelope`）兜底。
- 根的会话 id 变化（`/new`、`/resume`）后重订新 id 的收件箱文档；收件箱读取 / 订阅断线按 5 秒重连，不轮询。
- 文档是 core 级持久存储，单文档上限 1 MiB；文档清空写 `null` 后版本号仍保留，这是 hc 语义。

## 被否决的选项

- **给自研命令注册包装器，从 args 里剥信封再转投递**：救不了 pi 内置斜杠命令，而且脏命令仍会执行一次。
- **让 hc 的 `draft_wait` 更短或为 0**：只是更早把消息粘到草稿上，合并行为没变。
- **靠读屏判断有没有草稿后再发**：读屏与发送之间有竞态，且 hc 不提供“有草稿就取消发送”。
- **重试 + ack + 去重**：需要额外的回执通道与幂等表，修不回被污染的命令执行，也不能阻止草稿存在时继续被吞。
- **本地文件 / Unix socket 收件箱**：要多一套目录、锁、清理与跨机限制；hc 文档已经提供原子写、乐观锁、事件推送和跨进程可见性。

## 后果

- agent 消息不再碰终端输入框：不抢焦点、不污染草稿、不会被任何 `/` 命令吞掉，也不受 draft wait 延迟。
- 消息在目标短暂离线时留在文档里，等它启动或重连后补投；代价是投递为 at-least-once：在 `pi.sendMessage` 之后、清空文档之前崩溃，重启后可能重复投递一次。
- 文档按 agent id 累积版本墓碑，长期运行会留下少量空文档记录。
- 新旧版本混跑安全：旧 agent 没有 `pi.agent.inbox` label，新发送方退回 `terminal.send`；新 agent 仍保留 `input` 通道接收旧发送方的消息。
- 旧 core 上仍可能存在“草稿 + 命令”吞消息问题，只在兼容回退路径里。
- 实现与测试见 `extensions/pi-herdr-agent.ts`、`extensions/lib/hc.ts`、`tests/pi-herdr-agent.test.ts` 与 `tests/hc.test.ts`。
