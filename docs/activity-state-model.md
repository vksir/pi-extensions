# 活动状态模型与扩展影响

> 速查文档。设计决策见 [ADR-0017](adr/0017-activity-state-and-osc-status.md)，测试方案见 [E2E 测试方案](e2e/activity-state.md)。

## 1. 三个层

| 层 | 载体 | 作用 |
|---|---|---|
| 内部状态 | `pi.events` 频道 + `lib/activity.ts` | 来源扩展发布快照，消费者用 `createActivityView()` 订阅 |
| 终端输出 | OSC 7501 + `lib/program-status.ts` | 把内部状态镜像成终端可见的 `working` / `done` / `idle` |
| 展示/通知 | `pi-notify` / `pi-title` / herdr app | 用派生状态决定通知、标题动画、侧边栏注意力 |

`pi.events` 是进程级 EventBus，`/reload` 后仍存在；它**不是** OSC。OSC 是输出协议，不承担内部通信。

## 2. 来源快照字段

| 字段 | 来源 | 含义 | 何时增加 | 何时清零 |
|---|---|---|---|---|
| `run` | 每个 `ActivityView` 自己监听 | pi 当前 run（`agent_start` → `agent_settled`） | `agent_start` | `agent_settled` / `session_shutdown` |
| `bgRunning` | `pi-bg` | 有 1 小时硬上限的有限 bg 任务数 | `bash_bg` / `codemode_bg` / 晋升任务开始 | 任务结束 / 被 kill / shutdown |
| `bgServices` | `pi-bg` | `service: true` 的常驻进程数 | service 任务开始 | 任务结束 / 被 kill / shutdown |
| `cronPending` | `pi-cron` | 已到期或有 backlog 的 cron job 数 | 到期、欠跑 | 投递后 / 删除 / Esc 作废 |
| `cronScheduled` | `pi-cron` | 仍有排期的 cron job 数（含 pending） | 创建 job | 删除 / 一次性 job 投递后 |
| `childrenWorking` | `pi-herdr-agent` | 子终端上报 `working` 的数量 | 子终端 status=working | status 变为其它 / 子终端退出 |
| `childrenLive` | `pi-herdr-agent` | 仍活着的子终端数量（含 idle/done/blocked） | 子终端 created/snapshot | 子终端 finished/removed / 订阅丢失 |

`hello` 频道：消费者在 `session_start` 发一次，来源扩展收到后重发当前快照；晚加载的消费者靠它补齐。

## 3. 派生字段

```ts
oscWorking  = run || bgRunning > 0 || cronPending > 0;
busyForCron = run || bgRunning > 0 || childrenWorking > 0;
taskWorking = oscWorking || busyForCron
            = run || bgRunning > 0 || cronPending > 0 || childrenWorking > 0;
keepAlive   = busyForCron || bgServices > 0 || cronPending > 0
            || cronScheduled > 0 || childrenLive > 0;
```

| 字段 | 一句话 | 消费者 | 不影响 |
|---|---|---|---|
| `oscWorking` | 父代理自己的 OSC 是否 working | `pi-herdr-agent` 的 OSC 适配器 | 子代理、service、未来 cron |
| `busyForCron` | cron 是否可以插入消息 | `pi-cron` | `cronPending`、service、未来 cron、idle 子代理 |
| `taskWorking` | 整棵任务树是否还有活 | `pi-notify`、`pi-title` | service、未来 cron、idle/done 子代理 |
| `keepAlive` | 进程是否必须保住 | `pi-herdr-agent` 空闲销毁 | 无；任何来源有活都为真 |

规律：

- `oscWorking` 是“本进程展示状态”。
- `busyForCron` 是“调度门禁”，所以含 `childrenWorking`，但不含 `cronPending`（否则自锁）。
- `taskWorking` 是两者的并集，用于“任务是否真的完成”。
- `keepAlive` 最宽：service、未来排期、idle 子终端都算保活。

## 4. 组合状态表

`1` = 有，`0` = 无。只列常见组合；派生字段按上面的公式计算。

| # | 场景 | run | bgRunning | bgServices | cronPending | cronScheduled | childrenWorking | childrenLive | oscWorking | busyForCron | taskWorking | keepAlive |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|
| 1 | 完全空闲 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | ❌ | ❌ | ❌ | ❌ |
| 2 | 对话进行中 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | ✅ | ✅ | ✅ | ✅ |
| 3 | 只有有限 bg 任务 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | ✅ | ✅ | ✅ | ✅ |
| 4 | 只有 service | 0 | 0 | 1 | 0 | 0 | 0 | 0 | ❌ | ❌ | ❌ | ✅ |
| 5 | cron 到期/欠跑 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | ✅ | ❌ | ✅ | ✅ |
| 6 | cron 未来排期 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | ❌ | ❌ | ❌ | ✅ |
| 7 | 子代理 working | 0 | 0 | 0 | 0 | 0 | 1 | 1 | ❌ | ✅ | ✅ | ✅ |
| 8 | 子代理 idle/done | 0 | 0 | 0 | 0 | 0 | 0 | 1 | ❌ | ❌ | ❌ | ✅ |
| 9 | 有限 bg + 子代理 working | 0 | 1 | 0 | 0 | 0 | 1 | 1 | ✅ | ✅ | ✅ | ✅ |
| 10 | cron pending + service | 0 | 0 | 1 | 1 | 0 | 0 | 0 | ✅ | ❌ | ✅ | ✅ |
| 11 | 子代理 working + service | 0 | 0 | 1 | 0 | 0 | 1 | 1 | ❌ | ✅ | ✅ | ✅ |
| 12 | 未来 cron + idle 子代理 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | ❌ | ❌ | ❌ | ✅ |
| 13 | bg 任务 + 未来 cron + idle 子代理 | 0 | 1 | 0 | 0 | 1 | 0 | 1 | ✅ | ✅ | ✅ | ✅ |
| 14 | service + idle 子代理 + 未来 cron | 0 | 0 | 1 | 0 | 1 | 0 | 1 | ❌ | ❌ | ❌ | ✅ |

注意：`childrenBlocked` / `childrenError` 目前没有进入快照；子代理卡在弹窗或以错误收场时，`childrenWorking=0`、`childrenLive=1`，表现同第 8 行。这是已知边界。

## 5. OSC 7501 适配器行为

位置：`extensions/lib/program-status.ts`，由 `pi-herdr-agent` 在 TTY/hc 环境安装。

| 内核写入 | `oscWorking` | 实际输出 | 备注 |
|---|---|---|---|
| `working` | 任意 | `working` | 原样 |
| `done` | ✅ | `working` | 记住 resting=`done` |
| `done` | ❌ | `done` | 原样 |
| `idle` | ✅ | `working` | 记住 resting=`idle` |
| `idle` | ❌ | `idle` | 原样 |
| `blocked` | 任意 | `blocked` | 原样，不补写 |
| `error` | 任意 | `error` | 原样，不补写 |
| `clear` | 任意 | `clear` | 原样；退出 |
| 从未见过 7501 | 任意 | 不写 | 终端不支持时不污染画面 |
| 无写入，活动从空闲变 working | ✅ | 补写 `working` | 用最近一次参数 |
| 无写入，活动从 working 变空闲 | ❌ | 补写 resting | 默认 `done` |

只改 `state=`，保留 `app` / `msg`；没有 `app=` 时补 `app=pi`。一次 write 多条 7501 会逐条处理。

## 6. cron 门禁

`canWake = currentCtx.isIdle() && !busyForCron`

| `busyForCron` | 有 due / backlog | 行为 |
|---|---|---|
| ❌ | 否 | 等待定时器 |
| ❌ | 是 | 投递最老的一条，起一轮；其余留到下次空闲 |
| ✅ | 任 | `backlog += 1`，推进排期，不插入；活动变空闲后再补一条 |
| 用户 Esc 中止 | 任 | 丢弃 backlog，不补跑 |

`cronPending` 进 `oscWorking` / `taskWorking` / `keepAlive`，但**不进** `busyForCron`。

## 7. 通知、标题、销毁

### pi-notify

| `taskWorking` | service | idle 子代理 | 结果 |
|---|---|---|---|
| ✅ | 任意 | 任意 | 不通知 |
| ❌ | 有 | 任意 | 通知 |
| ❌ | 无 | 有 | 通知 |
| ❌ | 无 | 无 | 通知 |

另：`aborted`、非 TUI、`PI_AGENT_ID` 子 agent 会话、settings 禁用一律不通知。通知在 settle 后 `setTimeout(0)` 再判断，避免抢在 cron / bg 起下一轮之前。

### pi-title

| 状态 | 标题动画 |
|---|---|
| run | 动画 |
| 有限 bg 任务 | 继续动画 |
| cron pending | 继续动画 |
| 子代理 working | 继续动画 |
| service / 未来 cron / idle 子代理 | 停止 / 恢复原标题 |

### 空闲销毁（pi-herdr-agent）

| `keepAlive` | `ctx.isIdle()` | 行为 |
|---|---|---|
| ✅ | 任意 | 不计时 / 重置 |
| ❌ | ❌ | 不计时 |
| ❌ | ✅ | 开始或继续倒计时；`hc.list` 失败按忙处理 |

## 8. 扩展影响总表

| 扩展 | 角色 | 读取 | 写入 / 影响 | 具体行为 |
|---|---|---|---|---|
| `pi-bg` | 来源 | — | `bgRunning` / `bgServices` | 发布任务计数；普通任务 1h 上限；service 无上限、不计 working、仍保活 |
| `pi-cron` | 来源 + 消费者 | `busyForCron` | `cronPending` / `cronScheduled` | 定时器 / settle / 活动变空闲都走 `canWake`；忙时只 backlog；一次空闲补一条 |
| `pi-herdr-agent` | 来源 + 消费者 + 输出 | `keepAlive`；`oscWorking` | `childrenWorking` / `childrenLive`；OSC 7501 | 发布子终端状态；空闲销毁；安装 OSC 适配器；不改写 done；父 OSC 不跟随子代理 |
| `pi-notify` | 消费者 | `taskWorking` | OSC 777/99 或 Windows toast | 任务级仍有活则不通知；service/idle 子代理不压 |
| `pi-title` | 消费者 | `taskWorking` | OSC 0 标题 | 标题动画跟随任务级 working；不跟踪子会话 run，只看来源快照 |
| `pi-progress` | 无 | — | widget + custom entry | 按轮次清空，progress 是“本轮进展” |
| `pi-context` | 无 | — | 一次空转 turn | 触发后自然进入 run/working |
| `pi-token-stats` | 无 | — | footer + SQLite | 统计用量，不参与状态 |
| `pi-btw` | 无 | — | 新 pi | 新进程有自己的 ActivityState |
| `pi-skill-visibility` | 无 | — | 系统提示词 | 不影响状态 |
| `pi-windows-fix` | 无 | — | 工具入参 | 不影响状态 |
| `pi-balance` | 无 | — | 命令 | 不影响状态 |

## 9. 不变量

1. OSC 7501 不是内部总线；内部通信只走 `pi.events`。
2. `cronPending` 永远不进 `busyForCron`，否则 cron 自锁。
3. `service` 永远不进 `oscWorking` / `busyForCron` / `taskWorking`，只进 `keepAlive`。
4. 父代理的 `oscWorking` 不因 `childrenWorking` 改变；`taskWorking` 会因 working 子代理为真。
5. `createActivityView` 必须在本扩展的 `agent_settled` handler 之前创建，保证 settle 时 `run` 已落 false。
6. `keepAlive` 为真时不做空闲销毁；`hc.list` 失败按忙处理。
7. 适配器只在见过内核 7501 后才补写；`blocked` / `error` / `clear` 不被活动状态覆盖。

## 10. 测试映射

| 测试 | 覆盖 |
|---|---|
| `tests/activity.test.ts` | 派生公式、非法计数、监听器隔离、dispose、hello |
| `tests/program-status.test.ts` | done/idle 改写与补写、多 7501、重复 install、blocked/error/clear、未见不写 |
| `tests/pi-bg.test.ts` | service 参数与计数、1h 上限、晋升任务上限、service 状态标记 |
| `tests/pi-cron.test.ts` | bg 忙时 backlog、活动变空闲补一条、Esc 丢弃 backlog |
| `tests/pi-notify.test.ts` | taskWorking 抑制、service/idle 子代理不压、aborted/非 TUI/子 agent 静默 |
| `tests/pi-title.test.ts` | bg / cron pending / working 子代理启动动画；service / 未来 cron / idle 子代理不启动；结束恢复；session_start 不写标题 |
| `tests/pi-herdr-agent.test.ts` | children 状态、keepAlive 销毁、done 不再改写 |
| `docs/e2e/activity-state.md` | herdr-app + hc E2E 场景与实测记录 |
