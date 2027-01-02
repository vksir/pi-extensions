# VK Skill

pi agent 的 `pi-skill-visibility` 在 Pi Roam 里的继任者，也是一组 skill 能力的插件：**列出会话工作位置能发现的所有 skill，每个 skill 一个开关**——开着表示模型能在系统提示词的 skills 名录里看到它，关掉则从名录里隐藏（效果等同 `SKILL.md` 的 `disable-model-invocation: true`，不用改 skill 文件）。被隐藏的 skill 仍可通过 `@` 提及或直接读它的 `SKILL.md` 显式使用。没有 glob / 正则匹配：只按 skill 的精确名称（大小写不敏感）隐藏。

## 设置面板（Settings → VK Skill）

- 顶部一句说明，下面按位置列出发现的 skill：每一行是 **名称**、**来源**（用户 / 项目）、**状态**（模型可见 / 已隐藏 / 仅提及）、**描述** 和 **路径**（过长时中间截断，悬停看完整路径），右侧一个开关。
- **搜索与排序**（列表上方）：
  - 搜索框按 skill 的 **名称、描述、来源、路径** 过滤（不区分大小写、忽略重音符号，查询里的每个词都要命中某个词的开头），不匹配时显示“没有匹配的技能。”；清空即恢复。
  - 三档排序：**默认**（启用的排前面，未启用的排中间，只能禁用的“仅提及”排最后；同组内保持发现顺序）、**名称**（A–Z，忽略大小写与重音）、**时间**（SKILL.md 文件修改时间，最新在前）。字母序与时间序不再按状态分组，只在选中该排序时生效。
  - 开关 ON（模型可见）：模型提示词的 skills 名录里有它；OFF（已隐藏）：名录里没有它。切换立即保存（`switchSkill`，在服务端同一事务里改 `hidden`），保存失败在行内显示错误。
  - 文件 frontmatter 写了 `disable-model-invocation: true` 的 skill 标注“仅提及”，开关显示为关且禁用（它由自己的文件决定不进名录）。
  - 没有可编辑权限（如只读的 Viewer）时开关禁用，只显示状态。
- **Refresh** 按钮重新发现一次（新加/删掉的 skill 会更新）；打开设置时自动发现一次。
- 状态行：读取中、读取失败、无权查看、会话没有工作机器、此处有更近的 Pi Skill 设置生效、此处未生效、没有发现技能、有 N 个缺少 description 的 `SKILL.md` 未列出。
- 界面文案有英文与简体中文（`zh-Hans`）两套。

## 发现规则与位置

发现逻辑与内置 `pi.prompt` 相同（本插件自包含实现，代码取自/对齐 `plugins/prompt/skills-found.ts`）：

- **位置**：在会话工作区打开设置时，用该会话主对话当前的工作位置（machine + folder）；在项目或 Global 打开时，用“新会话在此处开始的位置”（最近的 Session defaults 的位置，否则 This device 的 home）。`ThingPart` 判断当前生效的是否就是正在看的这个 settings thing，否则显示“有更近的设置生效”或“未生效”。
- **skills 目录**：项目 skills = 工作目录的 `.pi/skills`，以及工作目录向上到 git root（无 `.git` 则到 `/`）各层目录的 `.agents/skills`；用户 skills = 机器 home 的 `.config/pi/skills` 与 `.agents/skills`。项目在前、用户在后；同名 skill 只留先发现的那个（项目的）。
- **目录内规则**：含 `SKILL.md` 的目录就是一个 skill（不再向下看）；否则进入子目录（跳过 `.` 开头与 `node_modules`，跟随符号链接，指回自身或上级的链接不跟随）；`.pi/skills` 顶层与 `.agents/skills` 顶层以下的松散 `.md` 文件也算 skill。
- **frontmatter**：`name`（缺省用目录名）、`description`（必填，缺省的 `SKILL.md` 列入“未列出”）、`disable-model-invocation`；另读取文件修改时间（`modified`，整数毫秒，符号链接取目标文件）供时间排序。
- **机器与权限**：通过 `@earendil-works/pi-roam/v1/server/environments` 的 `MachineConnections`（`keep.reach(machine, kind, ctx)` 拿 `MachineHost`，用其 `env`/`home` 读文件）访问会话所在的机器，所以远程机器同样支持（发现逻辑只用 `ExecutionEnv`，不限于本机）。准入按机器的 machine rule（`placeAccess`）：人员有 Use、会话 agent 有 Work 时按整机查看；人员只有 Read 时只允许看该地点文件夹（`PlaceFoldersOf`）内、且路径本身不是链接的已放置目录，并且只列出落在这些文件夹内的 skill，不会越权看到文件夹外或 home 里的内容；完全无权时面板显示无权状态。机器不可达/读失败显示读取失败。

## 配置

配置是一个 Pi Roam 配置类 kind `vksir.skill.settings`（title "VK Skill"），Pi（Global）预置一个；位置可用 Override here 覆盖、Disable here 关掉。

- **设置面板**：如上，Settings → VK Skill。
- **`pi.json`**（可选）：`kinds["vksir.skill.settings"].value` 可写 `{ "hidden": ["herdr", "code-review"] }`；配合 `lock` 可由管理员锁定（锁定后 Edit 被收回，写入被拒）。
- 权限：Viewer 读 `hidden`，Edit（人员在 Editor 及以上、agent 在 Admin）可用 `set`（整体替换 `hidden`）与 `switchSkill`（按名字开关一个 skill）。

字段（`contract.ts` 的 `SkillSettingsKind`，当前 version 3）：

| 字段 | 类型 | 默认 | 含义 |
| --- | --- | --- | --- |
| `hidden` | string[] | `[]` | 不出现在模型 skills 名录里的 skill 名称（精确名称、大小写不敏感；每条不限长度，整体最多 1000 条） |

数据版本（`docs/data.md`）：kind `vksir.skill.settings`、settings 文档（`store.ts` 的 `SettingsDoc`）与本地 store `vksir.skill.settings-store` 当前都是 **version 3**。

- v1：`{ enabled, hidden }`，`hidden` 可含 glob 模式，每条最多 500 字符、数组无上限。
- v2：`{ enabled, hidden }`，每条不限长度、数组最多 1000 条。
- v3：去掉 `enabled`，只剩 `hidden`（按精确名称隐藏），新增 `switchSkill` 方法。文档 `migrate` 把 v1/v2 迁到 v3：`enabled: false` 时 `hidden` 清空（当时隐藏是关的），否则只保留不含 glob 字符（`* ? [ {`）的普通名称（glob 条目是模式，已无意义，丢弃）；v1 里 ≤500 字符的普通名称原样保留。kind 用 `evolve` 保留 v1/v2 合约，`server.ts` 的 `accepts` 服务旧 holder（旧 `enabled` 读作 true，旧 `set` 保留它给的 `hidden`）。

后续加 skill 能力时：在 `state`/`input` 加字段并升 `version` 写 `migrate`，在 `worker.ts` 增加/扩展 wrap 或 part，在 `settings-form.tsx` 加对应行。

## 隐藏怎么生效

Pi Roam 的 `pi.prompt` 插件把 skill 名录渲染成提示词里 key 为 `skills` 的 section（pi 的 `formatSkillsForPrompt` 文本：`<available_skills>` 里每个 `<skill>` 带 `name`、`description`、`location`）。本插件在 session worker 里用 Durable 的 `wrapSection("skills", ...)`（通过 `HarnessPlugins` 安装为每个会话都有的常驻 extension）包装这个 section：在每个请求渲染时读取当前生效的 settings（会话 agent 持有的最近一个 `vksir.skill.settings`，通过 `HeldThings` 实时读其 `read` tick），把 `hidden` 里名字命中的 `<skill>` 块去掉；全部被隐藏时返回 `undefined`（section 整个省略）；没有持有 settings、`hidden` 为空、渲染文本不是 skills 名录形状（如未来格式变化）、或过滤出错时原样透传，不报错不误删。改配置后下一次请求生效。

只改模型看到的名录：`@` 提及（`pi.prompt.skill`）与直接读 `SKILL.md` 不受影响；`@` 列表与 Settings 里仍会显示被隐藏的 skill。

## 与原 pi agent 扩展（pi-skill-visibility）的差异

- **交互**：原扩展手写 `settings.json` 里的精确名称 / glob 模式；现在直接列出发现到的 skill 并给每个一个开关，不再支持 glob / 路径模式匹配，只按精确名称（大小写不敏感）。
- **配置载体**：原扩展读 `settings.json` 的 `extensionSetting.pi-skill-visibility`（格式不对静默忽略）；本插件是配置类 kind `vksir.skill.settings`（Settings 面板 + `pi.json` 值/锁定，schema 校验）。`enabled` 总开关已去掉（每个 skill 自己的开关取代了它；v1/v2 的 `enabled: false` 迁移时清空 `hidden`）。
- **生效机制**：原扩展在 `before_agent_start` 把命中 skill 的 `disableModelInvocation` 原地置 true；本插件用 `wrapSection("skills", ...)` 过滤 `pi.prompt` 渲染的文本。对模型与显式调用效果相同；依赖 `pi.prompt` 的 `skills` 段存在且形状不变（否则退化为不隐藏）。
- **skill 列表来源**：原扩展只作用于 pi 已加载的 skill；本插件按 Pi Roam 的发现规则在会话所在机器的工作目录 / home 实时发现（远程机器同样支持），位置取“会话主对话当前位置”或“新会话起始位置”。
- **没有新增 agent 工具、命令或页面应用**；新增的只有平台标准的配置 kind、Settings 面板、Make 表单与 `pi.json` 值/锁定。

## 副作用与限制

- 依赖 `pi.prompt` 的 `skills` section：`pi.prompt` 被关闭时没有该 section，本插件无效果也不报错。
- 过滤基于渲染后的文本形状；形状变化时文本原样透传（不会误删）。
- 同名 skill 只列先发现的一个（项目优先），与 `pi.prompt` 的提供规则一致；另一个同名文件仍在磁盘上但不在列表里。
- 只有 Read 权限的人只看到地点文件夹内的 skill；没有地点文件夹（如普通地点的 home）时面板显示读取失败/无权状态。
- 保存的 `hidden` 里可以残留当前位置没发现的名称（例如在别处隐藏过的 skill），它们对其他位置的同名 skill 依然生效；开关只增删当前 skill 的名字。

## Develop

```sh
# 在仓库根安装依赖（plugins/ 不单独装 node_modules）
(cd ../.. && npm install --ignore-scripts)
npm run format
npm run check
npm test
npm run test:page
```

- 需要 Node ≥ 26.15.1 与 `CHROMIUM_BIN`（页面测试用的 Chrome/Chromium）。
- 本插件没有运行时依赖；开发依赖由仓库根的 `node_modules` 提供（与 pi 扩展共用根安装）。
- `test/settings-form.node.ts`（组件测试的 node 侧设置）让页面测试的 server 不带 `ssh` 内置插件：插件的自测在 Windows 上不搭 pi-env daemon，`pi.ssh.access` 会激活失败（ERNDL-1059），而 `componentPage` 对 server 错误一律判用例失败。
- `testServer` / `testHarness`、`test:page` 与 `pi-roam plugin check` 会建目录 symlink：Windows 非管理员且未开开发者模式时 symlink 被拒，可用一个把 `fs.symlink` 的 `dir` 改为 junction 的 `NODE_OPTIONS` 预加载 shim（本地使用，不提交）；本机当前环境已可直接跑通。
