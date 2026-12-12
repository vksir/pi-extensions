# progress 的 widget 只在活动状态机重新进入 working 时清空

## 背景

`pi-progress` 原来在 `agent_start` 时清空 widget 并把轮次加一。`agent_start` 是低层 run 的开始，
不是「这一次工作重新开始」：429 这类报错会结束当前 run 并自动重试，重试会再触发一次
`agent_start`，而整棵树从未空闲（`agent_settled` 仍未来）。结果是报错前的进展被逐次擦掉，
模型恢复后往往不会再报一遍，widget 就空了 —— 而这个 widget 的价值恰恰是「它停在哪里」。

## 决策

- 清空与轮次递增只由 `lib/activity` 的活动状态驱动：订阅 `ActivityView.onChange`，
  在 `taskWorking` 从 false 变 true 时清空 widget 并 `round += 1`；true → false 不做任何事
  （轮次结束后保留最后一批，方便人回看）。
- 用 `taskWorking` 而不是 `oscWorking` / `busyForCron`：它与完成通知、标题动画同一口径
  （本进程 run、有限 bg 任务、待触发 cron、正在工作的子终端）。还有活时就没有新轮次，
  `/progress` 的分组与 widget 的生命周期因此始终一致。
- `session_start` / `session_shutdown` 仍然清空 widget（跨会话不残留）；轮次编号继续接着
  会话里已有的最大轮次。

## 被否决的选项

- **继续按 `agent_start` 清空**：重试、最终尝试恢复、压缩后重试都会重复触发，进展被误擦。
- **按 `agent_end` / `agent_settled` 清空**：settle 只是空闲，不是新工作开始，widget 会常年空白。
- **只改清空、让轮次仍按 `agent_start` 递增**：同一次工作会被拆进多个轮次，
  而 widget 里又混在一起，`/progress` 的分组与人看到的东西对不上。

## 后果与边界

- 报错重试期间 widget 保留报错前的进展，模型继续报告时直接续在后面。实测两条路径：重试后成功、
  重试次数耗尽后 `state=error`，widget 都还在（同一个假的 OpenAI 端点先回工具调用、再回 429）。
- 有 bg 任务 / working 子终端时，用户发的新消息不会开新轮次，上一轮的进展继续显示在 widget 上；
  这与 GLOSSARY 里「轮次 = 从空闲被叫醒到收工」的定义一致。
- 进程被错误终止后重启（resume）时 widget 仍是空的：`session_start` 只清空，不恢复历史进展；
  历史记录本来就在会话里，用 `/progress` 看。
