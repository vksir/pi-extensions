# Pi Extensions

我的 [Pi 编码助手](https://pi.dev) 扩展集合，以及同一批能力在 [Pi Roam](https://pi.dev) 上的插件（`plugins/`）。

## 兼容性

需要 Pi ≥ `1.5.2`；仓库的 Pi 开发依赖与 peer 依赖均以此版本为基线。

类型检查与回归测试（Node.js 24+）：

```bash
npx tsc -p tsconfig.json
node --test tests/*.test.ts
```

`tsconfig.json` 只做类型检查，不参与构建：扩展由 pi 直接加载 `.ts`。它把 `@earendil-works/pi-ai` 映射到 pi 的扩展视图（`pi-ai/compat` + TypeBox 的 `Type`/`Static`/`StringEnum`），与 pi loader 的运行时解析保持一致。

## 扩展列表

| 扩展 | 描述 |
|------|------|
| [pi-balance](extensions/pi-balance.ts) | 查询 AI 模型提供商余额/额度（支持 DeepSeek、Moonshot、OpenRouter、OpenAI Codex、OpenCode Go、智谱 GLM）；`/balance` 列支持的 Provider，`/balance all` 查全部，`/balance <provider>` 查单个 |
| [pi-notify](extensions/pi-notify.ts) | 任务完成后发送桌面通知（支持 iTerm2、Kitty、Ghostty、WezTerm、Windows Terminal）；需 Pi ≥ 1.3.0 |
| [pi-title](extensions/pi-title.ts) | 普通终端里 Agent 运行时在窗口标题显示旋转动画（有限 bg、待触发 cron、working 子代理也算），结束后恢复原标题，`titleAnimation` 可单独关闭；herdr 环境（两代）不修改窗口标题，`/name` 更名与会话启动（resume / `/reload` / 切换会话）时同步重命名所在标签（旧 herdr 经 CLI 直接寻址，herdr app 经 herdr-app CLI ls 寻址）；进程内子会话（ctx.mode 非 "tui"）不参与标题与标签管理 |
| [pi-token-stats](extensions/pi-token-stats.ts) | 统计 Token 用量（`/token`），写入 SQLite，按天/模型出图；`/token rate [1h]` 看时间窗内所有模型的速率（每个模型一行，最近用过的在前）；两块报告文案统一英文；footer 状态行里插入最近一次响应的首字时间与输出速率（`R1.5M 0.9s 42t/s CH97.1%`） |
| [pi-context](extensions/pi-context.ts) | `/context` 触发一次空转请求，导出这次请求的系统提示词与工具声明（含 codemode 动态描述），两者同源 |
| [pi-cron](extensions/pi-cron.ts) | 进程级 cron job：`cron` 工具（create / list / delete）按 cron 表达式反复把一段 prompt 交给 agent；人工入口是 `/cron [间隔] [once] <prompt>`（省略间隔按 `15m`）、`/cron list`、`/cron delete [id]` |
| [pi-btw](extensions/pi-btw.ts) | 顺带分派：仅在 herdr / herdr app 环境注册 `/btw [消息]`，新开一个标签，fork 当前会话启动 pi，可把消息作为首条消息递交；本轮还在跑时先把 fork 源截到上一个完整轮次，避免新会话继承半截 turn（见 [ADR-0008](docs/adr/0008-btw-forks-at-turn-boundary.md)） |
| [pi-bg](extensions/pi-bg.ts) | 后台运行：`bash_bg` / `codemode_bg` 立即返回，结束后把结果作为消息回发；普通任务 1 小时硬上限，`service: true` 常驻服务不设上限、不计入 working；前台 `bash` / `codemode` 超过等待预算（默认 3 分钟）自动转成后台任务；`bg_ops` 工具（list / show / kill）与 `/bg` 命令查看/终止，并与内置工具的启用状态联动 |
| [pi-herdr-agent](extensions/pi-herdr-agent.ts) | 用 herdr-core（hc）的终端树跑子 agent：`agent` 拉起、`agent_ops` 管理（list / send / kill），消息进来一律交给 pi 插入当前轮（不吞、不排队）；回信由 agent 自己 `send`，扩展不代发；`/agent list` 显示 agent 树；仅 herdr app + hc 环境生效 |
| [pi-herdr-terminal](extensions/pi-herdr-terminal.ts) | 用 herdr-core（hc）终端与用户共用交互式终端：`terminal` 工具（open / send / keys / read / capture / list / close，Pi Roam 同款增量读与 wait）；observer `terminal.attach` 维护 1 MiB 输出环 + 每 owner 游标，跨 `/reload` 保留，重连丢弃整屏不重读；`/terminal [list] | new | adopt <t> | show <t>`；仅 herdr app + hc 环境生效 |
| [pi-progress](extensions/pi-progress.ts) | 长任务进展：`progress` 工具让模型用一句话报告当前阶段，显示在输入框上方的 widget（每条带 `HH:MM`，最新一条有 `▌` 强调条，当前轮次最多 5 条），整棵树从非 working 回到 working（新轮次开始）时清空；`/progress` 按轮次列出本会话全部记录（含历史轮次）；子代理照常注册 |
| [pi-skill-visibility](extensions/pi-skill-visibility.ts) | 通过 settings.json 把指定 skill 从系统提示词的 skills 名录中隐藏；被隐藏的 skill 仍可用 `/skill:<名称>` 显式调用 |
| [pi-windows-fix](extensions/pi-windows-fix.ts) | Windows 兼容修复：路径工具里的 `/tmp/...` 改到系统临时目录，bash 里的 `>nul` 改成 `>/dev/null` |
| [pi-extension-setting](extensions/pi-extension-setting.ts) | 统一配置本仓库所有扩展：`/extension-setting` 打开与 `/settings` 同款的英文设置面板，切换开关与修改配置项；所有扩展都有 `enabled` 总开关 |

### 扩展设置（/extension-setting）

配置统一放在 settings.json 的 `extensionSetting.<扩展名>` 下；每个扩展都有 `enabled` 总开关，默认 `true`：

```json
{
	"extensionSetting": {
		"pi-bg": { "enabled": true, "promoteAfterSeconds": 180, "hud": true },
		"pi-title": { "autoName": true }
	}
}
```

`/extension-setting` 打开与 `/settings` 同款的二级设置面板：一级列出所有扩展，`Enter` 进入二级；二级是该扩展的开关与配置项，`Enter` / `Space` 切换或循环取值，字符串/数字项进入输入子菜单，每次修改立即写入 settings.json。`Esc` 逐级返回并关闭。面板文案全英文，改后 `/reload` 生效；打开面板不会上报 OSC 7501 的 blocked 状态。

写入全局 `~/.pi/agent/settings.json`（或 `PI_CODING_AGENT_DIR` 指向的目录）；配置在扩展加载阶段读取，改后 `/reload` 生效。项目 `.pi/settings.json` 也可以手写同样的结构，项目值覆盖全局值。只读 `extensionSetting`，旧版顶层键（`pi-bg`、`pi-title` 等）不再兼容，需要手动迁移。`pi-extension-setting` 本身也能关闭；关闭后需要手动改 settings.json 把 `extensionSetting.pi-extension-setting.enabled` 改回 true 或删掉该键。

`/balance codex` 需要先通过 `/login openai-codex` 登录 ChatGPT Plus/Pro 订阅。`/balance opencode` 查 OpenCode Go 的 5 小时/周/月额度，需要先配置 `opencode-go` 的 API Key。

### 进展行

`progress` 工具让模型用一句话报告当前阶段，例如「正在跑 auth 测试」。文本显示在输入框上方的 widget，每条带 `HH:MM`，最新一条的竖条与正文是紫色，历史行与 footer 统计行同色（dim）：

```
  20:12  Reading the failing test
  20:13  Patching the uploader
  20:14  Bumping the fixture
  20:15  Running the auth tests
▌ 20:16  Checking the retry path
```

不占 transcript。没有进展时 widget 隐藏，不留空行。

- widget 最多显示当前轮次最近 5 条，最新的在底部；更早的条目仍然写进会话，用 `/progress` 看。
- 清空由活动状态机驱动：只有整棵树从非 working 回到 working（新轮次开始）时才清空 widget，不认 `agent_start`。429 之类报错会结束当前 run 并自动重试，重试重新触发 `agent_start` 但整棵树从未空闲，进展不会被擦掉。轮次结束后保留最后一批，方便回看它停在哪里。
- 每条进展同时以 custom entry 写进会话，不进模型上下文；`/progress` 按轮次列出本会话全部记录（含历史轮次，resume / fork 后仍在）。
- 换行与多余空白压成单行；参数上限 120 字符，空文本返回错误。没有 UI 的模式（print）只返回确认，不写 widget。
- 会话启动与退出时清空 widget，进展行不会跨会话残留；轮次编号接着会话里已有的最大轮次。
- pi-herdr-agent 拉起的子代理（注入 `PI_AGENT_ID`）照常注册：它有自己的终端，进展行显示在它自己的 widget 里，记录写进它自己的会话。

`settings.json` 配置（改后 `/reload` 生效）：

```json
{
	"extensionSetting": {
		"pi-progress": {
			"enabled": true,
			"maxLines": 5
		}
	}
}
```

- `enabled` 默认 `true`；设为 `false` 时不注册工具、命令和事件，完全关闭。
- `maxLines` 默认 `5`，取值 `1`–`10`；超出范围按边界处理，非法值退回 `5`。它只影响 widget，`/progress` 始终显示全部记录。

回归测试：

```bash
node --test 'tests/pi-progress.test.ts'
```

### 首字时间与输出速率

footer 状态行里多一段首字时间与输出速率，位置在缓存读取与缓存命中率之间：`↑225k ↓42k R1.5M 0.9s 42t/s CH97.1% $0.090 7.1%/1.0M (auto)`。

- 首字时间（TTFT）= 第一个内容块到达时刻 − 请求开始时刻。请求开始用的是 assistant 消息的 `timestamp`（provider 发请求前打的点），所以包含网络往返与排队，正是用户等待首字的时间。一秒以内显示毫秒（`850ms`），再长显示秒（`1.2s`）。它只能在流式过程中测，所以只记内存里的最近一次：重启、切会话、老会话里的消息都不显示——此时只剩速率一段。
- 速率 = 最近一次完成的 assistant 响应的 output ÷ 该次耗时（`AssistantMessage.durationMs`，token/秒），两位数以上取整，个位数保留一位小数；老会话里的消息没有耗时记录，往前找最近一条有的。流式过程中显示的是上一次响应的首字时间与速率，本轮结束后更新。
- 两段都取自同一条 assistant 消息；消息没带耗时（比如老会话）时，首字时间也一并隐身，避免张冠李戴。
- footer 每帧都会渲染，`pi.getSettings()` 又会深拷贝整份设置，所以自动压缩开关按 5 秒 TTL 缓存；`/settings` 切换后 `(auto)` 角标最多延迟 5 秒更新。

pi 没有给 footer 留插槽，`setFooter` 只能整体替换，所以 `lib/footer-rate.ts` 用内置 `FooterComponent` 渲染原状态行，只往里面插一段首字时间与速率：路径、用量、命中率、上下文占比、模型右对齐、扩展状态行仍由 pi 自己管。插入多出的宽度从模型名前的留白里扣回，窄终端上留白不够才截断。代价是扩展上下文拿不到的几段不显示：虚拟模型的路由结果（`→ 物理模型`）与订阅标记（`(sub)`）。

### Token 用量与 SQLite 存储

`/token` 显示按天用量图、模型汇总与总计；`/token rate` 显示时间窗内所有模型的速率。两块报告的用户可见文案统一英文。

数据落在 `~/.pi/agent/pi-token-stats/token-stats.db`，每次 `turn_end` 在同一个事务里写三处：

- `turn`：原始明细，一轮一行（时间、会话、模型、用量、耗时、首字），留作以后做更细的查询。
- `day_model`：按天 × 模型的累计，柱状图与模型汇总读它。
- `session`：按会话的累计，仍写入库里，但 `/token` 报告不再展示会话平均。

写库在 **worker 线程**里（`lib/token-stats-worker.ts`）：`turn_end` 只 `postMessage` 一轮响应就返回，建库、迁移、SQLite 事务都在 worker 里按顺序执行；多进程抢写时 `busy_timeout` 的等待也不会卡住 TUI 的事件循环。worker 启动时用 `--disable-warning=ExperimentalWarning` 屏蔽 Node 22/23 的 SQLite 实验性警告，否则那行提示会被 pi 画进 TUI。`/token` 的查询同样走这个 worker（消息 FIFO，查询前投递的 turn 一定已提交），主线程不碰 SQLite。

多个 pi 进程（herdr 里的各个 agent、fork 出来的子会话）共用同一个库。并发写靠 SQLite 自己保证，不再手写锁文件：

- 建库时一次性切 WAL（写在库头里，后续打开不用再设置）；连接开 `busy_timeout=5000`。
- 每个 turn 用 `BEGIN IMMEDIATE` 事务，后写的事务在 SQLite 里排队等前一个提交，不会丢增量。
- 多个进程同时首次打开时，切 WAL 那个 PRAGMA 要短暂独占，代码里自带重试；始终抢不到就退回默认日志模式，功能不受影响。

旧版 `~/.pi/agent/token-stats.json` 会在数据库第一次打开时**静默迁移**一次（按天汇总 + 会话汇总）：动手前先复制成 `token-stats.json.bak` 备份，旧文件本身保持原样、不删除也不改写；数据库 `meta.legacy_json_imported` 记下已迁移，重开不会重复累加。迁移代码是临时的，集中在 `lib/token-stats-legacy.ts`，**下个版本连同 `pi-token-stats.ts` 里的唯一调用一起删除**。

### 速率视图（/token rate）

`/token` 仍是原来的用量报告；`/token rate` 是同一命令的另一个分支，只看速率：

- 默认过去 1 小时；可写 `/token rate 3h`、`/token rate 30m`、`/token rate 7d`、`/token rate all`
- 时间窗内用过的**每个模型各一行**，最近用过的排前面；所有会话、所有 pi 进程的 `turn` 明细都参与
- 表格四列：`Model`、`Avg TTFT`、`Avg Rate`、`Turns`，不显示用量；用量仍看 `/token`
- `Avg Rate` = 窗口内有耗时响应的 output 之和 ÷ 耗时之和，按 token 加权；`Avg TTFT` = 测到首字的样本均值；某模型没有计时/首字样本时该列显示 `-`
- 模型名过长时保留后缀、前面用 `…` 截断（provider 前缀重复度高、区分度在后半段），列宽受终端宽度限制，不撑出横向溢出
- 直接聚合 `turn` 明细，不需要新表，也没有 schema 迁移。**任何会改表或删数据的迁移，动手前必须先备份数据库**（`VACUUM INTO 'token-stats.db.before-migrate-<timestamp>'`），迁移失败从备份恢复

参数补全只列常用值：`/token` 提示 `7d` / `all` / `Out`，`/token rate` 只提示 `1h`；其他天数/小时窗口仍可直接手写，例如 `/token 3d`、`/token rate 3h`。

回归测试（Node.js 24+）：

```bash
node --test 'tests/pi-token-stats.test.ts' 'tests/token-stats-db.test.ts' 'tests/token-stats-client.test.ts'
```

### 上下文快照

执行 `/context` 触发一次空转请求：向会话发一条 `pi-context` 自定义消息，并让 agent 走一轮，快照写的就是这次真实请求。Agent 忙碌时不再触发，直接等本轮的下一次请求。

两份文件来自同一次请求，都用 `---` 抬头的 YAML 键值记录捕获时间与模型：

- `system-prompt.md`：抬头列出具名分段与各段字符数；正文就是模型实际收到的系统提示词。内容来自请求 transcript 的 system 消息，用的是 provider 读取提示词的同一组 replay 助手，与 provider 形状无关。
- `tools.md`：每个声明一节——`# 工具名` → `## 描述` → `## 定义`。描述按 Markdown 原文渲染（不套代码块，逐字保留、不截断），定义是 JSON，长文本位置留 `<见「节名」>` 占位；描述以外的长文本（如 grammar 定义）按 JSON 路径单独成节。抬头记录数量与原始 JSON 字符数。工具声明只能取自 provider 请求体，这是唯一带 `prepareLoadout` 改写与 provider 原生格式的地方。触发消息只在捕获那一次请求里出现，之后由 `context` 事件从每次请求里滤掉，不会长期占用上下文。不导出用户或助手消息、注册定义、统计信息或完整请求体。请求体没有 `tools` 字段时，文件会写明是「本次请求没有工具声明」还是「无法从该 API 读取」。

默认输出目录为 `~/.pi/agent/pi-context/`，可通过 `PI_CODING_AGENT_DIR` 改变 agent dir。

回归测试（Node.js 24+）：

```bash
node --test 'tests/pi-context.test.ts'
```

### 标题与 herdr 标签

普通终端里 Agent 运行时窗口标题播放旋转动画，结束后恢复原标题；`extensionSetting.pi-title.titleAnimation` 设为 `false` 可单独关闭（默认 `true`），关闭后扩展不再注册动画事件、不动窗口标题。两代 herdr 环境下都不修改窗口标题，无论该开关取值。

进程内子会话会在同一进程里重新加载扩展，并触发各自的 `agent_start` / `session_info_changed` 事件（`ctx.mode` 不是 `"tui"`）。pi-title 只认 `ctx.mode === "tui"` 的主会话：子会话不参与标题动画，子会话的更名也不会改写 herdr 标签。

`/name` 更名会话时同步重命名 pi 所在标签，两代都支持，寻址方式不同：

- **旧 herdr**（`HERDR_ENV=1`）：`HERDR_TAB_ID` 直接给出标签 id，经 `herdr` CLI（或注入的 `HERDR_BIN_PATH`）`tab rename` 更名。
- **herdr app**（`HC_TERMINAL_ID`）：标签 id 不在 env 里，先 `herdr-app ls` 找到装着本终端的 tab，再 `herdr-app do tab.rename` 改名（空名恢复按序号命名）。窗口未开、终端不在窗口里等失败静默放弃，详见 ADR-0005。

会话启动（`pi -c` resume、`/reload`、切换会话）后 pi 会把终端标题重写成 `π - <会话名> - <cwd>`；旧 herdr 在标签没有名字时显示的就是这个标题——恢复出来的命名会话因此会显示成 `π - abc - <cwd>`。所以会话名存在时，启动后同样把标签对齐到会话名，herdr 里仍旧只有 `abc`；无名会话启动时不动标签，既不洗掉人为改的标签名，也不把上一会话的名字留在新会话上。

**tab 自动命名**（只 herdr app）：新建会话的第一条人类消息交给模型生成一个 2-4 词、句子式的短标题，写进 tab 名。

- **长度硬限制 20 列**（中文 1 字 = 2 列，即中文 ≤ 10 字 / 英文 ≤ 20 字符）：提示词只是软约束，实测会超；herdr app 的 tab 条最多 170px、侧边栏行最多 200px（带 `·` 细节时 120px），超了就变省略号，所以代码里再截一次。
- **会话名永远优先**：`/name`、`--name` 启动的会话连模型都不调用；会话名被清空（`session_info_changed` 带 `undefined`）后 tab 回序号，已经花掉的自动命名机会不再补。
- **只认新建会话**：判据是会话里还没有真人消息（不能只看 `session_start` 的 reason——`pi -c` 的启动事件也是 `startup`），且不是 `fork`；resume / fork / reload 出来的有历史的会话不回溯命名，tab 保持原样。
- **子 agent 不参与**：进程内子会话的 `ctx.mode` 不是 `tui`；herdr-agent 拉起的子 agent 是独立进程，靠注入的 `PI_AGENT_ID` 认出来——它们的 tab 名由拉起方的 `--name` 决定。
- **一次触发内最多试 3 次**（0s / 1s / 3s 退避），全失败就放弃；生成期间被 `/name` 抢先则丢弃结果。
- **只是显示**：自动标题不写会话名、不进 `/resume` 列表；更名失败（窗口没开）静默放弃。斜杠命令、扩展投递的消息（pi-cron、herdr-agent peer）不算「第一条人类消息」。
- 旧 herdr 不参与：它未命名的标签里已经有终端标题（含 cwd）。

`settings.json` 配置：默认**关闭**，要显式打开；想换便宜的标题模型时指定 `provider/id`（缺省或解析失败时用当前会话模型）。

```json
{
	"extensionSetting": {
		"pi-title": {
			"autoName": true
		}
	}
}
```

```json
{
	"extensionSetting": {
		"pi-title": {
			"autoNameModel": "anthropic/claude-haiku-4-5"
		}
	}
}
```

`autoName` 只控制自动命名，`/name` 的同步更名总是生效；`titleAnimation` 只控制普通终端的标题动画，不影响 herdr 下的标签更名与自动命名。决策过程见 [ADR-0012](docs/adr/0012-herdr-tab-auto-name-via-llm.md)。

回归测试：

```bash
node --test 'tests/pi-title.test.ts'
```

### 顺带分派（/btw）

仅在 [herdr](https://herdr.dev) 环境注册（两代都支持：旧 herdr 注入 `HERDR_ENV=1`，herdr app 注入 `HC_TERMINAL_ID`）；其他环境扩展零 footprint，不注册任何命令。

`/btw [消息]`：新开一个标签（不命名，沿用 herdr 默认编号），在其中 fork 当前会话启动一个新的 pi（`pi --fork`，带全量上下文，fork 进当前工作目录）；当前会话不受影响。带消息时消息作为它的首条消息逐字递交，随启动 argv 递交（经 `--` 停止选项解析，pi 就绪瞬间即处理，零额外等待；见 [ADR-0004](docs/adr/0004-btw-message-in-pi-argv.md)）；不带消息时只 fork 并启动，新 pi 停在待输入状态，不会向当前会话发请求、也不触发轮次：

- **herdr app**：一条 `herdr-app do tab.new --folder <cwd> --argv '["pi","--fork",<会话文件>,"--",<消息>]'` 搞定（实测 herdr 转义对引号/`$`/多行/中文可靠）；无消息时 argv 就是 `["pi","--fork",<会话文件>]`，连 `--` 一起省掉。
- **旧 herdr**：`herdr tab create` → `herdr pane run <pane> pi --fork '<会话文件>'` → 轮询 `agent list` 等就绪（~0.5s）→ `pane send-text` + `send-keys enter`。全程不注册命名 agent；无消息时省掉就绪轮询与投递，只建标签跑起 pi。

以 `--no-session` 启动（无会话文件可 fork）时 `/btw` 直接报错拒绝，不降级成全新会话。标签与首条消息的代际编排在 `extensions/lib/herdr.ts`，与 pi-title 共用环境探测。

本轮还在跑时（模型正在生成、工具正在执行）敲 `/btw`，会话文件末尾必然是半截 turn：本轮的 user 消息已落盘但没有回答，或带 `toolCall` 的 assistant 还没有 `toolResult`。直接 fork 会让新 pi 把这半截当成自己的完整过去，从第一句话起就跑偏。所以忙碌时先由 `extensions/lib/session-snapshot.ts` 把会话截到**最后一个完整 turn 的边界**（一条不含 `toolCall` 的 assistant 消息），写进系统临时目录再 fork；成功通知会说明回退了多远、丢了几条未完成记录。代价是 fork 丢掉本轮进展，换来干净的历史。设计取舍见 [ADR-0008](docs/adr/0008-btw-forks-at-turn-boundary.md)。

回归测试（Node.js 24+）：

```bash
node --test 'tests/herdr.test.ts' 'tests/pi-btw.test.ts' 'tests/session-snapshot.test.ts'
```

### 后台运行（bash_bg / codemode_bg / 前台转后台）

两个后台工具都是内置工具的**薄壳**：真正的执行委托给 `bash` / `codemode`（`ctx.executeTool`），因此截断（`bash` 是尾部 2000 行 / 50KB + 全文临时文件；`codemode` 是它自己的 10k token 预算）、退出码、结构化输出、`tool_call` hook 与权限检查全部与内置逐字一致；后台脚本里调 `tools.*` 的语义也与 `codemode` 相同。为什么不自研、也不做成 `bash` 的一个参数，见 [ADR-0006](docs/adr/0006-bg-tools-delegate-to-builtin.md)。

- **TUI 回显与内置 bash 工具一致**：完成消息卡片、`bg_ops show` 的工具结果、`/bg show` 的卡片，折叠时都只画最后 5 个视觉行（按终端宽度折行后的行）并在顶部提示 `ctrl+o to expand`；输出被内置工具截断时，正文末尾的脚注改画成 `[Full output: … Truncated: showing X of Y lines]` 一行。模型看到的正文不变：`bash_bg` 继承内置 bash 的尾部截断，`codemode_bg` 继承 codemode 的 token 截断。实现集中在 `lib/tui/visual-tail.ts`。
- **在跑清单常驻在编辑器下方**：`bash_bg` / `codemode_bg` / 晋升出来的任务一行一个，形如 `● 3706cd52  bash_bg  2m18s  npm test`；耗时用整秒，5 分钟内每秒刷新，5–60 分钟每 15 秒刷新，1 小时以上每 1 分钟刷新。卡片有渲染缓存，其它 UI 帧不重复算耗时，任务生命周期变化时复用同一组件只推一帧。普通任务在前、常驻服务在后，服务只用标记 `◆` 区分（普通任务是 `●`，不再写 `(service)`）。来源标签与耗时列宽都取本次要画的最长值，所以混了 `codemode_bg`、耗时长短不一时，耗时和后面的命令（摘要）都上下对齐；全是 `bash_bg` 且耗时同长时不多补空格。窄于 64 列放弃对齐，把宽度留给摘要。任务最多 3 行、服务 2 行，多出的收成 `... N more`（与 `bg_ops list` 同一写法）；0 个在跑时整块消失，不留空行。关闭后工具、`/bg` 与回传都不受影响。
- 启动返回只有一行 `bg_job b3f1a2c4 started in background.`（TUI 结果行：`service: true` 时末尾多一段 `(service)`），完整结果**不**出现在 tool result 里，而是任务结束时以自定义消息 `pi-bg` 回传：头行 `[bg_job b3f1a2c4] bash_bg · npm test — done · exit 0 · 12s`，空行后是内置工具的原样输出（空输出为 `(no output)`）。
- 回传走 `pi.sendMessage(..., { deliverAs: "steer", triggerTurn: true })`：不打断当前 LLM 调用，当前 turn 的工具跑完、下次调用前投递；agent 空闲时立刻起一轮。
- **有限任务 1 小时硬上限**：`bash_bg` / `codemode_bg` 的普通任务最多跑 1 小时，到点中止并按失败回传；前台晋升的任务从原始调用开始算同一小时。`service: true` 表示常驻服务，没有这个上限，也不计入活动状态的 working；它仍然占用并发名额、结束后照常回传。
- 后台任务受**自己的** `AbortController` 约束。发起它的 tool call 被 Esc 中断不会连坐杀掉后台任务。
- **前台自动转后台**：模型直接调用 `bash` / `codemode` 时，超过等待预算还没结束，就把执行中的命令/脚本转成后台任务、立刻把控制权交还模型，进程/沙箱**不重启**。返回 `bash promoted to bg_job b3f1a2c4 after 5m00s. Still running, last output 1m42s ago.`，之后按后台任务同一套回传。为什么可以覆盖内置工具、以及这条能力的退场条件，见 [ADR-0010](docs/adr/0010-foreground-budget-promotes-to-bg.md)。
  - 只发生在模型直接调用那一层：脚本里的 `tools.bash`、`bash_bg` 的委托都是嵌套调用，永不转后台，返回形状与内置逐字一致。
  - 模型显式给的 `timeout` 照旧透传给内置实现：到点仍然失败，只是不再让整轮陪它卡住。
  - 晋升不受并发上限限制；`bash_bg` / `codemode_bg` 仍受 64 上限。
  - 晋升后父轮 Esc 不再连坐（与后台任务一致）。
  - 等待预算 = `settings.json` 的 `extensionSetting.pi-bg.promoteAfterSeconds`（默认 `180`，`<= 0` 关闭；关闭时连覆盖版都不注册）。
- **任务 id 一律写成 `bg_job <id>`**：`bg_ops` 只是工具名；任务本体叫 bg job，引用一律用 `bg_job` 前缀。启动返回、完成消息、列表、`bg_ops kill` 的回显都是 `bg_job a3307cb8 started in background` 这种形式。裸 8 位十六进制 id 与子 Agent 的 id 同形，模型会误调 `get_subagent_result`，所以 id 从不单独出现。
- `bg_ops` 工具与 `/bg` 命令：列出在跑任务与最近 20 条已完成记录；`bg_ops show <id>`（或 `/bg show <id>`）打印命令/脚本、状态与输出（在跑任务给已产出的部分）；`bg_ops kill <id>`（或 `/bg kill`）中止任务，连带杀掉它的进程树。`bash_bg` / `codemode_bg` 同时最多 64 个任务，超出直接拒绝（转后台的不占这个名额）。
- **来源标签分两类**：起过的写 `bash_bg` / `codemode_bg`，转后台的写 `bash (promoted)` / `codemode (promoted)`。`bg_ops list` 的行、`bg_ops show` 的结果头行（`bg_job <id> — …`）、完成消息头行、`/bg` 卡片、TUI 里的任务行，全部共用 `originLabel()`——两类任务的 kind 相同，不写这个标签就分不出哪条是被接走的。
- **没有 `wait`**：任务结束后结果**只**以 `pi-bg` 消息回传，收尾在后台完成，不阻塞任何一轮。提示词里因此有一条《Never wait, poll, or sleep for a bg job》——干等既拿不到更快的答案，又白占一轮；晋升出来的任务同样是 bg job，也被同一条规则管住，守则后半句直接告诉模型「做别的活或立刻结束回合」。晋升返回里另补一句回传事实（“输出会作为消息回来”）：曾观察到模型晋升后接不上远处的守则，连环再拉 sleep，把事实放到决策点才接得上。
- **与内置工具的启用状态联动**：三个工具都在 `session_start` 里注册，注册前读 `getActiveTools()`。`bash` 未启用就根本不注册 `bash_bg`，`codemode` 未启用就不注册 `codemode_bg`，两个都未启用就连 `bg_ops` 也不注册。schema 直接复用 `getAllTools()` 里内置工具的那一份，所以 pi 给内置工具加参数时这里不用跟。`prepareLoadout` 只兜「会话中途被 `setActiveTools` 关掉」这条快照覆盖不到的路径。
- **存续域与会话绑定**：`/new`、`/reload`、`/resume`、`/fork`、退出都会触发 `session_shutdown`，一律中止全部在跑任务；`/new` 与 `/reload` 还会重建扩展实例，任务表随之清空。已完成但未回传的结果随会话一起消失，与 pi-cron 同一取舍（[ADR-0001](docs/adr/0001-cron-tasks-are-process-scoped.md)）。
- **文案**：给模型的文字全部在 `extensions/prompt/pi-bg.ts`，规则见 `extensions/prompt/README.md`。两条跨调用的规则（《长命令用后台工具》《不许 wait / poll / sleep》）都挂在 `bg_ops` 的 `promptGuidelines` 里：守则平铺进 rules 段，本来就不分工具，而工具叫 `bg_ops`、任务本体叫 bg job（引用写作 `bg_job <id>`），挂一处就盖全；只有一个后端可用时第一句由 `backgroundTools()` 自动收窄到那个工具名。除晋升返回的回传事实外不写进返回值。
- **缓存稳定性**：三个工具在首次 `session_start` 注册一次（幂等守卫挡住 `rebindCurrentSession` 的二次触发），`description` / `promptSnippet` / `parameters` 全部确定，`prepareLoadout` 是纯函数，所以一局会话内系统提示词、工具列表与顺序都不变。`session_shutdown` 不区分 reason，五种理由都是「离开这个会话」。
- **Windows + Git Bash 的不保证项**：pi 的 `killProcessTree` 在 Windows 上用 `taskkill /F /T <pid>`，而 MSYS 子进程（`sleep`、`grep` 这类）在 Windows 记录的父进程并不是 bash，所以中止后可能残留孤儿进程。对前台 `bash` 调用按 Esc 是**完全一样**的行为，不是 pi-bg 引入的。所以 `/new` 与 `bg_ops kill` 保证的是「本次会话不再回传、内置执行已收到 abort」，**不是**「进程一定被杀死」——这个保证在 Windows + MSYS 上是弱的。

`settings.json` 配置（改后 `/reload` 生效）：

```json
{
	"extensionSetting": {
		"pi-bg": {
			"promoteAfterSeconds": 180,
			"hud": true
		}
	}
}
```

- `promoteAfterSeconds` 默认 `180`；`<= 0` 关闭前台等待预算，连覆盖版都不注册。
- `hud` 默认 `true`；`false` 不挂编辑器下方的在跑清单（工具、`/bg`、回传都不受影响）。

回归测试（Node.js 24+）：

```bash
node --test 'tests/pi-bg.test.ts'
```

### 子 agent（herdr-agent）

子 agent 跑在 herdr-core（hc）的终端树里：每个 agent 都是 headless hc 终端里一个**交互式 pi** 进程，herdr-app 把它挂在父 tab 下当 sub-agent 显示（`agent.focus` 可临时给它一个 pane），pi 退出即销毁终端。只在 herdr app + hc 环境注册（`HC_TERMINAL_ID` 与 `HC_TERMINAL_SOCKET` 都在）。设计取舍见 [ADR-0007](docs/adr/0007-herdr-subagents-live-in-hc-terminal-tree.md)；活动状态、OSC 适配与 bg/cron 门禁见 [ADR-0017](docs/adr/0017-activity-state-and-osc-status.md)。

三个工具（加一个群聊工具）：

- `agent { prompt?, name?, model?, thinking?, cwd?, resume?, destroy_time? }`：拉起子 agent，等 pi 就绪且 prompt 送达后返回 id / name，不等结果。`name` 是 hc 终端名（侧边栏显示），1–32 位 `[a-z0-9._-]`、活终端间唯一，非法或重名直接报错；省略用 agent id。`model` / `thinking` 省略时继承父 agent 当前值。`cwd` 是子 agent 的工作目录，相对路径按自己 cwd 解析，目录不存在就递归建；省略用自己的。答案不会自动回来：子 agent 要用 `agent_ops send` 或 `group_ops send` 发给你。`destroy_time` 控制空闲销毁（见下文），默认 180 秒，`0` 表示永不销毁。群成员不要用 `agent` 启动，走 `group_ops add`。
- `agent_ops { action, id?, message?, type? }`：`list`（只看得到自己、一级父、一级子、兄弟）、`send`（发给任意 agent 或群 id；发给群时 `type` 被忽略，正文里的 `@id` / `@name` 触发成员；发给 agent 时 `type` 取 `ask`（默认，要回）、`send`（不用回）或 `reply`（回答），不检查对方状态）、`kill`（只能结束自己的后代；先发 ctrl+d 请它自己退出，宽限内没走再硬杀）。派发规则见下。群发更推荐使用 `group_ops send`。
- `group_ops { action, group?, name?, id?, role?, join?, owner?, members?, message?, mentions?, model?, thinking?, cwd?, destroy_time? }`：群聊管理。标准建群流程写在工具的 `promptGuidelines` 里：先 `create`，再逐个 `add`。`create` 建群并默认让建群者入群成为群主；`join:false` 可让建群者不入群，`owner` 指定初始群主（必须是最终成员），`members` 在建群时直接加入运行中的 agent id 列表；无群主时第一个成员成为群主。`add` 传 `id` 加已存在的运行中 agent，不传 `id` 则在加群时拉起一个新的闲置成员（可带 `name` / `model` / `thinking` / `cwd` / `destroy_time`；`name` 规则同 `agent` 的终端名：1–32 位 `[a-z0-9._-]`、活终端间唯一，非法或重名直接报错，省略用新 id；显示名与 hc 终端名 / tab 名一致；不发送初始 prompt、不触发初始轮次，先收到完整管理信息，等被 mention 才开第一轮）；`id` 与创建参数不能同用。`remove` / `role` 管理成员与完整 role 文本；`owner` 把群主指定给某个现有成员；`send` 发群消息并用 `mentions`（成员 id 数组）显式触发成员（正文 `@id` / `@name` 解析也兼容并与 `mentions` 合并去重），结果明确返回 `Triggered ...` 或 `Triggered none.`；`list` / `show` 查询；`delete` 删除。修改类动作允许群主或建群者调用，发群消息要求是群成员。

消息格式：

```xml
<agent_message from="183afa" name="sum-check" type="ask">
  <content>
    正文
  </content>
  <note>
    Your output is not returned automatically. Use agent_ops send with type="reply" to reply.
  </note>
</agent_message>
```

`type` 是 `ask` / `send` / `reply` / `notice`：`ask` 要回、`send` 不用回、`reply` 回答、`notice` 只由扩展发。只有 `ask` 带 `<note>`。正文统一缩进 4 格，解析时剥回。设计取舍见 [ADR-0014](docs/adr/0014-message-envelope-is-xml.md) 与 [ADR-0016](docs/adr/0016-reply-duty-and-event-driven-ledger.md)。

TUI 里这些消息以卡片显示（模型看到的仍是上面的 XML）：加粗紫色 `agent_message` 标签 + `← 名字 (id) · 类型` 头行，正文顶格；超过 4 行折叠成 `… N more lines · ctrl+o`，按 ctrl+o 展开。出站的 `agent_ops send` 同理：加粗 `agent_ops send <id>` 头行，消息内容写在下面，超过 3 行折叠。

人工入口：`/agent list` 以**卡片式森林**渲染当前 hc session 的 agent 树——每棵独立的树一块（`▌` 引导），名字在前、id 在后，状态右对齐（不显示 cwd）；根显示 pi 会话名（无会话名时 `(root)`）；`●` 自己、`↑` 父 agent，父终端已消失的 agent 标「失联」。

身份与寻址：

- 子 agent id 是拉起时生成的 6 位十六进制短码，pi 会话 id 推导为 `pi-<id>`；resume 按 id 找会话文件重新拉起，不需要登记表。根 agent（人启动的 pi）的 id 取自己会话 id 末尾 6 位，写进终端的 `pi.agent.root` label 供树里其他 agent 认出来；label 写不进去时退回 hc 地址。
- `name` 只作显示；等回信状态、会话路径等可变语义不进 hc label。发现靠创建时写入的 label `pi.agent=<id>`。
- 拉起时注入 `PI_AGENT_ID` / `PI_AGENT_NAME` / `PI_AGENT_PARENT` / `PI_AGENT_ROOT` / `PI_AGENT_DEPTH`，子进程的扩展据此知道自己是谁、在树里的哪一层；另外注入 `PI_AGENT_DESTROY_TIME`（空闲销毁秒数）。

约束：

- **传输**：agent 消息走 hc 文档收件箱 `am.<id>`（`doc.get` / `doc.set` + `docs` 事件）：发送方带版本号 CAS 追加，接收方订阅并取走清空，完全不碰终端输入框。设计取舍见 [ADR-0019](docs/adr/0019-agent-messages-travel-via-hc-doc-inbox.md)。
- **派发**：收到 agent 消息一律原样交给 pi：空闲就起一轮，忙就按 pi 的 steering / follow-up 模式插进当前轮；扩展不吞消息、不排队、不合并。收工时如果自己还欠着 `ask` 的回信：先用 `agent_before_settle` 提醒自己一次并续一轮，仍不回就给对方补一条 `type="notice"`。设计取舍见 [ADR-0012](docs/adr/0012-agent-replies-are-sends.md)、[ADR-0013](docs/adr/0013-inbound-messages-are-inserted-not-queued.md) 与 [ADR-0016](docs/adr/0016-reply-duty-and-event-driven-ledger.md)。
- **等回信**：发出的 `ask` 记一笔（同一目标一条）；收到任意一条 `reply` 或对方的 `notice` 就整笔销掉；`send` 是单向消息，不记账。A 只订阅 hc 事件，不轮询：`blocked` / `error` 发提醒，`finished` / `removed` 核一次并补 `It exited without replying.`；`idle` / `done` 的停住提醒归对方自己（`agent_before_settle`）。收工前的催回信在 TUI 里显示为一张 `agent_message  ↻ still owes a reply` 卡片（标签与普通消息卡片同字同色）；通知先发成功再销账，发不出去留账，等下一次事件再试。
- **空闲销毁**：子 agent 在 settle 之后开始计时，安静满 `destroy_time`（默认 180 秒）就自己 `ctx.shutdown()`，pi 退出后 hc 按 `rm: true` 删掉终端；会话文件仍在磁盘上，按 id `resume` 就能回来。`0` 表示永不销毁。
- 只有「安静」才计时：没有 bg（任务或 service）、没有 cron 排期、没有活着的子终端。任何新入站（`send` / 人打字 / cron 投递）立即清零。
- 每 30 秒一拍检查，销毁最多迟到一拍；`hc.list` 读不到时按「忙」处理。一个 `destroy_time: 0` 的子 agent 会永久钉住父 agent（父永远有子），要收尾就用 `kill` 或删 cron。
- 树深默认最多五层（root → 子 → 孙 → 曾孙 → 玄孙），深度 4 的 agent 不再注册 `agent`；上限可用下方 `maxDepth` 配置。
- resume 不允许换模型 / 思考级别：传了与会话记录不一致的值直接报错（避免缓存整体未命中）。
- resume 也不允许带 `cwd`：pi 的 `--session-id` 只在「cwd 对应的 sessions 目录」里按 id 找会话文件，换目录会静默开一个空会话、丢掉历史，所以直接报错。
- `kill` 只允许自己的后代；它先发 `ctrl+d`（每下宽限 5 秒，最多两下），宽限内没退出才 `hc.kill` 硬杀。root 正常退出时递归清理直接子 agent；硬崩溃留下的孤儿在 `list` 里标 `orphan`。
- 拉起时 `no_notify: true`：hc 的 note 不进消息通道；消息只有 agent 之间的 `send`。
- 子 agent settle 时保留 pi 内置 reporter 的原生 OSC `done`；herdr app 的 agents mod 会把没有 pane 的子 agent 显示成 `idle`（结果已交给父代理，父代理的 `done` 才是新闻），有 pane 的子 agent 保留自己的 `done`。扩展不再改写 stdout。
- 中止（Esc）时没有「待办队列」这种东西，下一条消息进来才会重新开工；对方挂了会收到扩展补的 `type="notice"` 消息（见下文「等回信」）。

群聊（同一 hc core 内）：

- 群数据走 hc 文档：群 `gr.<gid>`、群索引 `gr.index`、成员状态 `gp.<agentId>`；群消息触发、管理信息更新和群通知复用 `am.<agentId>` 收件箱。被 mention 的成员只收到自己游标之后的未读增量；管理信息（群 id、群主、自己的身份、完整成员表/role，以及上次版本之后的全部变更动作）在成员表/群主变更时直接注入上下文，不折叠、不归档；同一回合或合并窗口内的多次变更会合成一张卡片并列出所有变更。模型可见的群消息、管理信息与群工具返回一律只用 agent id 和 role，不包含 agent 名称或群名（`gr.changes`/TUI 详情保留名称供人看）。
- 群主必须是群成员；`group_ops create` 默认 `join:true`，建群者自动入群并成为群主；可传 `join:false` 保持群外，用 `owner` 指定群主、`members` 指定初始成员；未指定群主时第一个成员默认成为群主，可用 `group_ops owner` 更换。群成员通过 `group_ops add` 添加：传 `id` 加已有 agent，不传 `id` 直接拉起一个闲置成员（初始 idle、不跑初始 prompt，管理信息在首次被 mention 前已注入会话）；`agent` 工具不再带 `group` / `role` 参数。群消息只有被 mention 的成员才会触发并收到自己游标之后的未读增量（含未读的普通群消息）；全员停止且无待处理 `@` 时，群主收到 idle 群通知前会先补齐群主游标之后的未读成员消息（历史 → 通知 → 回复，过滤自己发的消息），管理信息刷新不单独注入群历史；群消息/通知在目标忙时用 `deliverAs: "followUp"` 排到当前轮结束后，不打断正在进行的轮次。群消息可用 `group_ops send` 的 `mentions` 显式触发，也可继续用 `agent_ops send` 配合正文 `@id` / `@name`。TUI 里 `group_ops` 调用行以目标（`[@a @b]` mentions / 代理）为主、群名作为灰色次级信息放在后面；`group_ops send` 成功结果行不再重复显示（调用行已有 mentions 与正文，错误仍显示）；群聊卡片默认折叠只显示 name（无 name 显示 id），展开（ctrl+o / 点击）附 id；`group_management` 头行不带箭头、显示群名 / owner / 变更数，变更动作按 `+` / `-` / `~` / `★` 着色，成员表 owner 优先并标 `· owner` / `· you`，管理变更默认按 5 秒窗口合并；`group_message` 头行不显示群名，突出触发来源（`mention` / `stopped`）；有人 @ 自己时显示 `<sender> → @you`，普通发送方只在每条 `#seq 发送方 → 目标` 里看。正文采用引用栏式：`#seq` 顶格加粗，正文每行带顶格 `│` 轨道，正文内空行保留为 `│`，两条消息之间是真正的空行；idle 通知以 `#!` 顶格加粗合并在卡片末尾（折叠时也显示，不再单独发 `group_notice`；只有通知时只显示头行 + `#!` 行，不打印原始 XML）。群主终止（`session_shutdown(quit)` 或根 agent 切会话导致 id 变化）自动删除群；成员终止自动退群；成员在群期间不参与空闲销毁；仍在成员表但无 live 终端的成员被 mention 时按 `pi-<id>` 自动 resume。所有成员停止且没有待处理 `@` 时给群主发一张 `group_message` 合并卡（来源 `stopped`，未读成员历史 + 末尾 `#!` idle notice），并触发群主一轮。
- 群历史保留窗口按字节上限控制（默认 50 KiB，对齐 bash 的 50 KB）；超限时从最旧端整条消息移入 `~/.pi/agent/pi-herdr-agent/groups/<gid>.log`，绝不在消息中间截断；被触发成员看到截断提示和归档路径。群名只存文档/索引供人工查看，不进入模型可见文案；TUI 的群消息/管理/通知卡片显示群名与有意义的成员名称，默认名称（`π - ...`、`(root)`、与 id 相同）不显示。
- 人工入口：`/group`（无参数等同 `/group list`，只显示当前身份创建/加入过的群；`/group list-all` 显示全部群，与 `/agent list` / `/agent list-all` 同机制）、`/group show <gid>`、`/group history <gid> [n]`、`/group export <gid>`（导出归档 + 保留窗口为 Markdown `.md` 到系统 Temp 目录）。`/group` 输出参考 `/agent list` 的树卡片：列表右侧对齐 owner/人数/消息数，`show` 用 `▌`/`├─`/`└─` 展示 owner 与成员 role，`history`/`export` 每条消息以 `#seq 发送方 [· owner] → @mention 目标` 明确方向。不提供用户侧建群/成员管理命令。

`settings.json` 配置（改后 `/reload` 生效）：

```json
{
	"extensionSetting": {
		"pi-herdr-agent": {
			"maxDepth": 4,
			"groupHistoryMaxBytes": 51200
		}
	}
}
```

- `maxDepth` 是树深上限：root 是 `0`，深度达到它就不再注册 `agent`。默认 `4`（五层）；`0` 表示连直接子 agent 也不允许。
- `groupHistoryMaxBytes` 是群历史保留窗口字节上限，默认 `51200`（50 KiB，对齐 bash 工具）；超限按整条消息淘汰最旧消息到归档文件。
- 上限整棵树共用一个：root 读配置后注入 `PI_AGENT_MAX_DEPTH`，子 agent 继承，子树 cwd 里的项目配置不会把树撑得比 root 允许的更深。

回归测试：

```bash
node --test 'tests/pi-herdr-agent.test.ts'
```

### 终端（herdr-terminal）

用 herdr-core（hc）的终端与用户共用交互式终端：模型通过 `terminal` 工具开 / 写 / 增量读 / 截屏 / 列 / 关终端，用户在 herdr-app 的同 tab 窗格里看并直接输入同一个终端。只在 herdr app + hc 环境（`HC_TERMINAL_ID` 与 `HC_TERMINAL_SOCKET` 都在）注册。

`terminal` 工具的 action：

- `open { name?, cwd?, command?, wait?, match?, ignoreCase?, timeout? }`：新开一个 hc shell（默认 cwd 为当前工作目录），作为 pi 终端的子终端（`parent = HC_TERMINAL_ID`，不写 `herdr.space` / `herdr.tab` label）。herdr-app 会把它像子代理（helpers）一样列在父级的下一层级，不占 tab 分屏；需要 pane 时用 `/terminal show <t>` 或 herdr-app 的 peek / Keep。有 `command` 时在 attach 流建立后打入。agent 同时运行中的终端上限默认 8。
- `send { terminal, text, wait?, ... }`：hc `terminal.send`（粘贴文本 + Enter；会等人工草稿，`blocked` 拒绝且不暴露 `force`）。
- `keys { terminal, keys, wait?, ... }`：hc `terminal.keys`（`enter` / `esc` / `tab` / `up` / `down` / `left` / `right` / `ctrl+c` / `alt+x` / `f5` / `a`…）。
- `read { terminal, wait?, ... }`：**只读上次未读内容**。每个被跟踪终端有一条 framed `terminal.attach({observe:true})` 原始输出流，输出先进进程级 broker 的 `OutputRing`（1 MiB，绝对偏移）；每 owner 一个读游标，`read` 只处理 `ring.since(cursor)` 对应的新输出并推进游标。全屏程序（扫描 DECSET/DECRST 47/1047/1049）返回当前屏幕并标 `screen: true`，同样推进游标；无新字节时不返回屏幕，避免重复。
- `read` 的文本不是把原始字节展开（PowerShell 等行编辑器用光标定位重绘会产生大量重复），而是取 hc 终端仿真器的屏幕快照做增量差集：首次读返回干净快照全文；之后按行 LCS 只返回新增/改写的行（行尾追加只给追加部分）；尺寸变化（窗格 resize 重排）时按无换行字符前缀切出新增文本。
- `capture { terminal, scrollback? }`：hc `terminal.read` 的屏幕 + 历史纯文本，**不动读游标**。
- `list` / `close { terminal }`：列出本会话终端（含 person / 已结束）；关闭会 kill + rm 并释放流/环/游标。
- 等待字段（open / send / keys / read 共用，Pi Roam 同款）：`wait: quiet | exit | none`、`match`（JS 多行正则，可 `(?i)`）、`ignoreCase`、`timeout`（≤120s，超时不是错误，`waited` 报结束原因）。
- 工具成功返回为 XML（参考 pi-herdr-agent 的 `<agent_message>` 信封）：单终端动作返回 `<terminal_result action="read" terminal="t7" name="dev" state="running node" cwd="/repo" screen="true"><content>…</content><note>…</note></terminal_result>`（`<content>`/`<note>` 各缩进 4 格）；`list` 返回 `<terminal_list count="N">` 与 `<terminal …/>` 行；`close` 返回自闭合 `<terminal_result action="close" terminal="t7"/>`。错误仍保持 `Error: <message>.` 前缀。

共享与生命周期（非显然约束）：

- 会话范围靠 `pi.term.owner` / `pi.term.opener` label：owner 是根会话 id 的 6 位短码（`pi-herdr-agent` 子 agent 继承 `PI_AGENT_ROOT`）；所有目标操作先校验 label 且拒绝操作 pi 自己。
- 新终端不写 `herdr.space` / `herdr.tab` label，只以 `parent = 本终端` 挂在 pi 下：herdr-app 把它显示为子代理/helper 的下一层级，而不是在 pi 所在 tab 里分屏。
- observer attach **不传 `resize_notifications`**：herdr-core 只有在 `resize_notifications` / `size_control` 的 viewer 上才发 resize repaint，因此用户调 herdr-app 窗格尺寸不会把整屏重绘塞进增量流；每帧 DATA 回 CREDIT，避免 core 4 MiB 溢出 repaint。
- Windows 上 hc 的 `foreground` 经常只报回 shell 自身（PowerShell 的子进程可能 breakaway 出终端的 Job Object）；扩展在 hc 报回同 pid 的 shell 时用 PowerShell 查 `Win32_Process` 按父 PID 补查最新活子进程（短 TTL 缓存 + 单飞），据此显示 `running <name>` 或 `at the prompt`，不再默认显示 unknown；只有查询失败才退回 Pi Roam 的 `foregroundUnknown` 文案。
- 首次 attach 的首帧 paint 作为该 owner 的未读基线进入环，只会在第一次读出现一次。`/reload` 复用挂在 `globalThis` 上的 broker（流/环/游标都在）；attach 流断开重连、或进程重启遇到已读过的 adopted 终端（`~/.pi/agent/pi-herdr-terminal/read/<owner>/<terminal>.json` 标记）时走 discard-until-quiet：整屏 paint 全部丢弃，只接之后的新字节，结果标 `gap`（宁可丢少量重连输出，绝不重复已读内容）。
- 退出（`quit`）时杀掉扩展创建的子终端（parent 是本终端）并删除记录；`/terminal adopt` 进来的外部终端只摘 `pi.term.*` label，不杀。`/new` `/resume` `/fork` 不杀旧终端，按 owner 隔离。
- 读结果文本来自 hc 终端屏幕快照的差集，不展开原始重绘字节；未变化/未改写的行不会重复返回。

人工入口：`/terminal`（列出当前会话终端）、`/terminal new`（当前目录开一个人工终端，opener=person）、`/terminal adopt <t>`（把已有 hc 终端纳入会话）、`/terminal show <t>`（先 `herdr-app do pane.focus`，不在窗口则 `terminal.keep --place down`；herdr-app 不可用时提示 `hc attach <t>`）。

`settings.json` 配置（改后 `/reload` 生效）：

```json
{
	"extensionSetting": {
		"pi-herdr-terminal": {
			"maxTerminals": 8
		}
	}
}
```

- `maxTerminals`：每个会话同时活着的 agent 终端上限（1–32，默认 8）。

回归测试：

```bash
node --test 'tests/pi-herdr-terminal.test.ts' 'tests/hc.test.ts'
```

### 通知配置

pi-notify 仅在交互 TUI 模式发通知，RPC/JSON/print 等非交互模式下静默。

settle 之后如果还有有限 bg 任务、待触发的 cron 或正在工作的子代理，不发通知——这些活结束会再起一轮，等真正空闲时再提示。`service` 后台进程和 idle 子代理不压住父代理的通知。作为 herdr 子 agent 运行的会话（有 `PI_AGENT_ID`）同样不通知：它的一轮结束不是人在等的那件事。

在两代 [herdr](https://herdr.dev) 终端环境中（旧 herdr 注入 `HERDR_ENV=1`，或 herdr-core 注入 `HC_TERMINAL_ID`）默认启用；如需在 herdr 中禁用，在 settings.json 中配置：

```json
{
	"extensionSetting": {
		"pi-notify": {
			"disableInHerdr": true
		}
	}
}
```

如需整体禁用扩展（任何环境下都不发通知），配置：

```json
{
	"extensionSetting": {
		"pi-notify": {
			"enabled": false
		}
	}
}
```

## Pi Roam 插件

`plugins/` 是一个 Pi Roam 多插件仓库（`plugins/package.json` 的 `chord.plugins` 列出插件），每个插件子目录有自己的 `plugin.json`、`package.json`、`README.md` 与测试，命名空间统一为 `vksir.*`；插件可共享 `plugins/prompt/`（模型可见文案，按插件一文件）与 `plugins/lib/`（共用纯函数），依赖与 pi 扩展一起装在仓库根 `node_modules`。各插件的页面 UI 文案均有英文与简体中文（`zh-Hans`）两套，由 Pi Roam 当前语言（用户设置或环境语言）通过 `useMessages` 自动切换；模型可见文案仍只有英文。

| 插件目录 | 插件名 | 描述 |
|----------|--------|------|
| [plugins/pi-token-stats](plugins/pi-token-stats) | `vksir.token-stats` | Token 用量统计：与 pi agent 的 `pi-token-stats` 扩展共用同一个 SQLite 库 `~/.pi/agent/pi-token-stats/token-stats.db`（同一 schema、WAL 并发写、旧 `token-stats.json` 静默迁移），session worker 用 Durable `afterResponse` 钩子记录每次响应的 usage/耗时（不采集首字时间）；只提供一个 Token stats 页面应用（`/token`、`/token rate` 的人工查看入口：7 天/30 天/全部用量图与模型汇总、1h/3h/7d/all 速率表），与原扩展一样不提供 agent 工具或命令 |
| [plugins/pi-skill](plugins/pi-skill) | `vksir.skill` | VK Skill（原 `pi-skill-visibility` 的 Pi Roam 版，后续 skill 能力都扩在这里）：用 Durable `wrapSection("skills")` 包装 `pi.prompt` 的 skills 名录，把 `hidden` 里精确名称（大小写不敏感，不改 SKILL.md，`@` 提及仍可手工调用）的 skill 从系统提示词隐藏；配置 kind `vksir.skill.settings`（v3，只剩 `hidden` + `switchSkill`），Settings 面板列出会话工作位置发现的全部 skill，每个一个开关，支持搜索与排序（默认按启用/未启用/仅提及分组，另有名称与修改时间），支持 Override / `pi.json` `kinds["vksir.skill.settings"].value` / `lock` |
| [plugins/pi-cron](plugins/pi-cron) | `vksir.cron` | 会话级 cron 任务：服务器 store 持久化排期（跨重启），到点通过 `SessionControl.send` 以插件身份把 prompt 投给所属会话的 agent；agent 侧保持原扩展的单个 `cron` 工具（`action` 为 `create` / `list` / `delete` + `cron`/`prompt`/`recurring`/`id`，一个开关），会话区 `+` 菜单的 **任务** 侧栏标签（`SessionParts` side entry，同一面板也在会话 Settings 的 VK Cron 里）与 composer 下方的任务摘要芯片（显示数量/下次触发，点开列出任务并可跳侧栏）代替原 `/cron` 命令（Editor 增删、Viewer 只读；排期留空默认 15m，循环任务创建即执行第一轮）；会话忙碌时到点的循环任务记欠跑（`missed`），空闲后立即补投一次，手动 Stop 清欠跑 |
| [plugins/pi-notify](plugins/pi-notify) | `vksir.notify` | 任务完成桌面通知：页面在且浏览器通知权限已授予时，页面用 Web Notification 在浏览器所在机器（本机/远程/隧道均可）桌面右下角弹出，并持有 `vksir.notify.browser` 引用让服务器不重复弹；没有可用页面时，服务器进程监听 sessions 摘要（主对话从忙碌变为 `idle`/`failed` 且 `busy === 0` 且有新回答/失败；Stop 与仍在跑的会话不通知）并在 Pi 机器上弹原生通知（Windows PowerShell BurntToast `-Urgent` + 默认提示音，macOS `osascript`，Linux `notify-send`）；配置 kind `vksir.notify.settings` 的 `enabled` 开关控制 |
| [plugins/pi-title](plugins/pi-title) | `vksir.title` | 会话自动标题：会话 worker 跟随主会话第一条输入，用模型生成 2–6 词短标题，把**仍是内置首条消息原文名**（`nameFromFirstMessage`）的会话名换成它（人起的名字绝不覆盖；每会话一次，失败静默，不改 transcript、不进 token 统计）；模型调用直连 pi-ai（`SessionModels.definition` + `ModelProvider.authorize` + `ModelProviderCode`，不经 harness），配置的标题模型不可用时回落会话模型；配置 kind `vksir.title.settings`（seed 在 Pi，`enabled` 默认开、`model` 默认跟随会话模型），Settings 页开关 + `ModelPicker`（决定见 [ADR-0030](docs/adr/0030-pi-roam-session-title-via-llm.md)） |
| [plugins/pi-webui](plugins/pi-webui) | `vksir.webui` | Web UI 调整：位置页最近文件夹行右侧 `x` 按钮（移除项记入个人偏好 `vksir.webui.hidden-recent-folders`；用同 fingerprint 的只读镜像读取 `pi.sessions.recent-folders`）；开始页路径胶囊过长省略时悬停显示完整路径（原生 `title`，并同步到外层 `[data-coding-where]`）；左侧 Rail 按会话工作目录分组（一级为路径末段目录名 + Menu 图标 + 折叠与完整路径提示，二级缩进显示原会话，Global 与项目层级都生效；替换 `RailView` 与 Places 树，其余 Search/Pinned/Archive/things 保留）；每条会话行 ⋯ 左侧加归档按钮（与菜单归档同逻辑） |
| [plugins/pi-windows-fix](plugins/pi-windows-fix) | `vksir.windows-fix` | Windows 兼容修复（原 `pi-windows-fix` 的 Pi Roam 版）：会话 worker 在 Windows（`process.platform === "win32"`）上通过 `HarnessPlugins` 贡献一个常驻 extension，用 Durable `beforeTool` 钩子在调用执行前改写参数——路径工具（Pi Roam 内置的 `read`/`write`/`edit` 以及 `grep`/`find`/`ls`）的 `path` 里 `/tmp...` 改到系统临时目录（`os.tmpdir()`），`bash` 的 `command` 里 `>nul`（大小写不敏感、`>` 后可有空格）改成 `>/dev/null`；模型调用与 code mode 嵌套调用都生效，非 Windows 不贡献 extension；仅覆盖 worker 所在机器（This device），远程 Windows 机器因 `HookApi` 拿不到执行环境平台暂不生效；无独立配置，总开关用 Plugins 页/`pi.json` |

Pi Roam 插件环境（仅插件区用）：

```bash
npm install --ignore-scripts          # 仓库根一次安装：pi 扩展与插件（pi-roam 1.12、biome 等）共用根 node_modules
cd plugins/pi-token-stats && npm run check && npm test && npm run test:page
```

- 需要 Node ≥ 26.15.1（Pi Roam 1.12 的引擎要求；本机默认 Node 已为 26.15.1）。
- 各插件命令：`npm run format`（biome）、`npm run check`（tsc + biome + `pi-roam plugin check`）、`npm test`（纯函数 + kindServer + testServer/testHarness E2E）、`npm run test:page`（真实 server + Chromium 组件测试，`CHROMIUM_BIN` 可指定浏览器）。
- 依赖合并说明：根 `package.json` 的 devDependencies 同时装 pi 扩展与 Pi Roam 插件所需包；`overrides` 把 `@earendil-works/pi-schema`、`pi-telemetry` 统一到 1.12.0（避免 Chord 与 pi-roam 拿到两份 schema 实例），`pi-ai` 仍按 1.5.2（pi-coding-agent）与 1.12.0（pi-roam / pi-durable）各自嵌套。
- 插件安装到运行中的 Pi：安装 `plugins/` 这**一个目录**作为插件源（`pi__control__plugins__install({ source: "D:/Code/MyProject/pi-extensions/plugins" })`），它按 `chord.plugins` 加载列出的插件；改了共享 `prompt/` 或 `lib/` 也只需 Apply。

## 代码结构

`extensions/` 顶层每个 `.ts` 是一个独立扩展；跨扩展的公共实现放在 `extensions/lib/`。该目录没有 `index.ts` 与 `package.json`，pi 的扩展发现不会把它当扩展加载。

| 模块 | 职责 |
|------|------|
| `lib/herdr.ts` | 两代 herdr 环境探测、标签更名、新标签启动 |
| `lib/auto-name.ts` | 自动标签名：标题清洗与最多三次尝试的重试循环 |
| `lib/hc.ts` | herdr-core 的 JSON-RPC 客户端（命名管道、一行一条） |
| `lib/agent-protocol.ts` | agent 消息信封（XML 拼装/解析）与名称校验（纯函数） |
| `lib/tui/` | 全部 TUI 渲染：消息卡片、`agent_ops` / `progress` 工具行、`progress` 进展 widget、在跑任务清单 widget、`/progress` 卡片、`/agent list` 树卡片、`/bg` 任务卡片、备注行；规范见 `docs/tui.md` |
| `lib/activity.ts` | 进程级活动状态：来源经 `pi.events` 汇总，供 OSC、通知、标题与空闲销毁读取 |
| `lib/program-status.ts` | OSC 7501 输出适配器：活动状态期间把内核的 `done` / `idle` 压成 `working`，空闲后补写原状态 |
| `lib/cron/schedule.ts` | cron 表达式解析、下次触发、间隔换算（纯函数） |
| `lib/cron/presentation.ts` | 排期的人类可读化与触发 prompt 包装 |
