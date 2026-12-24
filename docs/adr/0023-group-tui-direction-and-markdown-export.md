# 群聊 TUI 可读性：工具行群名、消息方向与 /group 树卡片/Markdown 导出

## 背景

群聊进入真实使用后，TUI 与 `/group` 人工入口仍有以下问题：

- `group_ops send` 等工具调用行只显示群 id，不显示群名；`agent {group}` 启动行同样只有 id；
- `group_ops send` 成功后工具结果行继续输出 `Sent to group … Triggered …`，与调用行的 mentions/正文重复；
- `group_message` 每条消息原来以发送方开头、序号和 mentions 混在后缀，方向不直观，owner 身份没有标记；
- `/group` 无参数只打印用法，不默认列出群；`list/show/history` 仍是平铺文本，未复用 `/agent list` 的树卡片设计；
- `/group export` 输出纯文本 `.log`，消息头和正文堆在一起，不便于阅读与分享。

## 决策

- **工具调用行群名**：扩展维护 `knownGroupNames`（每次读取群文档缓存），`createGroupOpsRenderCall` / `createAgentLaunchRenderers` 用 `groupLabel(gid, name)` 同步解析成 `群名 (gid)`，未知时才只显示 gid。
- **group_ops 结果行**：新增 `groupOpsResultRenderer`。`action=send` 成功返回空 `Container`（调用行已展示群名、mentions、正文预览）；失败仍用 `error` 显示结果文本；其他动作结果行用 `muted`。
- **群消息方向与 owner**：`GroupChatDetails` 增加 `owner` 与 `members`（只给 TUI）；`group_message` 每条消息先显示 `#seq`，再显示 `发送方 (id) [· owner] → @目标 (id), …`（无 mention 显示 `(no mention)`），正文缩进 4 格；owner 徽标与箭头用 `accent`。`group_management` 的 `you`/成员行同步标 `· owner`。
- **`/group` 命令**：
  - 无参数默认等价 `/group list`；
  - `group-command` 渲染器升级为参考 `/agent list` 的分段卡片：`GroupCommandLine` 支持 `segments`（分段着色/加粗）与 `right`（右对齐状态）；Box 改为 `(1,1)`；
  - `list` 使用 `▌ 群名 · gid` 左列 + 右对齐 `owner … · N 人 · M 条消息`；`show` 用 `▌ owner` 与 `├─`/`└─` 成员树展示完整 role 与归档路径；`history` 每条消息 `#seq 发送方 [· owner] → @目标/无提及` + 缩进正文；
  - `export` 改为 Markdown（`.md`）：标题、元信息（群 id/owner/成员数/消息与归档数/导出时间/归档文件），每条消息 `### #seq · 发送方 [· owner] → @目标/无提及`、ISO 时间与 `>` 引用正文；`/group export` 自身输出文件路径、格式与范围卡片。

## 被否决的选项

- 继续在 `group_ops send` 结果行重复 mentions/触发列表：调用行已经展示群名、@目标与正文预览，重复信息占屏。
- 只在 `group_message` 头部显示 group 名、不标 owner/目标：无法区分每条消息方向与 owner 特殊身份。
- 继续用纯文本 `.log` 导出：缺少标题层级、owner/方向与引用块，Markdown 更便于人阅读和分享。
- 给 `/group` 增加额外 `list-all` 等命令：当前群数量少，保持 `list/show/history/export` 四个入口即可。

## 后果

- 群名缓存只服务 TUI，群名仍不进入模型可见文案；缓存未命中时工具行退化为 gid。
- `groupOpsResultRenderer` 隐藏 send 成功结果，但错误与其它动作结果仍需渲染；测试覆盖三种分支。
- `/group export` 文件扩展名由 `.log` 改为 `.md`，内容为 Markdown；测试与文档同步。
