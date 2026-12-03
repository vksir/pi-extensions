## 规范

### 项目规范

- 模型可见文案（如系统提示词、工具描述、工具返回等）一律集中放在 `extensions/prompt/`，按扩展区分文件，必须用英文。
- 扩展配置统一放在 settings.json 的 `extensionSetting.<扩展名>.<键>` 下（如 `extensionSetting.pi-bg.hud`），所有扩展都必须支持 `enabled` 总开关。只从 `extensionSetting` 读取，不兼容旧的顶层键。新增或修改配置项时，同步更新 `extensions/lib/extension-settings.ts` 的清单，供 `/extension-setting` 展示与修改。
- `/extension-setting` 的 UI 文案一律英文，外观对齐内置 `/settings`；必须用 `ctx.ui.custom` 自建组件，不用 `ctx.ui.select` / `input` / `editor`（这些会向终端上报 OSC 7501 blocked）。
- 载体选择、文案规范与检查清单见 `extensions/prompt/README.md`。
- 改动提示词时，动手前必须按 `docs/prompt-review.md` 的格式出一版前后对比表，审过再改。
- TUI 展示（消息卡片、工具调用行、entry 渲染器、自定义组件）一律放进 `extensions/lib/tui/`，一个界面位置一个文件；扩展文件只做注册与数据拼装，不出现 `Box` / `Text` / 宽度计算。
- tui 文件头必须写清展示位置与 ASCII 效果示例；颜色只用主题 token，折叠/展开走 pi 的 `expanded`。规范与检查清单见 `docs/tui.md`。
- 文档只记录决策、取舍、非显然的约束与操作知识；能从代码、类型、测试直接推断的内容不写成文档，E2E 不记录逐次实测日志（可复用的 hc/API 坑除外）。

### 测试规范

- 开发完成后，必须利用 herdr-app + hc 对扩展进行充分 E2E 验证，所有功能都必须验证。
- `/` 命令只能通过 hc API 发送；起终端、发消息、发命令、读屏、收尾的写法见 `docs/e2e/hc-api.md`。

### 提交规范

- 测试完成后，必须检查代码不包含敏感信息、个性化信息，然后再提交并推送。

## Agent skills

### Issue tracker

issue、spec 与 triage 状态以 markdown 文件存放在 `.scratch/<feature>/` 下。详见 `docs/agents/issue-tracker.md`。

### Triage labels

沿用默认的五个角色标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文：仓库根的 `GLOSSARY.md` + `docs/adr/`。详见 `docs/agents/domain.md`。
