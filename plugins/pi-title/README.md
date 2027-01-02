# VK Title

用大模型给 Pi Roam 会话自动起名：coding app 的 Start、add sheet 里以 `nameFromFirstMessage` 新建的会话，原本由 Pi Roam 内置命名把**首条消息原文**（截前 100 字符）当会话名；本插件在会话的 worker 里观察主会话的第一条输入，用模型把它概括成一句短标题，写回**会话名**（Workspace 的 name，rail / 列表 / 标题栏都跟着变）。

只替换**仍是内置首条消息原文**的会话名：人起的名字（`/name` 改名、agent 显式起名、setup 改名）绝不覆盖。每个会话一次；失败静默，不改 transcript、不进 token 统计、不加 agent 工具、不加命令。

## 什么时候命名

- **触发**：常驻 extension 的 `GenerationTask` `beforeRequest` 钩子第一次在主对话的请求上被调时（首条输入启动的第一次 run），由钩子拿到 harness 的 `Models`；随后读一次主对话 Durable entries 里的第一条输入（`inputAuthor` 非空的 entry，取 `saidParts` 的 said 文本，与内置命名同源；任何作者都算）。不轮询：只打开不发消息（没有 run）的会话不触发，下次发消息时补上。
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

用**会话自己的模型**（`SessionSettings.model`）；没有可用模型时放弃。请求走 harness 的 `Models`（本插件通过 `HarnessPlugins` 贡献一个常驻 extension，用 `GenerationTask` 的 `beforeRequest` 钩子拿到 `api.models`），因此在飞请求和 agent 自己的请求走同一套 providers 鉴权：绑定认识的 provider（内置登录、models.json 条目、compatible endpoint）在 dispatch 时用模型定义 revision 取当次 auth，普通 kind（faux 等）走 `authorize({})`。不改 transcript、不动 Durable、不改任何会话设置。

- 请求 `maxTokens: 1024`、`cacheRetention: "none"`，不传推理选项（held provider 把缺省档 clamp 到 `off`，不花 thinking token）；每次请求带一个新的 `sessionId`（uuidv7，pi-ai 据此给 OpenCode 系网关加 `x-opencode-session` 头；不带会被网关以 `MissingSessionID` 400 拒绝）。
- 请求在飞时向 `WorkerBusy` 计数 +1，避免 worker 中途 idle 停掉。
- 任何失败（拿不到 `Models`、模型不在集合里、provider 拒绝、网络/模型错误、空输出）都静默返回 `undefined`，会话保留内置原文名。
- 没有「单独的标题模型」设置：harness 的 `Models` 只为会话在用的模型（`SessionSettings` 里的选择）拉取定义，模型提供者（`ModelProvider.authorize` 对绑定 kind 要求模型定义的 revision）也不对外暴露一个未在用模型的定义 revision；指定另一个模型需要绕过这两层，暂不做。
- 这次调用不经 Durable 的请求生命周期，不进 `pi-token-stats` 的 SQLite，只花 provider 的 token。

## 设置：插件自己的 Settings 页

设置是插件自己的配置 kind `vksir.title.settings`（`configuration: true`、`override: true`），在 Pi 里 seed 一个名为 **VK Title** 的 thing，在其 Settings 页（Global 的 Settings，或任意位置的 Override here）里改：

- `enabled`（bool，默认 `true`）—— 开关 **Automatic session titles**：新会话发出第一条消息后用模型起标题。关掉后 worker 连模型都不调用（在任何等待之前返回）。
- 权限：读 `read`（Viewer 及以上），改 `edit`（Editor 及以上）；`set({ enabled? })`；字段是 per-thing 的 `thingValue`（空值 `true`）。
- 整机开关是 Pi Roam 自己的插件开关；在某处 Hide 掉配置 kind 后配置面板隐藏（`hiddenLine` 写明）。

## 取舍

- 依赖 `nameFrom` 与 Pi Roam 内置命名规则逐字一致（`plugins/sessions/naming.ts`）：升级改了规则时只是不再匹配（安全退化：不覆盖任何名字），升级时应复核。
- 人把会话名手动改成首条消息原文时会被当成自动名再命名一次（与终端扩展对 tab 的取舍同类，概率极低）。
- 通过 harness 的 `Models` 发请求：只在会话至少有一次模型请求（`beforeRequest` 钩子首次被调）后才有 `Models`；因此无运行的旧会话（打开后不对话）不会立即回填，要等到下一次有 run 时，或在 worker 早就退出后由下次启动的新 worker 在第一次 run 时补上。
- 老会话回填：名字仍是首条消息原文的旧会话，在下一次 run（打开后发消息等）时花一次小模型调用。
- 标题只能用会话自己的模型：见「模型调用」一节；若以后 providers 插件对外给出未在用模型的定义 revision，可再加单独的便宜标题模型设置。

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
- `test/worker.test.ts` 用 `testServer`（链接插件文件夹；Windows 未开开发者模式或非管理员时 `fs.symlink` 会 EPERM，用例自动跳过）。它建一个 `nameFromFirstMessage: true` 的会话、用 `SessionControl.send` 发首条消息，断言会话名从首条消息原文变成假模型给的标题；覆盖人名不覆盖、设置关闭不调用。
- 纯函数（`test/naming.test.ts`）：`nameFrom` / `truncateInput` / `sanitizeTitle` / `fitTitle` / `settleRawName` / `runAutoTitle` 的重试与抢名规则。
