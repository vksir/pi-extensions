# 群聊冷启动：建群者默认入群、直接启动群成员与显式 mentions

## 背景

ADR-0020 让建群者留在群外，并要求进群不触发轮次。真实场景里让一个 agent「建群，随便讨论点什么」时讨论无法发起：

- 建群者默认自己可以发言，但 `create` 后它不是成员，`agent_ops send` 发群直接报 `you are not a member of group`；
- 群消息只有被 `@` 才触发成员，而这条协议原先只在 `<group_messages>` 卡片的 `<note>` 里，成员第一次被 `@` 前看不到；group 发送结果也不说明触发了几个人；
- `agent` 启动必带初始 prompt 立刻跑一轮，再 `add` 入群会把管理信息以 steer 塞进中途；群主由第一个 `add` 的偶然顺序决定。

## 决策

- `group_ops create` 默认 `join:true`：建群者自动入群并成为群主。新增 `join`、`owner`、`members`（agent id 数组）：`join:false` 让建群者留在群外，`owner` 指定初始群主（必须是最终成员），`members` 在创建时原子加入运行中的 agent；未指定 owner 时第一个成员成为群主；校验失败不创建群。
- `agent` 新增 `group`、`role`：直接启动为群成员。带 `group` 时不允许 `prompt`，不发送初始 ask、不触发初始轮次；成员启动后处于 idle，父代理写入成员关系并广播管理信息，成员只在被群消息 mention 时开第一轮。无群主的群由该成员成为群主并在返回中明确提示。`group`/`role` 不能与 `resume` 同用，`role` 必须配 `group`。入群失败会回收刚启动的终端。
- 新增 `group_ops send`：参数 `group`、`message`、`mentions?: string[]`。`mentions` 是显式触发的成员 id 列表，校验必须为当前成员，自己忽略，重复去重；正文 `@id`/`@name` 解析继续保留并与显式 `mentions` 合并。群发送结果统一明确写出 `Triggered ...` 或 `Triggered none.`；`agent_ops send` 发群保留兼容。
- `<group_messages>` 的 `<note>` 指向 `group_ops send` 与 `mentions`。

## 被否决的选项

- 只让建群者自动入群：只能消除 `notMember`，首条消息没有 mention 仍不会触发任何人。
- 群消息无条件触发所有成员，或 `add` 时 `triggerTurn:true`：破坏「普通消息不唤醒任何人」「进群不触发轮次」的一致性。
- 首条消息自动触发 owner 的魔法规则：发送者就是 owner 时语义含糊，且强烈特例化。
- 只往提示词里加「必须 @ 才能触发」：依赖模型记住散文规则；改为结构化参数与真实触发结果。
- `add` 支持离线成员：本轮不采用；成员由 `agent { group }` 直接拉起或先 live 再加，保持 add 需要 live 终端。

## 后果

- 默认建群后建群者是群成员/群主；需要旧「空群、建群者群外」语义时显式传 `join:false`。
- `agent` 群成员启动不进入 ask/reply 台账；普通 `agent` 启动和 `resume` 仍要求 `prompt`。
- 群成员与建群者的生命周期绑定更紧：默认建群者作为群成员不参与空闲销毁，群主终止会删群。
- ADR-0020 中「建群不自动让建群者入群/当群主」「发群消息只用正文 @」「group note 用 agent_ops send」被本 ADR 取代，其余群文档、归档、生命周期设计继续有效。
