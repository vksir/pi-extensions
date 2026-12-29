# TUI 展示的落位规范

## 管什么

模型看不见、只出现在终端界面上的东西：消息卡片、工具调用行、entry 渲染器、自定义 `Component`、主题色与宽度处理。模型可见的文案不在这里，见 `extensions/prompt/README.md`。

## 放哪里

统一放 `extensions/lib/tui/`，**一个界面位置一个文件**：

| 文件 | 展示位置 |
|---|---|
| `lib/tui/agent-message.ts` | transcript 里的自定义消息卡片（`pi.sendMessage` + `registerMessageRenderer`） |
| `lib/tui/reply-reminder.ts` | 收工前催回信的提醒卡片（`agent_before_settle` 的 `custom_message` + `registerMessageRenderer`）；头行标签与 `agent_message` 卡片同字同色 |
| `lib/tui/bg-message.ts` | pi-bg 的完成消息卡片（`pi.sendMessage` + `registerMessageRenderer`） |
| `lib/tui/bg-tools.ts` | `bash_bg` / `codemode_bg` / `bg_ops` 的调用行与结果行（`renderCall` / `renderResult`） |
| `lib/tui/visual-tail.ts` | 尾部预览组件：与内置 bash 工具结果同款的折叠（最后 5 个视觉行 + 展开提示） |
| `lib/tui/click-expand.ts` | 可折叠的消息 / entry 卡片共用的左键展开包装（`MouseRegion` + 逐张状态） |
| `lib/tui/agent-ops.ts` | `agent_ops` 的工具调用行（`renderCall`） |
| `lib/tui/progress.ts` | `progress` 的工具行：调用行与结果行（`renderCall` / `renderResult`） |
| `lib/tui/progress-widget.ts` | `progress` 的进展行（`ctx.ui.setWidget`，编辑器上方） |
| `lib/tui/bg-widget.ts` | pi-bg 的在跑任务清单（`ctx.ui.setWidget`，编辑器下方；服务只用 `◆` 标记，耗时列对齐，5 分钟内每秒 / 5–60 分钟每 15 秒 / 1 小时以上每 1 分钟刷新） |
| `lib/tui/progress-history.ts` | `/progress` 的结果卡片（`pi.appendEntry` + `registerEntryRenderer`） |
| `lib/tui/agent-tree.ts` | `/agent list` 的树卡片（`pi.appendEntry` + `registerEntryRenderer`） |
| `lib/tui/bg-info.ts` | `/bg` 与 `/bg show` 的后台任务卡片（`pi.appendEntry` + `registerEntryRenderer`） |
| `lib/tui/extension-setting.ts` | `/extension-setting` 的设置面板（编辑器位置的 dialog，仿内置 `/settings`；`ctx.ui.custom`） |
| `lib/tui/note.ts` | transcript 里的单行备注（entry 渲染器） |
| `lib/tui/group-message.ts` | 群聊未读消息卡片（头行标 `mention`/`stopped` 来源，有人 @ 自己时显示 `sender → @you`；正文引用栏式：`#seq` 与正文 `│` 轨道均顶格，`#seq` 加粗、每条消息正文每行带 `│`、正文空行保留为 `│`、消息之间真空白；idle 通知 `#!` 顶格合并在末尾且始终可见；折叠只显示 name，展开附 id） |
| `lib/tui/group-management.ts` | 群管理信息卡片（头行标群名 / owner / 变更数；变更动作按 `+` / `-` / `~` / `★` 着色，成员表 owner 优先、`★` 标 owner、`· you` 标自己；无箭头，折叠只显示 name，展开附 id） |
| `lib/tui/group-notice.ts` | 群通知卡片（被移除 / 群解散；idle 已合并进 `group-message`） |
| `lib/tui/group-ops.ts` | `group_ops` 工具调用行与结果行（send 先列 mentions 目标、群名作 `dim` 次级信息；折叠只显示 name，展开附 id；send 成功结果隐藏） |
| `lib/tui/group-command.ts` | `/group [list]` / `show` / `history` / `export` 树卡片输出（分段着色 + 右侧对齐） |

扩展文件（`extensions/pi-*.ts`）只做三件事：**注册渲染器、收集数据、把数据交给 tui 模块**。扩展文件里不应该出现 `new Box(`、`new Text(`、`truncateToWidth(`、`visibleWidth(`；出现了就说明该搬进 `lib/tui/`。

## 颜色

- 只用主题 token：`theme.fg("muted", …)`、`theme.bg("customMessageBg", …)`。可用的 token 见 pi 的 `THEME_TOKENS`（`accent` / `success` / `warning` / `error` / `muted` / `dim` / `toolTitle` / `customMessageLabel` / `customMessageBg` …）。
- 不写死 ANSI、RGB 或 256 色；换主题要能跟着变。
- 统一配色（全仓库一致）：

| 类别 | token | 默认深色主题 |
|---|---|---|
| 出站：工具调用头行的**工具名**（`agent` / `agent_ops` / `cron` / `bash_bg` / `codemode_bg` / `bg_ops`） | `toolTitle` + 加粗 | 默认前景色（白） |
| 回传：消息卡片的类型标签（`agent_message` / `bg_job` / `cron`，紫底 `customMessageBg`） | `toolTitle` + 加粗 | 白 |
| 名字、id、参数、正文、卡片头行的方向/状态短语（`← 名字 (id)`、`↻ still owes a reply`） | `muted` | 灰 |
| 次级信息（类型、时间、折叠提示） | `dim` | 淡灰 |
| 失败、异常 | `error` | 红 |

- 加粗文本一律用白（`toolTitle`），紫底（`customMessageBg`）与绿底（`toolSuccessBg`）都一样。
- 工具行里只有工具名加粗（白色）；子动作（`send` / `stop` / `resume` / `list` / `create` …）、名字、id、参数一律灰色（`muted`）、不加粗。
- 卡片正文按行染 `muted`：pi 每行结束会重置样式，多行字符串要逐行包色。

## 折叠与展开

- 用 pi 给的开关，不要自己造：消息/entry 用 `options.expanded`，工具行用 `context.expanded`。
- 展开提示用 `keyHint("app.tools.expand", "to expand")`（工具行在 `context` 上，消息/entry 在 `options` 上），跟随用户的键位设置，不写死 `ctrl+o` 文案。
- 折叠行数、单行字符数写在模块常量里（如 `COLLAPSED_LINES = 4`、`ARG_PREVIEW_CHARS = 100`），渲染函数只读常量。
- 群聊 TUI 的代理/群标签统一走 `lib/tui/names.ts`：默认折叠只显示 name（没有 name 显示 id），展开（`context.expanded` / `options.expanded`）显示 `name (id)`。

## 鼠标点击展开

pi 只给**工具块**包点击处理（`tool-execution.js` 的 `createResultRegion()` → `MouseRegion`），
自定义消息卡片（`custom-message.js` 的 `CustomMessageComponent`）与 entry 卡片
（`custom-entry.js` 的 `CustomEntryComponent`）都没有 —— 所以 `agent_ops send` 能点开，
`agent_message`、`bg_job` 完成消息、`/bg show` 默认点不开。所有带折叠的自定义卡片统一走
`lib/tui/click-expand.ts` 的 `clickableCard()` 补一层 `MouseRegion`：

- 点击只翻**本张**卡片；ctrl+o 走全局 `toolOutputExpanded`、覆盖所有卡片 —— 和工具块同一套语义。
- 状态按消息 / entry 对象存在模块内的 `WeakMap`：`CustomMessageComponent.rebuild()` /
  `CustomEntryComponent.rebuild()` 在 ctrl+o / 主题切换 / `outputPad` 变化时都会重新调用渲染器、
  重建组件，状态放组件字段里会丢。
- 卡片按状态自己重建内部组件：点击只换来一帧 render，`MessageRenderOptions` 没有 `invalidate` 钩子，
  内容必须在点击回调里就换好。
- 只在全屏（alt-screen）模式有鼠标事件；主屏模式 pi 根本没有鼠标分发。
- 不折叠的卡片（`/agent list` 树卡片、`/progress`、`/cron` 提示、`reply_reminder`、cron 触发消息等）
  不需要包。

### pi 上游补上之后怎么删

`CustomMessageComponent.rebuild()` 或 `CustomEntryComponent.rebuild()` 里如果出现
`new MouseRegion(component, …)`（与 `tool-execution.js` 的写法相同），说明 pi 已经自己接管点击：

```bash
rg -n "new MouseRegion" \
  node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-message.js \
  node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js
```

有输出就按下面收尾：

1. 删掉 `lib/tui/click-expand.ts`，`agent-message.ts` / `bg-message.ts` / `bg-info.ts` 改为直接返回构建
   结果、读 `options.expanded`；
2. 渲染器回到只读 `options.expanded` 的纯函数，点击交给 pi（它的 `setExpanded()` 会重新调用渲染器）；
3. 如果上游连逐条展开状态（`messageId` / entry id）一起补了，本节整段删掉；
4. 删掉 `tests/pi-herdr-agent.test.ts` 里 "agent message card expands on left click" 与
   `tests/pi-bg.test.ts` 里对应的点击测试，再跑这两个测试文件。

## 宽度

- 只认显示宽度：`visibleWidth()` / `truncateToWidth()`，不要用 `String.length`。
- 每行必须 ≤ 传入的 `width`；窄终端（40 列）下不允许溢出。

## 注释要求

每个 tui 文件的**文件头注释**必须写清三件事：

1. **展示位置**：哪个界面位置（transcript 消息卡片 / tool call 行 / entry 卡片 / overlay …），由哪个 API 挂上去。
2. **效果示例**：ASCII 草图，至少给折叠态；有展开态或窄终端行为就补一句。
3. **颜色与交互**：用了哪些 token、怎么展开、有没有截断。

示例：

```ts
/**
 * agent 消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和工具结果同级；不是用户输入行。
 * 效果（折叠）：
 *
 *   agent_message  ← reviewer (a7k2) · reply
 *   line01
 *   line02
 *   line03
 *   line04
 *   … 6 more lines · ctrl+o
 *
 * 展开（ctrl+o）后显示全文；头行加粗、customMessageLabel 紫色，整块铺 customMessageBg。
 */
```

## 检查清单

- 扩展文件里是否还有 `new Box(` / `new Text(` / `truncateToWidth(`？有就搬进 `lib/tui/`。
- 文件头有没有「展示位置 + 效果示例」？
- 颜色是否全部来自主题 token？
- 折叠/展开是否走 pi 的 `expanded`？
- 带点击展开的卡片是否同时照顾了「点击只翻自己、ctrl+o 覆盖全部」（见「鼠标点击展开」）？
- 渲染器里有没有 `await`、I/O 或状态突变？（`render()` 必须同步、无副作用）
- 40 列终端下会不会溢出？

## 不在这个范围

- 模型可见文案（系统提示词、工具描述、工具返回、消息正文）：`extensions/prompt/`。
- 数据整形（把终端列表拼成树行、把 agent 行拼成表格文本）：留在扩展里，`lib/tui/` 只接已拼好的数据。
