# VK Windows Fix

把 pi agent 的 [`pi-windows-fix`](../../extensions/pi-windows-fix.ts) 扩展移植到 Pi Roam：在 Windows 上，agent 的编码工具真正执行前改写两类 Windows 不兼容写法。

- **路径工具里的 `/tmp...`** → 系统临时目录（`os.tmpdir()`）：`read` / `write` / `edit`（以及 `extensions/pi-windows-fix.ts` 里同列的 `grep` / `find` / `ls`，Pi Roam 内置编码工具只有前三个）的 `path` 参数。
- **`bash` 命令里的 `>nul`** → `>/dev/null`（大小写不敏感，`>` 后可有可无一个空格）。

## 为什么需要

Windows 上 Pi Roam 的编码工具分两套路径规则：文件工具在 Node 里解析路径（`/tmp/x` 落到当前盘的 `\tmp\x`），而 `bash` 在 pi-env 守护进程里走 Git Bash，`/tmp` 是用户的临时目录（`TEMP`，即 `os.tmpdir()`），并且 Git Bash 没有 `nul` 设备（`>nul` 会创建名为 `nul` 的文件）。模型按 POSIX 习惯写的这两类写法于是会在「bash 写、read 读」之间错位，或留下无用的 `nul` 文件。

## 怎么生效

- `worker.ts` 是会话 worker 的 facet：在 Windows（`process.platform === "win32"`）上通过 `HarnessPlugins` 贡献一个常驻 extension，里面的 Durable `beforeTool` 钩子（`hook(ToolTask, { beforeTool })`）在调用执行前返回改写后的 `arguments`；非 Windows 平台不贡献任何 extension，与原扩展「非 Windows 不注册 handler」一致。
- 钩子对模型直接发起的调用和 code mode 里的嵌套调用（`tools.read(...)`、`tools.bash(...)`）都生效；不改变无命中的调用（返回 `undefined`），也不修改其他参数。
- 只处理 `fix.ts` 里列出的工具名：`grep` / `find` / `ls` 在 Pi Roam 内置编码工具里不存在，留着是为了与其他插件或 MCP 提供的同名工具兼容，与 pi agent 扩展的工具集合保持一致。
- 生效范围是 **worker 所在机器**：Pi 跑在 Windows 上（This device）时生效。Pi 跑在别的系统、会话连到远程 Windows 机器时不会生效——`beforeTool` 的 `HookApi` 拿不到执行环境（只有 `ToolExecutionApi` 有 `env`，且没有平台信息），worker 读不到远端机器的平台。

## 与原 pi agent 扩展的差异

- **总开关**：原来读 `settings.json` 的 `extensionSetting.pi-windows-fix.enabled`；Pi Roam 里用 Plugins 页（或 `pi.json` 的 `plugins.off`）开关整个插件，没有单独的配置 kind。
- **钩子位置**：原来注册 pi 的 `tool_call` 事件；现在用 Durable `beforeTool`，覆盖模型调用与 code mode 嵌套调用。
- **路径列表**：保持原扩展的 6 个工具名；Pi Roam 内置编码工具实际只有 `read` / `write` / `edit` / `bash`。
- **平台判定**：同原扩展，只看 `process.platform === "win32"`（见上面的生效范围）。
