# 回信责任在收件方，等待方只看事件

> **传输通道已更新**：消息投递后来改成 hc 文档收件箱（[ADR-0019](0019-agent-messages-travel-via-hc-doc-inbox.md)）；旧 core / 旧对端仍退回 `terminal.send`。本文关于台账与回信责任的结论不变。

## 背景

ADR-0014 把台账按消息计数：出站一条 +1，入站 `reply` 一条 −1。实际协作里被派活的一方常把几条任务合成一条结论回，账永远减不到零；于是它停住时，扩展还在替它数「没回」。

更糟的是，等待方（A）在每次 `working → idle` 时都补一条 `It stopped without replying.`。cron 驱动的目标每 5 分钟自己醒一次，通知也就每 5 分钟一条；通知本身又会让 A 以为目标出故障，再发消息去「救」，形成正反馈。

实测（会话 `01a2358a`，目标 `c1ec2f`）：同一句通知连续出现 5 次，间隔与 `*/5 * * * *` 完全对齐；期间目标回过信，账上却仍有未销的笔数。

把回信责任放回收件方（B）才是对的：B 知道自己收到了哪些 `ask`、有没有回；B 的 `agent_before_settle` 能在收工前把自己拉回来补一条回复。等待方只负责两件事：记住「我发过 ask」，以及消费 hc 的终端事件判断对方是否还能回。

## 决策

- **消息类型收敛为三种**：`ask`（要回）、`send`（不用回）、`reply`（回答）。`notice` 保留为扩展内部的第四种信封类型，模型不可发。
- **每个 agent 两份账**，都是一个目标/发送方一条，没有计数：
  - outbound：我发出的 `ask`，还没收到 `reply` / 对方 `notice`。收到任一即销；目标 `blocked` / `error` / 退出时补一条 notice，发成功后销。
  - inbound：我收到的 `ask`，还没回。成功发出 `reply` 即销；收工前 `agent_before_settle` 催一次，第二次收工仍不回就发 notice 并销。
- **等待方只看事件，不轮询**：`blocked` / `error` 由 A 处理；`finished` / `removed` 时做一次 `terminal.list` 核 id，补 `It exited without replying.`。`idle` / `done` 由 B 自己负责，A 不抢跑。
- **先通知、再销账**：本地通知真的发出去才销；发不出去留账，等下一次事件。不建重试定时器。
- **B 的放弃通知由扩展直接 `hc.send`**：类型 `notice`，不进 B 自己的模型上下文；对方可能已退出，发不到就放弃，由 A 的退出事件兜底。

## 被否决的选项

- **等待方在 `idle` / `done` 上提醒**：正是这次泛洪的来源；cron 目标每次醒来都会触发。
- **保留消息计数**：合并回信永远对不上；一条 `reply` 销整笔才符合实际。
- **只加 `told` 防重复、账继续挂着**：通知不重复了，但退出时还会补一条错误的「没回信」。
- **保留 10 秒轮询兜底**：有事件时本来就是零轮询；为旧 core 留轮询会把「不监听对方状态」的性能目标让掉。
- **通知先销账再发**：通知失败时账已丢，等待方永远收不到。
- **B 跨进程发 `send` 当作「我停了」**：`send` 是单向消息，收件方无法和「回答」区分；必须用内部 `notice`。
- **把回信匹配到具体 ask**：协议里没有任务 id，模型也不会回填；按发送方整笔销已经够用。

## 后果

- 旧 `task` 不再解析：升级时所有 agent 一起重启（同 ADR-0014）。
- 一条 `reply` 结清同一目标的所有未回 `ask`；一条 `notice` 也如此。宁可少报，不让账永远挂着。
- 没有 `events.subscribe` 的旧 core 不再有「没回信」提醒；`reply` / `notice` 仍能销账。
- B 的账本只在进程内存里；`/reload`、`/new` 丢失，与 A 对等，不做持久化。
- B 的提醒文案（`agent_before_settle`）与放弃通知是模型可见的，改动需过 `docs/prompt-review.md`。
- 实现与测试见 `extensions/pi-herdr-agent.ts`、`extensions/lib/tui/reply-reminder.ts` 与 `tests/pi-herdr-agent.test.ts`。
