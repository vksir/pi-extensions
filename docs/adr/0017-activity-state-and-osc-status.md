# 活动状态统一到 `pi.events`，OSC 7501 只做输出适配

> 状态字段、组合表与扩展影响速查见 [activity-state-model](../activity-state-model.md)。

## 背景

状态相关逻辑此前散在四个地方：

- pi 内核按 run 写 OSC 7501（`working` / `done` / `idle` / `blocked` / `error`）；
- `pi-herdr-agent` 在子 agent 的 stdout 上把 `done` 改写成 `idle`；
- `pi-bg` / `pi-cron` 通过 `globalThis["vksir.pi-activity"]` 登记拉取式“忙探测”，只供空闲销毁读取；
- `pi-notify` / `pi-title` / `pi-cron` 各自看 `agent_settled` / `ctx.isIdle()`。

结果：

- 同一个 settle，根 agent 是 `done`、子 agent 是 `idle`；这个差异靠在 stdout 上做字符串替换维持；
- bg 任务 / 待触发 cron 期间，OSC 仍可能显示 `done`，通知也可能提前发；
- cron 只看 `ctx.isIdle()`，不知道 bg / 子 agent 还在工作，可能在已有工作时插话；
- 探针只能回答“忙不忙”，无法区分任务、服务、排期、子终端，也无法在状态变化时通知消费者。

本 ADR 把这套状态收敛成一个进程级 `ActivityState`，OSC 7501 只作为它的一个输出适配器。

## 决策

### 1. 唯一内部状态源：`lib/activity.ts` + `pi.events`

`pi.events` 是 pi 的进程级 EventBus，ResourceLoader 持有它，`/reload` 后仍然存在；扩展卸载时订阅自动清理。来源扩展发布快照，消费者用 `createActivityView()` 各持一份本地视图：

| 频道 | 来源 | 字段 |
|---|---|---|
| `vksir:activity:bg` | `pi-bg` | `running`（有限任务）、`services`（常驻服务） |
| `vksir:activity:cron` | `pi-cron` | `pending`（到期/欠跑）、`scheduled`（未来排期） |
| `vksir:activity:children` | `pi-herdr-agent` | `working`、`live` |
| `vksir:activity:hello` | 任意消费者 | 请求来源重发当前快照 |

`run` 由每个视图自己监听 `agent_start` / `agent_settled` 维护。视图在 `session_start` 发一次 hello，晚加载的消费者也能补齐。

删除 `globalThis["vksir.pi-activity"]` 的拉取式探针。

### 2. 派生字段

```ts
oscWorking  = run || bgRunning > 0 || cronPending > 0;
busyForCron = run || bgRunning > 0 || childrenWorking > 0;
taskWorking = oscWorking || busyForCron
            = run || bgRunning > 0 || cronPending > 0 || childrenWorking > 0;
keepAlive   = busyForCron || bgServices > 0 || cronPending > 0
            || cronScheduled > 0 || childrenLive > 0;
```

消费者：

- `oscWorking`：`pi-herdr-agent` 的 OSC 7501 适配器。
- `busyForCron`：`pi-cron` 的定时器 / backlog / 活动变空闲唤醒；**不包含 `cronPending`**，否则 cron 会自己卡死自己。
- `taskWorking`：`pi-notify` 的完成通知抑制、`pi-title` 的标题动画。它比 `oscWorking` 宽，含正在工作的子代理；不含 service、未来排期、idle 子终端。
- `keepAlive`：`pi-herdr-agent` 的空闲销毁；service、未来排期、idle 子终端都只保活，不算 working。

### 3. OSC 7501 输出适配器：`lib/program-status.ts`

pi 没有设置 7501 的扩展 API，因此只做一层 stdout 适配：

- 内核写 `working`：原样放行；
- 内核写 `done` / `idle`，但 `oscWorking` 为真：改成 `working`，并记住原本的 resting 状态；
- 活动结束：补写原来的 `done` / `idle`；
- `blocked` / `error` / `clear`：原样放行，不允许活动状态盖住弹窗、错误或退出；
- 没见过内核写过 7501 时不凭空写：终端不支持时不能污染画面；
- 只改 `state=`，保留 `app` / `msg` 等参数；
- 只在 `pi-herdr-agent` 加载、且 `process.stdout.isTTY` 时安装。普通终端仍保留 pi 原生 run 状态。

### 4. bg：`service` 参数 + 1 小时硬上限

- `bash_bg` / `codemode_bg` 新增可选 `service: true`。
- 普通任务：从任务开始计时，**3600 秒硬上限**；到点 abort、标记 failed、回传 `Stopped after the 1-hour background task limit...`。
- 前台晋升任务：1 小时从原始调用开始算，不是从晋升开始。
- `service: true`：没有这个上限，不参与 `oscWorking` / `busyForCron`，但仍占并发名额、仍进 `keepAlive`、结束仍回传。
- 不加配置项。`maxTaskRuntimeMs` 只是 `RegisterPiBgOptions` 的单测测试缝，生产不传。

### 5. cron：唤醒而不是插话

cron 的目的仍是“没活时把 agent 叫醒”，不是“有活时插一条”。

- 定时器到期、`/cron` 创建循环任务、`agent_settled` 后补 backlog、活动状态从 busy 变空闲：统一走 `canWake()`。
- `canWake = currentCtx.isIdle() && !busyForCron`。
- 忙时只 `backlog += 1` 并推进排期；一次空闲只补一条，签收后起新一轮。
- `cronPending` 进 `oscWorking` / `keepAlive`，但不进 `busyForCron`。
- 用户 Esc 中止：丢弃 backlog，不补跑。

### 6. herdr-agent：不再改写 done

- 删除 `rewriteDoneStatus` / `patchSettledStatus`。
- 子 agent 保留原生 `done`；herdr app 的 `mods/agents` 已经把没有 pane 的子 agent 显示为 `idle`（它把结果报告给父代理，父代理的 `done` 才是新闻）；有 pane 的子 agent 保留自己的 `done`。
- 父代理的 `oscWorking` **不含** `childrenWorking`；父 OSC 不跟随子代理。
- 子终端状态发布到 `vksir:activity:children`：`working` 进 `busyForCron`，`live` 进 `keepAlive`。
- 空闲销毁改读 `activity.state.keepAlive`；本地 `liveChildren` 与 `hc.list` 仍保留兜底。
- 删除 `lib/subagents.ts` 与 `@tintinweb/pi-subagents` 的 `globalThis` 注册表兼容。

## 来源语义表

| 来源 | 进 `oscWorking` | 进 `busyForCron` | 进 `taskWorking` | 进 `keepAlive` |
|---|---|---|---|---|
| pi run | ✅ | ✅ | ✅ | ✅（经 `busyForCron`） |
| 有限 bg 任务 | ✅ | ✅ | ✅ | ✅ |
| bg service | ❌ | ❌ | ❌ | ✅ |
| cron 到期 / 欠跑 | ✅ | ❌ | ✅ | ✅ |
| cron 未来排期 | ❌ | ❌ | ❌ | ✅ |
| 子终端 working | ❌ | ✅ | ✅ | ✅ |
| 子终端 idle / done | ❌ | ❌ | ❌ | ✅ |

## 被否决的选项

- **让所有扩展监听 OSC 7501**：OSC 是程序写给终端的输出协议，没有读取/订阅 API，依赖终端支持，且多写者会互相覆盖；内部状态必须用 `pi.events`。
- **保留 `globalThis` 忙探测**：只能回答布尔值，无法区分任务 / 服务 / 排期 / 子终端，也无法推送变化。
- **cron 用 `oscWorking` 做门禁**：`oscWorking` 含 `cronPending`，会自锁；且它包含 service 以外的展示语义，不适合做调度门禁。
- **通知直接用 `oscWorking`**：它不含正在工作的子代理，父代理收工时子代理还在跑也会发“完成”；通知应看更宽的 `taskWorking`。
- **cron 只要存在就 working**：一个 15 分钟后才触发的 job 会让 agent 永久 working，通知永不发、标题一直转。
- **所有 bg 都算 working**：`bash_bg` 也会被用来跑 dev server；没有 service 标记时会永久 working。
- **按命令名/超时/运行时长推断 service**：不可靠；唯一可靠的是模型显式声明。
- **继续改写子 agent 的 done**：把展示层的“子代理不看未读”塞进协议层，破坏 hc 原始状态，且 `startsWith` 替换在 `/reload` 与格式变化下会静默失效。
- **父 OSC 跟随子代理**：父进程明明 idle，还会一直 working；被 `destroy_time: 0` 的子 agent 永久钉住。

## 后果与边界

- `service` 任务可以永久运行；它会阻止空闲销毁，但不会阻止通知 / OSC done。要收尾用 `/bg kill`。
- cron 在长 bg 任务或 working 子代理期间会等待；这是“有活时别叫醒”的预期行为，长任务期间不会积攒多条消息，backlog 合并后一次补一条。
- OSC 适配器只在 herdr/hc TTY 安装；普通终端仍显示 pi 原生 run 状态。若要把普通终端也纳入，应把安装点移到 `pi-bg` 或单独的 status 扩展，并补 E2E。
- `pi-title` 的标题动画现在读 `taskWorking`；它不跟踪子会话的 `run`，只看来源快照。
- `/reload` 时新适配器替换旧适配器；旧 wrapper 从符号里取原始 write，不会层层包装。
- 测试覆盖见 [activity-state E2E 测试方案](../e2e/activity-state.md)；字段与组合速查见 [activity-state-model](../activity-state-model.md)。

## 退场条件

- pi 若提供扩展可调用的 `setProgramStatus` / 状态钩子，删除 `lib/program-status.ts` 的 stdout 包装，改用官方 API。
- herdr app 若支持按“子代理无 pane”忽略 tab 注意力，可删除对 agents mod 行为的依赖说明；扩展仍不改写 done。
- 若 pi 给 `bash` / `codemode` 提供内建运行时长上限或 service 语义，删除 pi-bg 的 3600 秒计时器。
