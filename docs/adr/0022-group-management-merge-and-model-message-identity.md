# 群管理信息合并、模型文案去名称与群主静默通知补历史

## 背景

实际使用暴露出几个群聊问题：

- 全员停止后发给群主的 `kind="idle"` 通知会触发群主一轮，但群主没有收到产生该通知的未读群历史，无法回应成员发言；
- 群管理信息按每次成员/role/owner 变更逐条注入，每条都重复完整成员表，没有动作说明；连续操作时卡片很多且看不出改了什么；
- 群消息/管理信息/工具返回里带 agent 名称与群名；默认根标题（如 `π - workspace`）对模型没有意义，成员只需 id；TUI 反而应该显示可读名称与群名；
- TUI 的群消息卡片只写 `group_message ← gid` 后贴原始 XML，分不清每条消息来自谁；管理/通知卡片同样直接展示 XML。

## 决策

- **群主静默通知补历史**：处理 `idle` 群通知时，先按群主 `seenSeq` 构建未读增量（含管理信息补发），用 `triggerTurn:false` 静默注入群消息卡片，再用 `triggerTurn:true` 注入群通知触发一轮；保证模型上下文中顺序是「历史 → 通知 → 回复」。历史仍只含他人消息（过滤自己）。
- **管理变更日志**：群文档新增 `changes[]`（`version=rosterVersion`、action、by/id/name/role/owner、at，最多保留 100 条）；create/add/remove/leave/role/owner 都写入相应 action。`buildGroupManagement(group, selfId, sinceVersion)` 只取 `version > sinceVersion` 的变更，放在 `<changes>` 中并保持最新完整成员表。
- **管理信息合并**：
  - 群同步只安排一次待刷新（`groupManagementPending` + 1500ms debounce）；定时器内的多次 sync 合成一张卡片；
  - 本地 agent 正在跑一轮（`!ctx.isIdle()`）时推迟到 `agent_settled` 一次性 flush；
  - 群触发、静默通知、收工、重连核对时立即 flush，保证首次使用前管理信息就位；
  - 重复 sync 且 `gp.rosterVersion` 已不落后时不再重复发送管理卡片。
- **模型文案只用身份**：
  - `<group_message>`、`<you>`、`<member>`、`<change>` 不再带 `name` 属性（仅 `id`/`seq`/`from`/`action`/`by`/`owner`/role 原文）；群工具返回（`Added id...`、`Started agent id in group...`、`group_ops show` 成员行）不再包含名称或群名；群名仍只出现在人工 `/group`、导出文件与 TUI。
  - 群文档/TUI details 仍保留名称，TUI 使用 `agentLabel`/`groupLabel` 显示非默认名称与群名；默认名称（等于 id、空、`π - ...`、`(root)`）不显示。
- **TUI 卡片结构化**：
  - `group-message` 逐条列出 `← 发送方 (id) · #seq · @mentions` 与缩进正文，头行显示 `群名 (gid) · N new`，截断提示可读；
  - `group-management` 显示 `owner`、合并后的变更动作（`+ member added` / `- member removed` / `- member left` / `~ role set` / `~ role cleared` / `★ owner set` / `+ group created`）、`you` 与完整成员表；
  - `group-notice` 显示群名与可读说明句，不直接渲染模型 XML。

## 被否决的选项

- 只在 XML 里加动作标签但每条仍重复发送：连续操作仍刷屏，无法合并变更。
- 管理信息定时器无限推迟：首次群触发前必须补齐管理信息，所以触发/通知/收工时强制 flush。
- 把 agent 名称继续塞进模型上下文：默认根标题等噪音对模型无意义，身份只需 id；TUI 自行用 details 展示名称。
- 把群名从 TUI 去掉：群名只服务人，人工界面仍应显示；模型可见文案继续隔离。

## 后果

- 现有群文档没有 `changes` 时按空数组兼容；下一次变更只包含新增变更。
- 新人 `gp.rosterVersion` 初始化为其加入前一个版本，首次管理信息只列与其相关的合并变更。
- 通知与历史的注入顺序固定为历史卡片在前；两者都在触发模型回复前进入上下文。
