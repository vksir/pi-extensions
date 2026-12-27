> 显示名解耦部分（`name` 任意文本/中文）已被 [ADR-0026](0026-group-member-name-rule-and-message-source-tui.md) 取代。

# 群聊显示名、通知合卡与发送方优先的 TUI

## 背景

- `group_ops add` 的 `name` 之前直接当 hc 终端名用，模型自然起中文名（如 `老张`）时会被 `a-z0-9._-` 规则拒绝；
- 群主收到 `group_message`（未读成员消息）和 `group_notice`（idle）两张卡，信息割裂；`group_message` 头行显示 `← 群名`，看不出谁发的、谁 @ 了自己；
- 连续两次 `add` 时新成员的 `group_management` 拆成两张（默认 1500ms 合并窗口短于两次 add 的间隔）。

## 决策

- **显示名与 hc 终端名解耦**：`group_ops add` 的 `name` 是显示名（任意文本，可中文），hc 终端名自动派生：显示名本身是合法 hc 名且未占用就直接用，否则取 ASCII slug（1–32 位 `[a-z0-9._-]`），仍冲突或没有可用 ASCII（纯中文）就退回新 agent id；`resumeGroupMember` 同样以会话名作为显示名、派生终端名。群消息优先记录成员表里的显示名；`@name` 解析正则支持 Unicode 名称；TUI 名字缓存优先用群成员表里的显示名（不被终端名覆盖）。
- **群主 idle 通知并入 `group_message`**：`handleGroupNotice(kind="idle")` 只发一条 `GROUP_MESSAGE`，未读成员历史 + `<group_notice kind="idle">`（XML 内嵌在 `<group_messages>` 末尾）+ TUI 卡片末尾一条 dim 文案；`triggerTurn:true`、忙时 `followUp`。`group_notice` 卡片只保留 removed / disbanded。
- **TUI 以「谁发给谁」为主**：
  - `group_ops send` 把 mentions 包成一组 `[@a @b]` 放前面，群名用 `dim` 放在后面；
  - `group_message` 头行不再显示群名，改为发送方列表；有人 @ 自己时显示 `<sender> → @you`（`accent`），其余发送方列在后面；正文每条 `#seq 发送方 [· owner] → @目标`，目标是自己的用 `@you` 高亮；折叠只显示 name，展开附 id；
  - `group_notice` 头行去掉无意义的箭头。
- **管理信息合并窗口 1500ms → 5000ms**：两次 `group_ops add`（含拉起新成员）间隔常超过 1.5s；5s 窗口让同一建群波次的新成员变更合并成一张卡，被触发/收工/通知时仍立即 flush。

## 被否决的选项

- 继续在提示词里要求 ASCII name：模型仍会先用自然中文名；显示名与终端名本就该解耦。
- 保留两张卡、只在 TUI 里隐藏 group_notice：模型上下文仍有两份消息，渲染也无法可靠配对。
- 让 `group_ops add` 对中文名自动翻译拼音：引入词库/依赖且不可靠；ASCII slug 或 id 已够终端名使用。
- 继续用 1.5s 合并窗口：无法覆盖拉起新 agent 的耗时。

## 后果

- 需 `/reload` 或新会话加载新工具 schema 与提示词；旧会话里的群成员显示名保持原样。
- 纯中文显示名的成员在 hc 终端树里的终端名退化为 agent id；群聊 TUI/消息里仍显示中文名。
- `group_notice` 卡片只出现在被移出/群解散；idle 通知在 `group_message` 卡片末尾。
