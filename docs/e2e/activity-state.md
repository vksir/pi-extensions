# 活动状态与 OSC 7501 适配：E2E 测试方案

对应实现：[ADR-0017](../adr/0017-activity-state-and-osc-status.md)；字段与组合速查：[activity-state-model](../activity-state-model.md)。

## 目标

验证以下行为同时成立，且不破坏既有功能：

1. 有限 `bash_bg` / `codemode_bg` 任务在模型收工后仍让本终端 OSC 7501 保持 `working`；任务结束后恢复 `done` / `idle`。
2. `service: true` 任务不参与 `working`，但仍在 `/bg` 中 running、仍阻止空闲销毁。
3. 普通任务 3600 秒硬上限（单测缩短测试缝验证；E2E 不真等 1 小时）。
4. cron 在 bg 任务 / working 子代理期间只记 backlog，不插入消息；空闲后只补一条。
5. 父代理 OSC 不跟随子代理；子代理保留原生 `done`，由 herdr app 显示为 `idle`。
6. `blocked` / `error` / `clear` 不被适配器覆盖。
7. 通知在 `taskWorking` 为真时抑制，service / idle 子代理不误压制，working 子代理会压制。
8. 标题动画跟随 `taskWorking`：有限 bg / cron pending / working 子代理继续转，service / 未来 cron / idle 子代理不转。
9. 空闲销毁读 `keepAlive`；bg service、cron、活子终端都能阻止销毁。
10. 移除 `globalThis` 探针与 `@tintinweb/pi-subagents` 兼容后，旧功能（`bash_bg` / `bg_ops` / `/bg`、schema、提示词）不回归。

## 隔离规则

- 每次 E2E 使用独立的临时目录：`.scratch/e2e-<case>/`，结束后删除。
- 每个终端用唯一名字：`e2e-activity-<case>`；结束 `hc kill`，再 `hc rm`，最后确认 `hc ls` 没有残留 live 终端。
- 不向用户当前会话的终端发消息；所有操作显式写 terminal 名字。
- 起终端带 `--no-notify`，避免污染父 agent 上下文。
- 等待状态用轮询 `hc get`，不 `sleep` 固定时长后假设完成；单条命令最多等 180 秒，超时算失败。
- 涉及 `herdr-app` 视觉判断时用 `herdr-app shot` 留图，不靠记忆描述。

## 风险补充（来自独立评审）

- **stdout 适配器是全局 monkey-patch**：重点验证一次 write 内含多条 7501、重复 install（模拟 `/reload`）、dispose 恢复原始 write、非 string chunk、`blocked` 之后 `refresh` 不补写。Pi 内核当前把 7501 作为整串一次 write；跨 write 截断属于未支持假设，需在测试里明确，不假装已覆盖。
- **事件顺序**：`createActivityView` 必须先于本扩展的 `agent_settled` handler 创建；否则 settle 时 `run` 还没落 false。现有实现靠“视图在扩展入口最前面创建”保证，需用接线测试/E2E 验证。
- **cron 双路径唤醒**：`agent_settled` 与活动状态变空闲都会 `scheduleWake`。`wakeTimer` 去重 + `canWake` 里的 `ctx.isIdle()` 应阻止连环注入；E2E 需观察“一次空闲只补一条”。
- **晋升任务硬上限**：`maxTaskRuntimeMs - elapsed`，若晋升前已超过 1 小时会 1ms 后 failed；`timedOut` 与 `kill` 竞态需单测。
- **children 状态陈旧**：快照/事件漏 status 时可能让 `childrenWorking` 滞留；`created` 先不标 working，等 status 落定；订阅断线退回 `hc.list` 兜底。
- **notify 时序**：`setTimeout(0)` 读 `taskWorking`；bg 完成消息刚好在定时器前后时，只应产生一次符合语义的通知。
- **多进程隔离**：`pi.events` 与 stdout adapter 都是进程级；同时起两个终端验证互不串扰。

## 分层测试

### L1：静态与纯函数

```bash
npx tsc -p tsconfig.json
node --test tests/activity.test.ts
node --test tests/program-status.test.ts
node --test tests/pi-bg.test.ts
node --test tests/pi-notify.test.ts
node --test tests/pi-cron.test.ts
```

覆盖：

- `deriveActivity` 的所有组合：run、bg 任务、bg service、cron pending、cron scheduled、children working、children live；同时断言 `oscWorking` / `busyForCron` / `taskWorking` / `keepAlive` 四个派生字段。
- `program-status`：done→working、idle→working、活动结束补 done/idle、blocked/error/clear 放行、未见 7501 不写、activity 从不 working 变 working；**一次 write 含两条 7501**、重复 install/dispose（模拟 `/reload`）、无 `app=` 时补 `app=pi`。
- `activity`：非法计数归零、监听器抛错不影响其它监听器、dispose 后事件不再回调、hello 在 session_start 发一次。
- `pi-bg`：`service` schema 参数、service 不计 working、普通任务硬上限（测试缝）、**前台晋升任务从原始调用起算硬上限**、timedOut 与 kill 互斥、`/bg` 的 service 标记、旧任务行为。
- `pi-notify`：bg 任务 / cron pending / working 子代理抑制；service / idle 子代理不抑制；aborted / 非 TUI / `PI_AGENT_ID` 静默。
- `pi-title`：有限 bg / cron pending / working 子代理启动动画；service / 未来 cron / idle 子代理不启动；活动结束恢复原标题；session_start 不额外写标题。
- `pi-cron`：新建 `tests/pi-cron.test.ts`，覆盖 bg 忙时只 backlog、活动变空闲补一条、cronPending/scheduled 发布；每例清理 `globalThis[Symbol.for("vksir.pi-cron.jobs")]`。
- `pi-herdr-agent`：子终端快照与 status 事件更新 `childrenWorking` / `childrenLive`；`keepAlive` 阻止销毁；旧 ledger 行为不回归；**不再改写 done** 的负向断言。
- `pi-title`：bg / cron pending / working 子代理启动标题动画，service / 未来 cron / idle 子代理不启动，活动结束恢复；`session_start` 不额外写标题。标题动画在 herdr 环境被禁用，只能靠单测覆盖，不能靠 herdr E2E。

### L2：全量回归

```bash
node --test tests/*.test.ts
```

通过标准：0 fail；测试数不少于 340（当前基线）。

### L3：herdr-app + hc E2E

#### 用例 1：普通 bg 任务保持 working

前置：起一个带 `pi-bg` / `pi-herdr-agent` / `pi-notify` / `pi-title` / `pi-cron` 的 pi 终端。

```bash
hc run --bg --name e2e-activity-task --cwd <临时目录> --no-notify \
  pi --no-extensions -e builtin:codemode \
  -e <repo>/extensions/pi-bg.ts \
  -e <repo>/extensions/pi-herdr-agent.ts \
  -e <repo>/extensions/pi-title.ts \
  -e <repo>/extensions/pi-notify.ts \
  -e <repo>/extensions/pi-cron.ts --approve
```

操作：发消息让模型调用 `bash_bg`，`command: "sleep 120"`、不带 `service`，然后立即回复 `TASK-READY`。

预期：

- 模型回复后 `hc get` 的 `status.state` 保持 `working`；
- `hc read` 历史里能看到 `TASK-READY`，说明不是 run 还在跑，而是 bg 把它压成 working；
- 约 120 秒后状态变 `done`（或一次 bg 回传 turn 后再 done）；
- `/bg` 显示该任务 running → done。

清理：`hc kill`，`hc rm`，删临时目录。

#### 用例 2：service 不参与 working

操作：同用例 1，但 `bash_bg` 带 `service: true`，回复 `SERVICE-READY`。

预期：

- 模型回复后 `status.state` 为 `done`，即使 `/bg` 显示 service 任务仍 running；
- `/bg` 状态行带 `service`；
- `hc get` 无 `working`；
- kill 该 service 后状态仍 `done`。

清理：`/bg kill <id>` → `hc kill` → `hc rm`。

#### 用例 3：cron 在 bg 期间只 backlog

操作：

1. 起用例 1 的 pi，让模型启动 `bash_bg sleep 300` 并回复 `BG-FOR-CRON`。
2. 状态为 working 时，通过 hc API 发 `/cron 1m Say CRON-WAKE exactly.`。
3. 等 10 秒，读历史：不应出现 `CRON-WAKE` 的新 turn。
4. `/bg kill <id>`；等 bg 结束后的 turn settle。
5. 再等 10 秒，历史应出现一次 `CRON-WAKE`。

预期：cron 只在空闲时补一条，不并发/不重复；`/cron list` 显示 backlog 被消化。

#### 用例 4：父代理 OSC 不跟随子代理

操作：

1. 父 pi 发消息：`Call agent with name activity-child, prompt "Reply exactly CHILD-OK". Do not wait. Then reply PARENT-OK.`
2. 等父回复 `PARENT-OK`。
3. `hc get <child>` 应为 `done`（不是 `idle`，因为不再改写）。
4. `hc get <parent>` 不应因 child working 而长期 `working`；父 run 结束后应为 `done`。
5. `herdr-app shot`：agents 侧边栏中无 pane 的 child 显示 `idle`；父 tab 不因 child 的工作出现 done 点（child 完成后父自己的 done 仍是父的新闻）。

清理：`/agent` stop/kill child → 父 `hc kill`。

#### 用例 4b：子 agent done 不被改写

操作：用例 4 的子 agent settle 后，直接 `hc get <child>`。

预期：`status.state = done`（不是 idle）；herdr app 的 agents mod 中无 pane 子项显示 `idle`，有 pane 子项保留 done。清理同用例 4。

#### 用例 5：blocked / error / clear 不被覆盖

- 单测已覆盖适配器；E2E 可选：
  - 在子终端触发一个扩展 UI 弹窗（blocked），确认 `hc get` 为 `blocked`，不会被 bg 任务压成 working；
  - 触发一次 provider 错误（例如无效模型/网络），确认 `error` 保留；
  - 退出 pi，确认 `clear` / finished 正常。
- 若 E2E 成本高，至少保留单测与一次人工 blocked 检查。

#### 用例 6：`/reload` 后适配器仍工作

操作：

1. 起 pi，执行 `/reload`。
2. 让模型启动 `bash_bg sleep 60`，回复 `RELOAD-BG`。
3. 确认状态仍保持 working 到任务结束。

预期：新适配器替换旧 wrapper，不会层层包装；状态仍由 `oscWorking` 驱动。

#### 用例 7：空闲销毁与 keepAlive

操作：

1. 拉一个 `destroy_time: 10` 的子 agent。
2. 让子 agent 启动 `bash_bg service: true sleep 120`，回复 `KEEP-ALIVE`。
3. 等 20 秒，子终端应仍 live（service 阻止销毁）。
4. `/bg kill` service；等超过 10 秒 + 一拍，子终端应被销毁。

预期：service、cron、活子终端都阻止销毁；kill 后恢复倒计时。

#### 用例 7b：多终端隔离

操作：同时起 `e2e-activity-a` / `e2e-activity-b` 两个 pi 终端，各自跑一个 `bash_bg sleep 60`。

预期：各自 `hc get` 的 working/done 独立变化，互不覆盖；一个终端的 bg 结束不影响另一个。

#### 用例 7c：`/reload` 与 bg 运行

操作：pi 在跑 `bash_bg sleep 120` 时执行 `/reload`。

预期：reload 触发 `session_shutdown`，旧 bg 任务按既有语义 abort；新适配器替换旧 wrapper，无双写/乱码；新起一个 bg 任务后 still working。

#### 用例 7d：通知抑制

操作：Windows 下装 `pi-notify`，跑 `bash_bg sleep 30`；观察 toast。

预期：模型 settle 时没有“Task Completed”；bg 完成触发 turn 并再次 settle 后才通知一次。非 Windows 环境用 OSC 777 抓包或 herdr 截屏降级确认。

#### 用例 8：无 herdr 的普通终端回归

操作：在普通终端起 `pi --no-extensions -e pi-bg.ts -e pi-cron.ts -e pi-notify.ts`，执行一轮普通对话与一次 `bash_bg`。

预期：

- 不因缺少 `pi-herdr-agent` 而崩溃；
- 不安装 OSC 适配器（原生 7501 行为）；
- 通知、`/bg`、cron 仍可用；
- 不写坏终端画面。

## 回归检查清单

- `bash_bg` / `codemode_bg` 参数 schema 仍包含内置字段，只多一个 `service`；`constrainedSampling` / `additionalProperties` 不被破坏。
- `bg_ops` / `/bg` 的 list / show / kill 文案与旧行为一致；service 只多一个状态词。
- `bash_bg` 任务的输出截断、全文路径、完成消息、TUI 折叠不变。
- `pi-cron` 的 `/cron` 命令、`cron` 工具、欠跑合并、Esc 作废 backlog 不变。
- `pi-herdr-agent` 的发送 / 回信 / stop / 空闲销毁 / `/agent list` 不变；只去掉 done 改写与子 agent 兼容。
- `pi-notify` 的配置键、herdr 环境默认值、aborted / 非 TUI / 子 agent 静默不变。
- `README` / `GLOSSARY` / 提示词不再提 `@tintinweb/pi-subagents` 兼容；`docs/adr` 历史记录可保留。
- 性能：stdout 适配器对不含 `\x1b]7501;` 的字符串不做正则；TUI 帧不出现明显卡顿。
- Windows：临时目录、路径、`hc kill` 进程树；确认没有残留 `sleep` / `node` 子进程。`timer.unref()` 不应让 pi 提前退出。
- **性能**：`text.includes("]7501;")` 快路径；TUI 高频帧下无明显卡顿/闪烁；全量单测后 stdout 不残留包装。
- **隔离**：单测里改 `process.stdout.write` 的文件必须 try/finally 恢复；E2E 终端名带场景前缀，结束后 `hc ls` 复查。

## 已执行记录

- 2026-12-02：`npx tsc -p tsconfig.json` 通过；`node --test tests/*.test.ts` 340/340 通过。新增 `taskWorking` 单测、pi-notify 子代理抑制、pi-title 动画联动用例。
- `hc` 起真实 pi，`bash_bg sleep 120`：模型回复后 `status=working` 保持约 2 分钟，任务结束转 `done`。
- `bash_bg service: true sleep 120`：模型回复后 `status=done`，`/bg` 显示 service 任务 running；kill 后仍 done。
- 上述记录证明 OSC 7501 适配器与 service 不参与 working 的主链路。
- cron 门禁独立 E2E（终端 `verify-cron-a1f9`，已 kill+rm+删目录）：bg `sleep 300` 期间，模型用 `cron` 工具建的一次性 job 到期后只记「等待空闲 · 漏跑 1 次」，零注入；kill bg 后恰好补 1 条 `CRON-WAKE`，一次性 job 自删。`/cron 1m` 循环任务同样在 bg 期间累计 2 次漏跑，kill 后只补 1 条，随后删除 job，跨两个分钟边界无重复注入。另一个 60 秒 turn 进行中到期的 cron 也没有插进 turn，turn 收工后才补跑。未观察到自锁或连环注入。
- 状态主链路独立 E2E（终端 `verify-status-s7k2-*`，已全部 kill+rm+删目录，5/5 PASS）：
  - 普通 bg `sleep 120`：模型回复 TASK-READY 后 status 持续 working 至少 63 秒，任务结束回传 turn settle 后稳定 done。
  - service `sleep 120`：模型回复后 70 秒内 status 全程 done，`/bg` 同时显示 `running service`；kill 后仍 done。
  - 父子：子终端原生 done（不是 idle）；子再起 bg `sleep 90` 时，子 working 67 秒而根全程 done，确认父 OSC 不跟随；herdr-app 截图确认 agents 侧边栏无 pane 子项显示 idle、层级正确。
  - `/reload` 后跑普通 bg `sleep 60`：status 保持 working 到任务结束，无乱码/崩溃，无层层包装迹象。
  - 双终端各跑 bg：状态切换相隔约 24 秒，与起跑间隔一致，无串扰。
- 仍待补验：子代理 `blocked` / `error` 时通知是否应抑制、空闲销毁、Windows toast 的通知抑制、`herdr-app` 各 layout 的视觉差异。通知主逻辑已由 `tests/pi-notify.test.ts` 覆盖，但 Windows toast 没有可靠的可观测断言。

## 单测基础设施注意

- `node --test` 默认按文件进程隔离；`program-status` / `pi-notify` / `pi-herdr-agent` 都会碰 `process.stdout.write`，同文件内必须 try/finally 恢复，跨文件不要依赖同进程。
- fake pi 的 `events` 用 `activity.test.ts` 的 `fakePi` 模式；`pi-cron` 的 globalThis store 每例 `delete`。
- E2E 终端名带场景前缀；只有确认 `hc get` 为 idle 时才用 `if: "idle"`，bg 保持 working 时省略；用 `terminal.wait` 或 `hc get` 轮询，不固定 sleep；每例结束 `hc kill` + `hc ls` 复查。

## 执行顺序

1. L1 单测 + tsc（快，作为门禁）。
2. L2 全量回归。
3. L3 用例 1、2（核心状态）；并行做用例 4（子代理）。
4. L3 用例 3（cron 门禁）、6（reload）。
5. L3 用例 7（销毁）、8（普通终端）。
6. 汇总 `hc ls` / `herdr-app shot` / `git status`，确认无残留终端与临时文件。
