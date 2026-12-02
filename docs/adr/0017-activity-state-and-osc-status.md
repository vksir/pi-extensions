# 活动状态统一到 `pi.events`，OSC 7501 只做输出适配

## 背景

状态相关逻辑此前散在四处：

- pi 内核按 run 写 OSC 7501；
- `pi-herdr-agent` 在子 agent 的 stdout 上把 `done` 改写成 `idle`；
- `pi-bg` / `pi-cron` 通过 `globalThis["vksir.pi-activity"]` 登记拉取式忙探针，只供空闲销毁读取；
- `pi-notify` / `pi-title` / `pi-cron` 各自看 `agent_settled` / `ctx.isIdle()`。

结果是：bg 任务 / 待触发 cron 期间 OSC 可能显示 `done`，通知可能提前发；cron 不知道 bg / 子 agent 还在工作，可能插话；探针只能回答布尔值，无法区分任务、服务、排期、子终端，也不能在变化时通知消费者。

## 决策

- 用 `pi.events` 上的 `ActivityState` 作为唯一内部状态源，删除 `globalThis` 探针。来源扩展（pi-bg / pi-cron / pi-herdr-agent）发布 `bgRunning` / `bgServices` / `cronPending` / `cronScheduled` / `childrenWorking` / `childrenLive`；消费者用 `createActivityView()` 订阅，并在 `session_start` 发 hello 补齐快照。
- 派生四个字段，每个字段的公式与消费者写在 `extensions/lib/activity.ts` 的注释里：
  - `oscWorking`：父代理自己的 OSC 是否 working，只看本进程；
  - `busyForCron`：cron 的唤醒门禁，含 `childrenWorking`，不含 `cronPending`；
  - `taskWorking`：任务级 working，给完成通知与标题动画；
  - `keepAlive`：进程是否必须保住，service / 未来排期 / idle 子终端都只保活。
- 新增 `lib/program-status.ts` 作为唯一的 OSC 7501 输出适配器：`oscWorking` 期间把内核的 `done` / `idle` 压成 `working`，活动结束补写原状态；`blocked` / `error` / `clear` 原样放行；只在 `pi-herdr-agent` 的 TTY/hc 环境安装。
- `bash_bg` / `codemode_bg` 增加 `service: true`：普通任务 1 小时硬上限；service 无上限、不参与 working、仍保活。
- cron 继续做“没活时叫醒”，而不是“有活时插话”：`canWake = ctx.isIdle() && !busyForCron`；忙时只 backlog，一次空闲补一条；`cronPending` 只进 working / keepAlive，不进 `busyForCron`。
- 子 agent 恢复原生 `done`，删除 stdout 改写；herdr app 的 agents mod 负责把无 pane 子 agent 显示为 `idle`。父代理的 `oscWorking` 不跟随 `childrenWorking`。
- 删除 `lib/subagents.ts` 与 `@tintinweb/pi-subagents` 兼容。

## 被否决的选项

- **让所有扩展监听 OSC 7501**：OSC 是输出协议，没有读取/订阅 API，依赖终端支持，多写者会互相覆盖；内部状态必须用 `pi.events`。
- **保留 `globalThis` 忙探针**：只能回答布尔值，无法区分任务 / 服务 / 排期 / 子终端，也无法推送变化。
- **cron 用 `oscWorking` 做门禁**：它含 `cronPending`，会自锁；也不适合承担调度语义。
- **cron 只要存在就 working**：未来排期会让 agent 永久 working，通知永不发。
- **所有 bg 都算 working**：dev server 会永久 working；唯一可靠的是显式 `service`。
- **继续改写子 agent 的 done**：把展示层的“子代理不看未读”塞进协议层，破坏 hc 原始状态，且格式变化时会静默失效。
- **父 OSC 跟随子代理**：父进程明明 idle 还会一直 working；被 `destroy_time: 0` 的子 agent 会永久钉住。

## 后果与边界

- `service` 任务可以永久运行，会阻止空闲销毁，但不阻止通知 / OSC done；用 `/bg kill` 收尾。
- cron 在长 bg 任务或 working 子代理期间会等待；backlog 合并后一次补一条。
- OSC 适配器只在 herdr/hc TTY 安装；普通终端保留 pi 原生 run 状态。
- 子代理 `blocked` / `error` 目前没有进入 `taskWorking`；要严格处理需扩展 `ChildrenActivity`。
- `pi-title` 跟随 `taskWorking`，但不跟踪子会话的 run，只看来源快照。
- 实现细节以代码注释与测试为准；本 ADR 只记录决策与取舍。
