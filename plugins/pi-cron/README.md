# VK Cron

给 Pi Roam 的定时任务插件：按 cron 排期，在到点时把一段 prompt 作为输入投递给某个会话的 agent，让它执行。移植自本仓库的 pi agent 扩展 `extensions/pi-cron.ts`。

## 能力

- **cron job**：5 字段 cron 表达式（`分 时 日 月 周`，本地时区）。每个 job 属于**创建它的会话**，每次触发（fire）把 `framePrompt` 包好的 prompt 发给该会话的主对话。
- **agent 工具**（kind `vksir.cron.tools`，code mode 命名空间 `vksir__cron__tools`，一个工具 `cron`，仅主对话，一个开关）：`action: create | list | delete`，参数 `cron`（5 字段表达式，只此一种）、`prompt`、`recurring`（默认 true；false = 只触发一次后自删）、`id`。返回/错误文案沿用原扩展 `piCronPrompt` 的英文（「进程级」改为 Roam 事实：「属于本会话、跨重启仍在」）。
- **人工入口**（`/cron` 命令的等价物）：主入口是会话区域的 **`+` 菜单 → 任务**（`SessionParts` 的 `sidePart`，侧栏标签，和 Files / Changes / Steps / Terminals 同一类入口；`keepMounted` 保留表单输入）；同一面板也仍在会话 Settings → VK Cron 里显示。面板是卡片式布局：顶部标题 + 任务数，每个任务一张卡（排期文字 + cron 表达式 + 循环/一次性徽标 + 漏跑提示 + 提示词 + 下次触发/已触发次数 + 删除按钮），下面是添加卡片（带标签的排期输入、提示词多行输入、重复开关、添加按钮与结果提示）；Viewer 只读并显示只读说明。排期可留空（按默认 15m，界面提示）；填 `15m`、`1h30m` 等间隔或 5 字段表达式；不勾 Repeat 即一次性。循环任务创建后**立即执行第一轮**（`fireCount` 记 1，与定期 fire 同一帧/同一插件作者身份，会话在跑时 `followUp` 排队）；agent 工具的 create 不自动投递（返回文本告诉模型立刻跑第一轮）。会话在场者可读；会话 Editor（Rename tick）可增删；地点（非会话）上不显示。
- **会话页摘要芯片**（参考子代理摘要条）：有任务时在 **输入框上方、靠左** 显示一枚 soft chip（通过 `composerPart` slot `below` 渲染，该行在 dock 的纵向 flex 里是 composer 的兄弟节点，CSS 对含芯片的 `[data-composer-below]` 设 `order: -1` 提到 composer 上方、靠左，并用 `--transcript-composer-hang-inset` 的负 margin 与宽视图下挂出的输入框左边缘对齐（和子代理摘要条同一对齐规则）；平台没有给插件开放 dock 行槽位）：日历图标 + 「任务 / Tasks · 数量 · 下次触发 · 漏跑次数（负色）」；点击在 composer 上方弹出 Popover，列出当前每个任务的排期、cron、提示词（最多两行）、下次触发与已触发次数；底部「管理任务 / Manage tasks」按钮打开会话的「任务」侧栏标签。会话里出现子代理摘要条（`[data-subagents-bar]`）时，芯片通过 portal 挂进该条的末尾，和子代理摘要 chip 左右并排显示（子代理全部结束时自动回到输入框上方的独立行）。无任务、非会话或没有会话侧栏宿主时不显示。
- **多语言**：界面文案（面板、摘要芯片、卡片、错误/拒绝文案、fired 卡片）有英文与简体中文（`zh-Hans`）两套，由 Pi Roam 当前语言（用户设置或环境语言）通过 `useMessages` 自动切换；排期文字（`cronToHumanFor`）与相对时间（`relativeFor`）也按页面语言选择中英文（`cronToHumanZh` / `relativeZh`）；模型可见文案仍仅英文（`plugins/prompt/pi-cron.ts`）。
- **transcript 卡片**：触发输入用插件自己的 entry kind `vksir.cron.input`，渲染为「cron · id · 排期 · 第 N 次（补跑时加 catch-up）」+ prompt 原文。

## 时间与投递语义

- **解析**：面板排期 `panelSchedule`——空 = 默认 `15m`；间隔走 `intervalToCron`（秒级向上取整；不整除时取最近干净粒度并在 `note` 回报）或一次性 `oneShotCron`（换算成那一时刻的表达式）；否则按 5 字段表达式原样。agent 工具与 store 只接受 5 字段表达式。
- **调度器**：`CronStore`（`local`、空 params，host-lifetime）里的 `onLive` 循环，睡到最近的 `nextFireAt` 或收到唤醒（新建/删除任务）；有欠跑（`missed > 0`）时改为每 3 秒查一次会话状态。每次 pass：
  1. `claim`：在**一个事务**里把到期重复任务的排期推进到下一个匹配时刻（永不匹配则删）、一次性任务删行；
  2. 投递：同一会话每次 pass 最多发一条——该会话本轮已发过、或会话正在工作（`SessionControl.answer` 的 `state === "working"`）的重复任务**记欠跑**（`missed` + 1，不打断、不排队），其余发送（`requestId = cron:<job>:<fire>` 让同一 fire 幂等）；一次性任务总是 `followUp` 排队；
  3. **补跑**：若存在欠跑任务，取最早创建的一个——其会话最近一次 run 是手动 Stop（facts summary `run === "stopped"`，对应原扩展 D51）则清掉该会话全部欠跑；否则会话空闲时立即补投一次（`missed` 归零、`fireCount` +1、同一 frame——`framePrompt` 里没有 catchUp 字段，与原扩展一致；entry data 带 `catchUp` 供卡片显示），不等下一个 cron 时刻。补投后等 2 秒让 run 起来，再查会话是否还在忙（一次只补一个，等价于原扩展「串行补跑」）。
- **投递身份**：服务器经 sessions 插件的 `SessionControl.send` 往会话主对话投输入，author = `{ kind: "plugin", plugin: "vksir.cron", name: "Cron" }`，正文 = `framePrompt(job)`（`[cron-job id · cron · fire N] …` + 空行 + prompt 原文），entry = `vksir.cron.input`。失败（会话归档/已删）只 `reportError`，不重试（该 fire 已 claim）。
- **停机**：服务器不在时不到点；启动后对每个已到期的 job 只补一次（排期推进到未来），不按漏掉的槽位逐个补。

## 数据与权限

- 表 `jobs`（`vksir.cron.store`），列 `job`(UUIDv7 主键) / `session` / `cron` / `prompt` / `recurring` / `createdAt` / `nextFireAt` / `fireCount` / `missed`，索引 `by_session`(session, nextFireAt) 与 `by_due`(nextFireAt)。`missed` = 待补（欠跑）次数。
- `Cron`（worker-only）：工具调用经它读写**自己会话**的 job；session 来自 admission，不是参数。
- `SessionCron { session }`（页面）：会话在场者读（Read），会话 Editor（Rename tick）持 Edit tick（`create` / `remove`）；非会话 workspace、不认识或不在其中的会话一律拒绝。
- 会话被永久删除：`SessionRemoved` 步骤调用 `CronStore.forget` 清掉它的 job。
- **版本（data.md）**：工具 kind `vksir.cron.tools` 与 switches 值 `vksir.cron.switches` 是 **version 2**——version 1 的三个开关（`create` / `list` / `delete`）收敛为一个 `cron` 开关；旧值经 `migrate` 只保留 `manage`（被删的三个名字丢弃，`cron` 开关默认开）。线上契约（`Cron` / `SessionCron` / `CronStore`）同升 version 2（wire 版本，无存储迁移；`jobs` 表未变）。旧 store 迁移测试见 `test/migration.test.ts`（`contract-v1.ts` 保留 v1 声明）。

## 配置

- 插件总开关：Plugins 页面 / `pi.json` 的 `plugins.off`（插件名 `vksir.cron`）。
- 工具开关：Settings → Cron（kind `vksir.cron.tools`，Pi 上已 seed 一个）：一个 `cron` 开关，可在任意地点 Override here 或 Disable here。

## 与原 pi-cron 扩展：对齐结果与仍存的平台差异

| 原扩展 | Pi Roam 插件 | 状态 |
| --- | --- | --- |
| `cron(action: create \| list \| delete)`，参数 `cron/prompt/recurring/id`，`piCronPrompt` 英文文案 | 同一个工具 `vksir__cron__tools__cron`、同参数、同文案（"process-scoped…cleared when pi exits" 改为 "belong to this session and outlive a restart"） | 对齐 |
| 创建即执行（返回文本让模型立刻跑第一轮） | 保留 | 对齐 |
| `/cron [间隔] [once] <prompt>`、`/cron list`、`/cron delete [id]`；间隔省略默认 15m；once 不立即跑；循环立即跑一次 | 会话区 `+` 菜单的 **任务** 侧栏标签（`SessionParts`），同一面板也在会话 Settings 的 VK Cron 里（卡片列表 / 添加 / 删除）；会话页 composer 下方的摘要芯片可弹出当前任务列表并跳到侧栏；空排期 = 默认 15m；不勾 Repeat = once；循环创建即立刻投递第一轮（同帧同作者，忙碌时 followUp 排队） | 对齐（形态换成 Pi Roam 的页面，因为 Roam 没有斜杠命令行） |
| 忙时记 backlog、空闲后立即补一次（最早优先，一次一个） | 同一会话每 pass 至多一条 fire；忙或已发过则 `missed`+1；空闲后立即补投最早一个（`missed` 归零、`fireCount` +1），`missed` 文案「N missed」语义即待补次数 | 对齐（轮询粒度：有欠跑时每 3 秒查一次会话状态） |
| Esc 中止的 settle 作废欠跑（D51） | 会话 facts summary 的 `run === "stopped"`（手动 Stop）时清掉该会话的欠跑，不补投 | 对齐（以会话最近一次 run 被停止为依据；正常结束/失败不丢欠跑） |
| 进程级 `globalThis`：`/reload`、`/resume` 存活，退出清空 | 服务器 store 表，**按会话归属、跨重启保留**；会话永久删除时清理（`SessionRemoved`） | **平台差异**（job 有明确归属会话；随服务器重启保留而不是随进程消亡） |
| `framePrompt`（无 catchUp 字段）与 TUI 渲染器的「· 补跑」标记 | `framePrompt` 逐字一致；补跑标记在 entry data（卡片头「· catch-up」） | 对齐 |
| `cronToHuman` / `cronToHumanZh` / `relativeZh` / `formatWhen` | 只留英文 `cronToHuman`、`relative`；人物文案走消息目录（英文） | 去掉中文 TUI 专用格式化（平台差异） |
| 上限 64 | 保留（全 Pi 所有会话合计） | 对齐 |
| 触发消息交给「当前活跃会话」 | 交给创建它的会话（主对话） | **平台差异**（Pi Roam 的会话可寻址，不存在「当前唯一会话」） |

## 代码结构

- `../prompt/pi-cron.ts`（插件区共享 `plugins/prompt/`）：**模型可见文案的唯一来源**（工具描述、参数说明、命名空间说明/instructions、工具返回与错误、触发输入帧与作者名）。规则同仓库 `extensions/prompt/README.md`，按 `declarations` / `system` / `results` / `messages` 四段组织，只放英文、不 import 插件代码。修改任何模型可见文案前，先按 `docs/prompt-review.md` 出前后对比表审核。
- `messages.ts`：只放面向人的 UI 文案（面板、摘要芯片、Settings、卡片、拒绝文案），英文与 `zh-Hans` 两套，与模型可见文案分开。
- `worker.ts` / `server.ts` / `cron.ts` 只从 `../prompt/pi-cron.ts`（插件区共享 `plugins/prompt/`） 取模型可见文案，不内联提示词。

## 开发

```sh
# 在仓库根安装依赖（plugins/ 不单独装 node_modules）
(cd ../.. && npm install --ignore-scripts)
npm run format
npm run check   # tsc + biome + pi-roam plugin check
npm test        # 纯函数 + 工具文案（testHarness）+ 真实服务器 / 真实 worker 进程 E2E（testServer）
npm run test:page  # 组件测试，需要 Chrome/Chromium（CHROMIUM_BIN）
```

- 本机（Windows、未开开发者模式、非管理员）`fs.symlink` 会 EPERM，`testServer` 及 `pi-roam plugin check` 的搭建步骤需要先把 `node:fs/promises` 的 dir 型 symlink 落到 junction 上：用 `NODE_OPTIONS=--import file:///…/patch-symlink.mjs` 预加载一个本机 shim（不入库），并设 `CHROMIUM_BIN` 指向可用浏览器。
- 组件测试 `test/cron-panel.test.tsx` 放在插件区根 `plugins/test/`（多插件仓库里 `componentPage` 以测试文件所在的 `plugin.json` 目录为被测插件，放在 `pi-cron/test` 会把仓库根与自身当成重叠插件）；node 侧设置见 `plugins/test/cron-panel.node.ts`（页面服务器不带 `ssh` 内置插件）。`npm run test:page` 会从插件区根运行它。

## 已知限制

- 「到点时会话恰好在跑」与原扩展的「同批串行」走同一条路径（都记 `missed` 并由补跑消费）；E2E 用同刻两任务触发串行来稳定覆盖，未单独驱动一个长时间运行的 run。
- 补跑的等待靠轮询（有欠跑时每 3 秒问一次 `SessionControl.answer`）：空闲后最多约 3 秒内补投，而原扩展在 settle 事件当场补。
- 排期的人类可读描述（`Every 2 hours` 等）只有英文；面板固定文案走消息目录（英文）。
- 面板只在会话里出现（侧栏标签在会话区域 `+` 菜单里）；地点（项目等）上没有 job 管理入口；job 只投递到主对话。
- 摘要芯片用的是 `composerPart` 的 `below` 槽（Roam 没有给插件开放子代理摘要条所在的 dock 行），由插件 CSS 把该行 lifting 到输入框上方靠左；有子代理摘要条时通过 `createPortal` 挂进 `[data-subagents-bar]` 末尾，与子代理摘要水平并排（DOM `MutationObserver` 跟踪摘要条出现/消失）。如果以后 Roam 提供 dock 槽位，可换成正式槽位。
- 侧栏标签只有 `+` 菜单入口（没有 composer 常驻按钮）；在手机的会话标签条里同样通过 `+` 打开。
