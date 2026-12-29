# group_ops 提示词文案审计微调

## 背景

对 `group_ops` 全量模型可见文案（工具声明、守则、成功返回、错误、群聊注入消息）逐条审核后，发现几处会误导模型或说错对象的措辞：

- `name` 字段句尾的 `Display only.` 看似同时修饰 `add` 的新成员名，实际成员名是 hc 终端名并受 `[a-z0-9._-]{1,32}` 约束；
- `members` 没写这些 agent 必须正在运行；
- `group_ops create` 无法分配群 id 时复用了 agent 的 `noId`，文案说 `agent id`；
- `add` 混用 `id` 与创建参数时的 `spawn options` 是内部术语；
- `invalid name` 的错误理由重复字段描述并带出 `herdr-core` 实现来源；
- `list` 单行不区分单复数；守则里的 `quiet notice` 不是已定义术语。

## 决策

- `name` 字段改为 `Group name for create (display only). ...`，`display only` 只修饰群名；
- `members` 字段补 `Each must be running.`；
- 守则 `the quiet notice` → `a notice`；
- `groupListRow` 按数量输出 `member/members` 与 `message/messages`；
- 新增 `errors.noGroupId`（`could not allocate an unused group id.`），`create` 使用它；agent 的 `errors.noId` 不动；
- `errors.spawnWithId` 改为直接列出冲突字段：`id cannot be combined with name, model, thinking, cwd, or destroy_time.`；
- `validateAgentName` 的理由改为 `use 1-32 chars of a-z, 0-9, '.', '_' or '-'.`（`agent` 与 `group_ops` 共用）；
- 空群首个 `add` 自动成为群主的兜底行为与 `groupAddedOwner` 返回文案保留不变。

## 被否决的选项

- 把 `groupAddedOwner` 一并删掉：要删必须先决定无群主群的管理信息、idle 通知与生命周期语义，本轮只做文案澄清。
- 改 `groupListRow` 的项目分隔结构：单复数已够，保持 `—` / `·` 表格样式不变。

## 后果

- 模型看到更明确的字段约束与错误对象；常驻字段说明 +23 字符、守则 -8 字符。
- 共用 `validateAgentName` 的 `agent` 错误理由同步变短。
- 单测断言同步更新。
