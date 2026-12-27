# 群聊标准流程、TUI 标签与群历史注入时机

## 背景

真实群聊会话暴露了四类问题：

- 提示词没有说明建群的标准流程，模型先用 `agent` 起普通子代理再逐个 `add`，还在 `ask/reply` 上多绕了一圈；
- `group_ops send` 的 TUI 把群名放在最前面，而群通常只有一个，真正需要一眼看到的是发给谁；
- `group_management` 头行的 `←` 箭头没有方向含义；卡片折叠时带着 `name (id)` 噪音；
- 全员停止的 idle 通知会把未读群历史顺带注入群主，但之后发现如果去掉这段历史，群主看不到不带 mention 的成员回复，无法收尾；真正的问题是成员在轮次中收到群消息时用 `steer` 直接打断当前轮。

## 决策

- **`agent` 去掉群相关参数**：删除 `group` / `role` 字段、校验分支与对应返回/错误；群成员只能通过 `group_ops add` 进入群。
- **`group_ops add` 支持创建成员**：传 `id` 添加运行中的已有 agent；不传 `id` 时在加群的同时拉起一个新成员，支持 `name` / `model` / `thinking` / `cwd` / `destroy_time`。新成员不发送初始 prompt、不触发初始轮次，启动后 idle 并先收到完整管理信息，等被 mention 才开第一轮。`id` 与创建参数不能同时出现。
- **建群流程写进 `promptGuidelines`**：`group_ops` 挂一条常驻守则，说明「先 `create`、再逐个 `add`（有 id 加已有 agent，无 id 起闲置新成员）、成员保持 idle 直到被 mention、用 `group_ops send` 的 `mentions` 触发并投递未读群历史、群主收到 idle 通知时也会补齐未读成员消息」。参数描述只留字段语义，去掉与守则重叠的触发说明；`<group_messages>` 的 `<note>` 只保留回复格式。
- **TUI 标签规则**：代理和群都遵循「折叠只显示 name（无 name 显示 id），展开显示 `name (id)`」；`names.ts` 的两个 helper 增加 `showId` 参数并统一用于群聊工具行与卡片。`group_ops send` 把 mentions 目标放前面，群名作为 `dim` 次级信息放在后面；`group_management` 头行去掉箭头。`/group` 人工输出无折叠，继续显示 `name (id)`。
- **群历史注入时机**：群主收到 `kind="idle"` 通知时，先把群主游标之后的未读成员消息（过滤自己）以 `triggerTurn:false` 注入，再以 `triggerTurn:true` 注入通知，保证历史 → 通知 → 回复；`group_trigger`（被 @）按游标注入未读增量（含未触发的普通群消息）；普通群消息与管理信息同步不单独注入群历史。
- **群聊卡片不打断轮次**：群消息、管理信息、群通知的 `sendMessage` 统一 `deliverAs: "followUp"`：目标空闲时照常起轮/落盘，忙时排到当前轮结束后而不是 `steer` 插进当前轮。

## 被否决的选项

- 保留 `agent { group, role }` 再做提示词引导：两条建群路径会造成“先起代理再加群”的绕路，且 `agent` 常驻参数多两个字段。
- 让 `group_ops add` 只加已有 agent，另加 `group_ops spawn`：多一个动作与说明，标准流程更难记；`add` 按 `id` 有无区分两条路径更直接。
- 折叠也显示 `name (id)`：TUI 噪音大；展开/点击后再看 id 足够定位。
- idle 通知不带群历史：群主会看不到群员不带 mention 的回复，只能靠读会话文件等旁路；群主是特殊收尾角色，保留补历史。
- 群消息继续 `steer`：会在成员正在执行工具/生成时把一大段群历史插进当前轮，上下文交错。
- 只靠 `mentions` 让群员回信：模型经常只回复群、不记得 @ 群主；群主 idle 通知必须能补齐未读成员消息。

## 后果

- 旧会话里依赖 `agent { group, role }` 的调用会得到未知参数错误；`group_ops add` 需要 `id` 或创建参数（两者互斥）。
- 未被 @ 的普通成员看不到群消息，包括群里别人给自己的回复；要让人看到需在 `mentions` 或正文 `@` 中点名。群主例外：全员停止的 idle 通知会补未读成员历史。
- 群管理信息/群消息的 `options` 由 `{ deliverAs: "steer", … }` 改为 `{ deliverAs: "followUp", … }`；单测断言同步。
- 群聊 TUI 折叠态不再含 id，展开态（ctrl+o / 点击卡片）恢复 `name (id)`。

## 被取代的部分

- [ADR-0021](0021-group-cold-start-and-explicit-mentions.md) 中 `agent { group, role }` 直接启动群成员的决策被本 ADR 取代；`create` 的 `join` / `owner` / `members` 与 `group_ops send mentions` 继续有效。
- [ADR-0023](0023-group-tui-direction-and-markdown-export.md) 中工具行显示 `群名 (gid)`、折叠卡片显示 `name (id)` 的展示细节被本 ADR 的标签/主次规则取代；`/group` 树卡片与 Markdown 导出继续有效。
- ADR-0022 中 idle 通知前补群历史的决策继续有效（并改用 `followUp`）；其管理信息合并与模型文案只用 id 的决策不变。
