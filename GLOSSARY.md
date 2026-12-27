# Pi Extensions

本仓库是 Pi 编码助手的一组扩展。扩展之间彼此独立，各自维护自己的领域语言。

## Language

### 扩展设置（pi-extension-setting）

**扩展设置 (extension setting)**：
settings.json 里的 `extensionSetting.<扩展名>` 段，键名与扩展文件名一致（如 `pi-bg`、`pi-skill-visibility`）。每个扩展都有 `enabled` 总开关，其余键由各扩展自己解释；`/extension-setting` 是唯一修改入口（二级设置面板）。只读这里，旧顶层键（`pi-bg`、`pi-title` …）不再兼容。
_Avoid_: 插件配置、extensions 配置

**总开关 (enabled)**：
扩展设置里的 `enabled` 键，默认 `true`；显式 `false` 时该扩展在加载阶段就不注册工具、命令与事件。改后 `/reload` 生效。
_Avoid_: disable、开关变量

### Token 用量（pi-token-stats）

**输出速率 (Output Rate)**：
最近一次完成的 assistant 响应的输出 token 数除以该次耗时（`AssistantMessage.durationMs`），单位 token/秒，显示在 footer 状态行的缓存读取与缓存命中率之间。耗时含思考与首字等待，不单算生成窗口。
_Avoid_: 速度、生成速度、tokens per second、TPS

**会话视图替身 (footer session stand-in)**：
扩展上下文里能取到的那部分会话数据，用来驱动内置 `FooterComponent` 渲染——因为 `setFooter` 只能整体替换 footer。
_Avoid_: 假 session、mock session

**会话记录 (Session Record)**：
token-stats 里按会话累计的用量与计时，key 是会话 id。每次 `turn_end` 并入一笔响应：轮次、用量、有耗时响应的输出与耗时、测到的首字时间。存在 SQLite 的 `session` 表；`/token` 已不再展示会话平均，仅保留存取。
_Avoid_: 会话统计条目、session stats

**平均首字 (Average TTFT)**：
`session` 表里的存储口径：会话里测到首字的响应之和除以样本数。报告不再展示，`/token rate` 改用 `turn` 明细的时间窗均值。
_Avoid_: 平均延迟、平均耗时

**会话平均速率 (Session Average Output Rate)**：
`session` 表里的存储口径：该会话有耗时的响应输出 token 之和除以这些响应的耗时之和，单位 token/秒。报告不再展示。
_Avoid_: 平均速度、平均 TPS

**明细行 (Turn Record)**：
SQLite 里 `turn` 表的一行，对应一次 assistant 响应。新数据一轮一行，旧 JSON 里没有明细，迁移后只有汇总。
_Avoid_: 事件、日志行、raw event

**日汇总 (Day Rollup)**：
`day_model` 表里按天 × 模型累计的用量，柱状图与模型汇总读它。旧 JSON 的按天数据迁移到这里。
_Avoid_: 日聚合、daily stats

**会话汇总 (Session Rollup)**：
`session` 表里按会话累计的用量与计时，仍写入库里，但 `/token` 报告不再读取它。旧 JSON 的 `sessions` 段迁移到这里。
_Avoid_: 会话记录表、session row

**速率视图 (Rate View)**：
`/token rate [窗口]` 的输出：时间窗内每个用过的模型一行，列出 `Avg TTFT`、`Avg Rate` 与 `Turns`，不显示用量；默认过去 1 小时。与 `/token` 用量报告是同一个命令的两个分支，报告文案统一英文。
_Avoid_: 性能报告、speed command

**时间窗 (Time Window)**：
速率视图的聚合范围，默认过去 1 小时，可用 `30m` / `3h` / `7d` / `all` 指定。窗口从查询时刻向前滚，不按自然小时切。
_Avoid_: 区间、时间段、period

**模型行 (Model Row)**：
速率视图里按 `turn.model`（`provider/model`）分组的一行：轮次、有耗时响应的输出与耗时、测到的首字时间都用 `GROUP BY model` 聚合，最近用过的排前面。窗口内没有记录的模型不出现；某个模型没有计时/首字样本时对应列显示 `-`。
_Avoid_: 当前模型、活动模型、默认模型

**迁移备份 (Migration Backup)**：
任何改变表结构或删数据的迁移，动手前必须先 `VACUUM INTO 'token-stats.db.before-migrate-<timestamp>'` 备份旧数据库；迁移失败从备份恢复。`/token rate` 只用 `turn` 明细，没有 schema 迁移。
_Avoid_: 导出、dump

**静默迁移 (Silent Migration)**：
数据库第一次打开时把旧版 `token-stats.json` 导入 SQLite，动手前先复制成 `token-stats.json.bak` 备份；不提示、不改动旧文件，靠 `meta.legacy_json_imported` 保证只做一次。临时代码，下个版本删除。
_Avoid_: 数据升级、导入向导、backfill

**写线程 (Writer Worker)**：
token-stats 独占 SQLite 连接的 worker 线程。主线程只 `postMessage` 一轮响应；建库、迁移、写入、查询都按消息顺序在这里执行，不阻塞 TUI 的事件循环。
_Avoid_: 后台任务、异步队列、db thread

### 定时调度（pi-cron）

**cron job**：
用户排定、由扩展在指定时刻递交给 agent 的一段 prompt，拥有一个短 id。
_Avoid_: 定时任务、循环任务、loop、timer、scheduled task

**cron 表达式 (Cron Expression)**：
cron job 的排期表示，5 字段（分钟 小时 日 月 星期），按进程本地时区解释。
_Avoid_: 计划表、schedule string、时间表

**间隔 (Interval)**：
用户用来描述排期的自然写法（如 `5m`、`2h`、`1d`，或多个片段连写如 `1h30m`），在创建 cron job 时被转换为 cron 表达式。省略时按默认间隔 `15m` 处理。
_Avoid_: 周期、cadence、frequency

**规范化 (Canonical Form)**：
间隔到 cron 表达式的转换规则；间隔无法被 cron 精确表达时，取最接近的干净间隔。
_Avoid_: 归一化、取整、rounding

**触发 (Fire)**：
把某个 cron job 的 prompt 递交给 agent 的那一次动作。prompt 逐字递交，不附加任何包装文字。
_Avoid_: 运行、执行、回调、tick

**立即执行 (Immediate Fire)**：
循环 cron job 创建后立刻发生的那一次触发，先于第一次排期到期；agent 忙碌时不打断进行中的会话，转欠跑，空闲后补。
_Avoid_: 预热、首次运行、kickoff、steer

**循环 cron job (Recurring)**：
按 cron 表达式反复触发的 cron job；创建后立即执行一次。
_Avoid_: 重复任务、loop

**一次性 cron job (One-shot)**：
只在唯一一个时刻触发一次、触发后自动删除的 cron job；没有立即执行。
_Avoid_: 单次任务、reminder、timer

**欠跑 (Backlog)**：
agent 忙碌期间已经到期的触发。欠跑会被合并：agent 一旦空闲，至多补一次触发；但用户手动打断（Esc）时直接作废，不补发。
_Avoid_: 积压队列、补跑次数、pending fires

**手动打断 (Abort)**：
用户按 Esc 中止当前一轮。打断后的 settle 不补跑欠跑，到期的欠跑作废——「停」就是「停」，不拿延迟的触发再起一轮。已过期的一次性 cron job 因此无法再触发，直接删除。
_Avoid_: 取消、中止信号、interrupt

**进程级 (Process-scoped)**：
cron job 的存续范围——活过 `/reload` 与 `/resume`，随 pi 进程退出而消失。
_Avoid_: 会话级、session-only、durable、持久化

**cron job 清单 (Job List)**：
当前进程中全部 cron job 的集合，是 `cron` 工具与 `/cron` 命令共同的真相来源。
_Avoid_: 任务清单、调度表、registry

### 完成通知（pi-notify）

**完成通知 (completion notification)**：
主 agent settle 且没有有限 bg 任务、待触发的 cron 或正在工作的子代理时发出的桌面通知；herdr 子 agent 会话（有 `PI_AGENT_ID`）、中止与非交互模式一律静默。`service` 后台进程和 idle 子代理不阻止通知。
_Avoid_: 结束提醒、done 提示

### 顺带分派（pi-btw）

**顺带请求 (btw request)**：
用户经 `/btw <消息>` 递交的一段消息，作为新 pi 的首条消息随启动 argv 递交（经 `--` 停止选项解析，见 ADR-0004）。与当前会话互不干扰。`/btw` 不带消息时没有顺带请求——只 fork 并启动一个新 pi，不递交任何内容。
_Avoid_: 旁支任务、side task、转交

**btw 标签 (btw tab)**：
承载 fork 出去的新 pi 的新开标签；不命名，沿用 herdr 的默认编号命名。
_Avoid_: 分身标签、影子会话、shadow session

**fork 会话 (Forked Session)**：
btw 标签里新 pi 的会话起点——以 `pi --fork <当前会话文件>` 从当前会话分叉，带全量上下文，fork 进当前工作目录。当前 turn 未结束时，fork 源先截到最后一个 turn 边界。
_Avoid_: 新会话、克隆、clone、resume

**turn 边界 (Turn Boundary)**：
一条 content 里不含工具调用的 assistant 消息，代表一轮对话的收尾。pi 只在 `message_end` 落盘，会话文件在 turn 进行中必然停在半截；`/btw` 据此把 fork 源回退到最后一个完整轮次（见 ADR-0008）。
_Avoid_: 检查点、断点、checkpoint、断点续跑

**fork 快照 (Fork Snapshot)**：
忙碌时由 `snapshotAtTurnBoundary()` 写进系统临时目录的会话副本——header + 当前分支到 turn 边界的前缀，供 `pi --fork` 使用；源会话只读。
_Avoid_: 临时会话、备份会话、dump

### 标题与标签（pi-title）

**旧 herdr (legacy herdr)**：
第一代 herdr 终端复用器，以 `HERDR_ENV=1` + `HERDR_TAB_ID` + `HERDR_BIN_PATH` 声明环境；标签 id 由 env 直接给出，操作走 `herdr` CLI。
_Avoid_: herdr CLI 环境、herdr v1

**herdr app**：
第二代 herdr（herdr-app 窗口 + herdr-core 终端后端），以 `HC_TERMINAL_ID` 声明环境；标签 id 不在 env 里，寻址要经 `herdr-app ls` 查询（见 ADR-0005）。
_Avoid_: herdr-core 环境、HC 环境

**标签更名 (tab rename)**：
`/name` 更名会话时把 pi 所在的窗口标签同步改名；会话启动（resume、`/reload`、切换会话）后按已有会话名再对齐一次。旧 herdr 的未命名标签显示的是 pi 的 `π - <会话名> - <cwd>` 标题，不对齐就会在 herdr 里多出一层包装；herdr app 的未命名标签按序号显示。两代 herdr 命令不同（`herdr tab rename` / `herdr-app do tab.rename`），失败一律静默放弃。
_Avoid_: 重命名窗口、title rename

**会话名 (session name)**：
`/name`、`--name` 写入会话的正式名字，存在会话文件的 `session_info` 条目里，`/resume` 列表显示它，所以是持久、跨进程的。自动标签名永远让位于它。
_Avoid_: 标题、title、自定义名

**自动标签名 (auto tab name)**：
herdr app 下由短标题模型给新会话的 tab 起的名字：新建会话的第一条人类消息 → 2-4 词的短标题，只用于显示。**默认关闭**（`settings.json` 的 `extensionSetting.pi-title.autoName` 要显式设 `true`）。按 20 列（中文 ≤ 10 字 / 英文 ≤ 20 字符）硬截，因为 herdr 的 tab 条与侧边栏装不下更长的名字。不写会话名、不进 `/resume` 列表；一个会话只尝试一次（内部最多 3 次、0/1/3s 退避），已有对话的会话（resume、`--fork`）不回溯命名，子 agent 不参与，会话名被清空后 tab 回序号且不再补（见 ADR-0012）。
_Avoid_: 自动会话名、AI 标题、tab title

### 后台任务（pi-bg）

**后台任务 (bg job)**：
立刻把控制权交还模型、自身继续执行的一次命令或脚本，拥有一个 8 位十六进制的任务 id。两种来源：由 `bash_bg` / `codemode_bg` 直接启动，或由前台调用到点转后台（见「转后台」）。id 在文本与工具参数之外一律写作 `bg_job <id>`，不单独出现（避免与子 Agent 的 id 混淆）。
_Avoid_: 异步任务、后台进程、subprocess

**bg_ops（工具）**：
查看与终止后台任务的工具，名字只指工具本身（`bg_ops list` / `show` / `kill`）。任务本体叫 bg job，引用写作 `bg_job <id>`；不要把任务叫成 “a bg_ops”。
_Avoid_: 把 bg_ops 当任务名

**结果回传 (bg delivery)**：
后台任务结束时把输出作为 `pi-bg` 自定义消息投递给会话的动作；投递点是当前 turn 的工具跑完、下一次 LLM 调用之前，agent 空闲时立刻起一轮。被 `bg_ops kill` 终止的任务不回传。
_Avoid_: 通知、回调、推送、notify

**启用联动 (availability)**：
三个后台工具都跟着内置工具的启用状态走：`bash` 未启用就不注册 `bash_bg`，两个后端都未启用就连 `bg_ops` 也不注册。schema 复用 `getAllTools()` 里内置工具的那一份，所以不是「功能相同」的承诺，而是同一份声明。
_Avoid_: 动态开关、条件注册、feature flag

**委托 (delegation)**：
后台工具把执行交给内置 `bash` / `codemode` 完成的做法——后台工具只是外壳，不重新实现命令执行、截断与沙箱（见 ADR-0006）。
_Avoid_: 包装、转发、代理、wrap

**转后台 (promote)**：
前台 `bash` / `codemode` 调用超过等待预算仍未结束，就把执行中的命令或脚本转为后台任务、立刻把控制权交还模型的动作；进程/沙箱不重启，输出不丢。只发生在模型直接调用那一层，嵌套调用（脚本里的 `tools.bash`、`bash_bg` 的委托）永不转。
_Avoid_: 升级、转化、detach、backgrounding、超时

**等待预算 (foreground budget)**：
`extensionSetting.pi-bg.promoteAfterSeconds` 的值，前台 `bash` / `codemode` 一次调用允许阻塞的最长时间；`<= 0` 表示关闭，此时连覆盖版都不注册。
_Avoid_: 超时、timeout、上限、limit

**存续域 (lifetime)**：
后台任务只活在当前会话里：`/new`、`/reload`、`/resume`、`/fork`、退出都中止全部在跑任务。
_Avoid_: 进程级、全局、persistent

### 子 agent（pi-herdr-agent）

**轮次 (round)**：
agent 从空闲被一条消息叫醒，经过一个或多个模型请求（每次含工具调用），到收工（`agent_settled`）为止的整段。一条入站消息起一个轮次；忙着时收到的消息不再排队，直接交给 pi 按 steering / follow-up 模式插进当前轮。pi 自己的 `turn`（一次 assistant 响应 + 它引发的工具调用）与 `run`（一次提交到不再需要新请求）都比轮次细或不等长，不要借用。
_Avoid_: 一次运行、run、回合、T、轮

**herdr 子 agent (agent)**：
由 `agent` 工具在 headless hc 终端里拉起的交互式 pi；每个都是独立进程、独立 pi 会话，按 hc 的 parent 关系组成树。
_Avoid_: subagent、分身、worker

**agent id**：
agent 的 6 位字母数字短码（如 `a7k2f9`），是工具参数与消息里唯一的寻址名。子 agent 的 id 在拉起时生成（与推导出的会话 id `pi-<id>` 绑定，跨 resume 不变）；根 agent 的 id 取自己会话 id 末尾 6 位（uuidv7 尾段，如 `5e6f70`），写进终端的 `pi.agent.root` label 供树里其它 agent 识别，`/new`、`/resume`、`/fork` 后随会话 id 重写；label 写不进去时退回 hc 终端地址（如 `t4m`）。
_Avoid_: 会话 id、uuid、handle、agent 名

**name（侧边栏名）**：
子 agent 的 hc 终端名，创建时固定，herdr-app 侧边栏显示的就是它；1–32 位 `[a-z0-9._-]`，活终端间唯一，非法或重名直接报错。根 agent 没有自己的 hc 名，`/agent list` 里的显示名取 pi 终端标题（`/name` 的会话名，未命名时 `π - <cwd>`），不取 hc 终端名。只作显示，寻址一律用 agent id。
_Avoid_: label、别名、标题、会话名

**回信 (reply)**：
agent 收到 `ask` 后自己调用 `agent_ops send`（`type="reply"`）发回去的回答。回信责任在收件方；扩展不代发、不代收。`send` 是单向消息，不需要回。
_Avoid_: 自动回发、回调、completion、汇报、result

**等回信 (pending reply)**：
本进程发出的 `ask`、还没收到 `reply` 或对方 `notice` 的目标。同一目标一条，没有计数，也不轮询。收到 reply / notice 即销；目标 `blocked` / `error` 或退出时，扩展补一条 `type="notice"` 后销，发不出去就留账等下一次事件。
_Avoid_: 超时、TTL、watchdog、崩溃通知

**欠回信 (owed reply)**：
本进程收到的 `ask`、还没用 `type="reply"` 回答的发送方。同一发送方一条。收工时 `agent_before_settle` 追一条提醒并续一轮（每笔最多一次）；第二次收工仍不回，扩展直接给发送方发一条 `type="notice"`。
_Avoid_: 待办、队列、backlog

**轮次停止 (stopped)**：
目标这一轮干完了（状态 `idle` / `done`），进程还在、还能 `send` 过去。停住不再由等待方报：收件方在 `agent_before_settle` 里自己催回信，催过仍不回才由它发 notice。与「退出」是两件事：停下来的 agent 收到消息会重新开工。卡弹窗与以错误收场归等待方的 hc 事件（`blocked` / `error`）。
_Avoid_: 退出、结束、kill、关掉

**退出 (exited)**：
agent 的 hc 终端没了（正常结束、被 `kill`、崩溃）。会话文件仍在磁盘上，只能按 id `resume` 回来；记账还没销就补一条 `It exited without replying.`。
_Avoid_: 停止、停了、结束

**kill（`agent_ops` 的动作）**：
结束一个后代 agent：先发 `ctrl+d` 请它自己退出（每下宽限 5 秒、最多两下），宽限内没走才 `hc.kill` 硬杀。只能作用于自己的子树，对自己动手直接报错。只讲结果，不讲手法——名字不区分「请它退」与「硬杀」。
_Avoid_: stop、terminate、shutdown、关闭工具

**销毁倒计时 (destroy countdown)**：
子 agent 空闲满 `destroy_time`（默认 180 秒）后自行退出、由 hc 删掉终端的机制；`0` 表示永不销毁。只有「安静」时才计时——没有 bg（任务或 service）、cron 排期、活着的子终端。任何新入站立即清零。销毁只回收终端与进程，会话文件仍在磁盘上，可按 id resume。
_Avoid_: TTL、超时、idle timeout、GC、回收

**消息信封 (agent message)**：
agent 之间的一条消息，单一根元素 `<agent_message from="7f3a" name="reviewer" type="ask">`，`type` 为 `ask` / `send` / `reply` / `notice`；正文在 `<content>` 里（统一缩进 4 格，解析剥回）；`ask` 再带 `<note>` 说明输出不会自动回传、要回就用 `agent_ops send`。`send` 不要求回，`notice` 只由扩展发。不写发送方地址：寻址一律用 id。
_Avoid_: 信封、header、前缀、metadata、标记、result

**会话推导 (derived session id)**：
子 agent 的 pi 会话 id 由 agent id 确定性推导为 `pi-<agent id>`；resume 时按它扫 `sessions/*/` 找会话文件，不需要任何登记表。根 agent 反过来：id 是从自己的会话 id 尾部截出来的。
_Avoid_: 映射表、registry、session 映射


### 群聊（pi-herdr-agent）

**群 (group)**：
同一 hc core 内多个 agent 共享的聊天空间，有唯一群 id（`g` + 5 位十六进制）、可选的群名（仅供人工查看）、建群者、群主与成员表；数据存于 hc 文档 `gr.<gid>`，索引 `gr.index`，成员状态 `gp.<agentId>`。群名不进入模型可见文案。
_Avoid_: 频道、房间、team

**群主 (owner)**：
对群负责的群成员。`group_ops create` 默认让建群者入群并成为群主；`join:false` 未指定 `owner` 时第一个成员自动成为群主，可用 `group_ops owner` 转让给当前成员。`group_ops add` 可加已有 agent（传 `id`），也可不传 `id` 直接拉起一个闲置新成员（可带 `name` / `model` / `thinking` / `cwd` / `destroy_time`）。群主终止时群自动删除；全员停止且无待处理 `@` 时收到静默通知。
_Avoid_: admin、创建者、群管理员

**管理信息 (group management info)**：
群 id、群主、自己的身份与完整 role、当前全部成员及其完整 role，以及自上次管理信息版本以来的全部变更动作（created / member_added / member_removed / member_left / role_set / role_cleared / owner_set）。进群、加人、删人、改 role、指定群主时直接注入每个成员上下文，不截断、不折叠、不归档；同一回合或合并窗口内的多次变更合并为一张卡片，使用最新成员表并列出全部变更。模型可见内容只用 agent id 与 role，不带 agent 名称或群名。
_Avoid_: 群配置、roster 快照、成员列表（指代不清时用全称）

**群消息 (group message)**：
群聊里的一条发言（seq、发送方 id/名称、时间、正文、mentions）。可用 `group_ops send` 的 `mentions` 指定触发成员，也兼容正文 `@id` / `@name`（成员名与 agent 名同规则）；只有被 mention 的成员才会被触发并收到自己游标之后的未读增量（含未读的普通群消息）；历史超过 `groupHistoryMaxBytes`（默认 50 KiB）时从最旧端整条移入 `pi-herdr-agent/groups/<gid>.log` 归档文件，保留最新消息。
_Avoid_: 群聊记录、chat log

**静默通知 (quiet notice)**：
群内所有成员都停止轮次、没有待处理 `@` 且 `head > ownerNotifiedSeq` 时发给群主的一条 `kind="idle"` 群通知；同一 head 只通知一次。TUI 不再单独发 `group_notice` 卡片，而是以 `#!` 合并进群主的 `group_message` 卡片末尾（头行来源标 `stop`），并把群主游标之后的未读成员消息（过滤自己）一起注入上下文，触发群主一轮（历史 → notice → 回复）。
_Avoid_: 空闲提醒、idle 通知
