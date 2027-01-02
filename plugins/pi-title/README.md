# VK Title

用大模型给 Pi Roam 会话自动起名：coding app 的 Start、add sheet 里以 `nameFromFirstMessage` 新建的会话，原本由 Pi Roam 内置命名把**首条消息原文**（截前 100 字符）当会话名；本插件在会话的 worker 里观察主会话的第一条输入，用模型把它概括成一句短标题，写回**会话名**（Workspace 的 name，rail / 列表 / 标题栏都跟着变）。

只替换**仍是内置首条消息原文**的会话名：人起的名字（`/name` 改名、agent 显式起名、setup 改名）绝不覆盖。每个会话一次；失败静默，不改 transcript、不进 token 统计、不加 agent 工具、不加命令。

## 什么时候命名

- 会话的 worker 跟随主会话（`SessionSettings.main`）的 Durable entries，找到第一条输入（`inputAuthor` 非空的 entry，取 `saidParts` 的 said 文本，与内置命名同源；任何作者都算）。
- `said` 为空，或内置原文名 `nameFrom(said)` 为空 → 放弃。
- **只认内置原文名**：
  - 发现首条输入时名字已经等于 `nameFrom(said)`（内置命名已落地，或插件/worker 重启后仍是原文名）→ 继续。
  - 名字仍是发现首条输入时的名字（stand-in，内置命名还没落地）→ 最多等 10 秒让内置命名落地；变成 `nameFrom(said)` 才继续，变成别的名字（人抢先改名）或超时（原本就是显式起名的会话）→ 放弃，且不调用模型。
  - 其他名字 → 放弃。
- 模型调用期间（最多 3 次尝试，退避 0 / 1s / 3s）每次前、拿到标题后都重查名字；只要名字不再是 `nameFrom(said)` 就丢弃结果，避免覆盖人中途改的名。
- 标题写入用 worker 自己会话 Workspace 的 `rename` tick（`setName`）；写入失败不重试。成功后名字不再是原文名，再次 resume 不会重复调用。
- 老会话（名字仍是首条消息原文的）在 worker 下次起来（打开 / 恢复会话）时会被补起一次名；名字已是标题或人名的不会。

## 标题格式

- 模型输出的 `{"title": "…"}`（解析失败按纯文本），清洗后按显示宽度硬截到 **32 列**（CJK / 全角算 2 列：中文 16 字 / 英文 32 字符），尽量在空白与标点处断开。
- 提示词在 `plugins/prompt/pi-title.ts`（英文，只发给标题模型，不进主 agent 上下文）：2–6 词、sentence case、跟随消息语言。
- 发给模型的用户消息：首条输入的 said 文本，折叠空白后截到 2000 字符加 `…`。

## 模型调用

worker 内直连 pi-ai，不经 harness（不往 transcript 塞消息、不动 Durable）：

1. **模型选择**：设置里的 `model`（`ModelChoice`）优先；用 `SessionModels.definition` 试取，取不到（模型/provider 不再提供）就回落会话自己的模型（`SessionSettings.model`）；都没有可用模型 → 放弃。配置模型的 thinking 级别按模型档位 clamp 后传给请求；跟随会话模型时不带推理选项。
2. **鉴权**：拿到会话 agent 持有的 `ModelProvider`（本插件注册 `ModelProvider` 接口 part，holding 给自己一个 slot）；`authorize({ model })`（Use）取当次请求的 `apiKey` / `headers` / `baseUrl` / `env`。
3. **发送**：`ModelProviderCode` 按 provider 的 kind 取 pi-ai `Provider`；模型 `api` 不在该 kind 支持的 API 里时回落 `/v1/worker` 暴露的 5 个 lazy API（`anthropic-messages` / `openai-completions` / `openai-responses` / `google-generative-ai` / `mistral-conversations`），其余放弃。请求 `maxTokens: 1024`、`cacheRetention: "none"`。
4. **保活**：请求在飞时向 `WorkerBusy` 计数 +1，避免 worker 中途 idle 停掉。
5. 任何失败（无 Use、authorize 拒绝、不支持的 API、网络/模型错误、空输出）都静默返回 `undefined`，会话保留内置原文名。

这次调用不经 harness，不进 `pi-token-stats` 的 SQLite，只花 provider 的 token。

## 设置：插件自己的 Settings 页

设置是插件自己的配置 kind `vksir.title.settings`（`configuration: true`、`override: true`），在 Pi 里 seed 一个名为 **VK Title** 的 thing，在其 Settings 页（Global 的 Settings，或任意位置的 Override here）里改：

- `enabled`（bool，默认 `true`）—— 开关 **Automatic session titles**：新会话发出第一条消息后用模型起标题。关掉后 worker 连模型都不调用（在任何等待之前返回）。
- `model`（`ModelChoice | null`，默认 `null`）—— **Model**（`ModelPicker`，`variant="rows"`）：标题模型；选 **No model** 表示跟随会话自己的模型。行下方的说明写明这一点。
- 权限：读 `read`（Viewer 及以上），改 `edit`（Editor 及以上）；`set({ enabled?, model? })` 只改给出的字段，其余不变；两个字段各是 per-thing 的 `thingValue`（空值分别是 `true`、`null`）。
- 整机开关是 Pi Roam 自己的插件开关；在某处 Hide 掉配置 kind 后配置面板隐藏（`hiddenLine` 写明）。

## 取舍

- 依赖 `nameFrom` 与 Pi Roam 内置命名规则逐字一致（`plugins/sessions/naming.ts`）：升级改了规则时只是不再匹配（安全退化：不覆盖任何名字），升级时应复核。
- 人把会话名手动改成首条消息原文时会被当成自动名再命名一次（与终端扩展对 tab 的取舍同类，概率极低）。
- 直连 pi-ai 而非经 harness：不污染 transcript，但要自己复刻 providers 的鉴权注入；Pi Roam 升级 providers 内部协议时可能失效（失效时静默退回内置原文名）。
- 老会话回填：打开一个名字仍是首条消息原文的旧会话会花一次小模型调用。

## Develop

```sh
# 在仓库根安装依赖（plugins/ 不单独装 node_modules）
(cd ../.. && npm install --ignore-scripts)
npm run format
npm run check      # tsc + biome + pi-roam plugin check
npm test           # 纯函数、设置 kind、真实 server + forked worker 的端到端（假模型 provider）
npm run test:page  # 设置页组件测试（Chromium，需要 CHROMIUM_BIN 或 PATH 里的 Chrome/Chromium）
```

- 测试与 CLI 需要 Node ≥ 26.15.1。
- `test/worker.test.ts` 用 `testServer`（链接插件文件夹；Windows 未开开发者模式或非管理员时 `fs.symlink` 会 EPERM，用例自动跳过）。它建一个 `nameFromFirstMessage: true` 的会话、用 `SessionControl.send` 发首条消息，断言会话名从首条消息原文变成假模型给的标题；覆盖人名不覆盖、设置关闭不调用、指定标题模型优先、指定模型不可用时回落会话模型。
- 纯函数（`test/naming.test.ts`）：`nameFrom` / `truncateInput` / `sanitizeTitle` / `fitTitle` / `settleRawName` / `runAutoTitle` 的重试与抢名规则。
