# 群列表按当前身份收窄，/group 增加 list-all

## 背景

`group_ops list` 已按 `createdBy` / `owner` / 成员过滤；用户侧 `/group list` 仍直接遍历 `gr.index` 显示全部群，与 `/agent list` / `/agent list-all` 的默认收窄机制不一致，容易看到别的会话/别的树的群。

## 决策

- `group_ops list` 保持只看自己创建过或加入过的群（`createdBy === myId`、`owner === myId` 或成员表包含 `myId`）；`show` 仍要求可见。
- `/group` 默认（`/group`、`/group list`）与 `group_ops list` 同口径，只列当前身份可见的群；`/group list-all` 跨会话列 `gr.index` 全部群，机制与 `/agent list` / `/agent list-all` 一致。`list-all` 输出标题为「全部群聊 · N 个」，默认仍是「群列表 · N 个」。

## 被否决的选项

- `/group` 默认继续列全部群：用户无法分辨哪些群是自己当前会话参与的，且与 `/agent` 的默认行为不一致。
- 给 `group_ops` 加 `list-all` 动作：群工具只服务模型任务，模型只需要知道自己能参与的群；跨树查看留给人工命令。

## 后果

- `/group show/history/export` 仍按 gid 直接操作（不额外要求可见），与 `list-all` 跨群查看配套。
