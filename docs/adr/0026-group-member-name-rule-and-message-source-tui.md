# 群成员名沿用 agent 规则与群消息来源标识

> 正文轨道 `  │` 的缩进已由 [ADR-0028](0028-group-tui-quote-rail-management-card-and-mention-guideline.md) 改为顶格 `│`。

## 背景

- 让 `group_ops add` 的 `name` 支持任意中文显示名后，群聊里的名字与 hc 终端 / herdr tab 显示名对不上；用户要求成员名保持与 `agent` 相同的命名规则。
- `group_message` 合并 idle 通知后，头行看不出这次卡片是被 @ 还是被全员停止触发；`#2` 序号不够醒目；多条消息之间没有空行；idle notice 行没有与序号区分。

## 决策

- **成员名唯一**：`group_ops add` 的 `name` 与 `agent` 工具同名同规则（`1-32` 位 `[a-z0-9._-]`、活终端间唯一），直接作为 hc 终端名、会话名、env `PI_AGENT_NAME` 与群成员显示名；非法返回 `invalid name`，重名由 hc 返回 name_taken。`resumeGroupMember`、`@name` 解析与 TUI 名字缓存都回到同一套 ASCII 规则；撤销 ADR-0025 的显示名/终端名解耦。
- **来源标识**：`GroupChatDetails` 增加 `source: "mention" | "stopped"`；`group_message` 头行在标签后显示来源（accent）：`group_message  stopped · 2 new` / `group_message  mention  alice → @you · 1 new`。头行只突出谁 @ 了自己；普通发送方在每条消息的 `#seq 发送方 → 目标` 行里看。
- **消息区排版（引用栏式）**：`#seq` 顶格加粗（accent）；消息正文每行带 `  │` 轨道（正文内空行保留为 `  │`），两条消息之间用真正的空行分隔，避免多行/空行/代码块内容混淆边界；idle notice 以 `#!` 顶格加粗合并在末尾且折叠时始终可见（不算消息序号）；只有 stopped 通知时只渲染头行 + `#!` 行，不打印原始 XML。
- 提示词中 `group_ops.name` 的描述同步回命名约束（按 `docs/prompt-review.md` 先出对比表审核再改）。

## 被否决的选项

- 显示名与终端名分开：TUI 名字与 tab 名对不上，用户无法对应谁是谁。
- 用拼音/翻译生成 ASCII 终端名：引入依赖且不可靠；直接沿用 agent 命名规则最简单一致。
- 只把来源写在正文：头行是扫读入口，来源必须在头行可见。

## 后果

- 包含非 ASCII 字符的成员名会报错，需改成 `lao-zhang` 这类合法名字。
- 旧群文档里的中文成员名仍保留显示，但新建/重命名受严格规则约束。
