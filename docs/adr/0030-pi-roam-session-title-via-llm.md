# Pi Roam 会话用短标题模型自动起名（vksir.title 插件）

Pi Roam 对 `nameFromFirstMessage` 新建的会话（coding app 的 Start、add sheet）由内置命名把首条消息原文截前 100 字符当会话名。长 prompt 会变成半句话，中文首条消息多半不成词，rail 里难扫读。决策：插件 `vksir.title`（`plugins/pi-title/`）在会话 worker 里观察主会话第一条输入，用模型生成 2–6 词短标题，替换**仍是内置原文名**的会话名；人起的名字绝不覆盖。

## 决策

- **只认内置原文名**：`nameFrom(said)` 与 Pi Roam `plugins/sessions/naming.ts` 同口径。发现首条输入时名字已是原文名（内置命名已落地或 worker 重启）→ 继续；名字仍是发现输入时的名字（stand-in）→ 最多等 10 秒让内置命名落地，落到原文名才继续，落到别的名字或超时 → 放弃且**不调模型**（显式起名的会话不花这次调用）；其他名字 → 放弃。之后模型调用期间（最多 3 次，退避 0/1/3 秒）每次前与拿到标题后都重查名字，不再是原文名就丢弃。
- **触发是主对话的第一次请求，不轮询**：常驻 extension 的 `GenerationTask` `beforeRequest` 钩子（主对话的请求上；子对话的请求在 settings 已知后忽略）第一次被调时 resolve 一个 promise，带上 `api.models`；此时首条输入已提交、run 已开始，翻一页 Durable entries 取第一条输入。只打开无 run 的旧会话等到下次发消息。（最初版是每 200ms 轮询 entries，已去掉。）
- **不碰 `standIn`**：`standIn` 不对外暴露，所以不抢在内置命名前面改名，只在内置命名之后用「名字等于原文名」识别自动名。改名用 worker 自己会话 Workspace 的 `rename` tick（会话自己的 agent 本来就有 Rename），不走 server。
- **老会话回填**：名字仍是首条消息原文的旧会话，在它下一次有 run（发消息等，`beforeRequest` 钩子被调）时补起一次名；名字已是标题或人名的不会。成功一次后名字不再等于原文名，继续对话不重复调用。
- **默认开启**：`vksir.title.settings.enabled` 默认 `true`（装了就是要它生效，设置里可关）；关闭时 worker 在做任何等待前就返回，不调模型。
- **标题用会话自己的模型，请求走 harness 的 `Models`**：本插件通过 `HarnessPlugins` 贡献一个常驻 extension，在 `GenerationTask` 的 `beforeRequest` 钩子里拿到 `api.models`，用 `models.getModel(provider, model)` + `models.completeSimple` 发一次独立请求（不放进任何对话的 transcript、不写 Durable）。这样 providers 插件的 `held-provider` 在 dispatch 时用模型定义的 revision 完成绑定鉴权，与 agent 自己的请求同一路径，所有 provider（登录的、models.json 的、compatible endpoint）都工作。请求 `maxTokens: 1024`、`cacheRetention: "none"`、不传推理选项（provider 包装把缺省档 clamp 到 `off`），并带一个 uuidv7 的 `sessionId`（pi-ai 据此给 OpenCode 系网关加 `x-opencode-session` 头，缺了会被网关 400 `MissingSessionID`）；在飞时计入 `WorkerBusy`；失败静默。
- **不做单独的标题模型设置**：harness 的 `Models` 只为会话在用的模型（`SessionSettings` 里的选择）拉取定义；对绑定的模型提供者，`ModelProvider.authorize` 要求模型定义的 revision，而第三个插件没有公开 API 拿到一个未在用模型的 revision（`SessionModels.definition` 只给不带 revision 的普通定义，`WorkerDefinitions` 是 providers 插件的私有契约）。要么绕过鉴权直连 pi-ai（对 models.json / compatible provider 会在 authorize 处被拒），要么就只能用会话模型。v1 选会话模型（用户明确要求「默认开启就生效」），以后 providers 插件若公开未在用模型的定义 revision，再加便宜标题模型设置。
- **标题格式**：提示词在 `plugins/prompt/pi-title.ts`（英文，只给孩子模型）；输出按 `{"title": …}` 解析，解析失败按纯文本；清洗后按显示宽度硬截 **32 列**（中文 16 字 / 英文 32 字符，rail 一行的宽度），尽量在空白/标点处断开。发给模型的首条消息折叠空白后截 2000 字符。
- **失败静默**：拿不到 `Models`、模型不在集合、provider 拒绝、网络/模型错误、空输出、改名写入失败都不重试到别的路径、不弹提示、不写日志；会话保留内置原文名。重试只在同一触发内 3 次。
- **代价**：这次调用不经 Durable 的请求生命周期，不进 `pi-token-stats` 的 SQLite，只花 provider 的 token。

## 被否决的选项

- **在 server 端做**：server 拿不到 Durable 里的第一条输入（worker 的 store），读 entries 也不如 worker 内直接；改名也要绕 server 的 Workspace 引用。
- **直接调 `ModelProvider.authorize({ model })` + pi-ai 发请求**（第一版做法）：`ModelProvider.authorize` 对 providers 插件自己的 kind（内置与 compatible，即 models.json 的 provider 属于后者）要求 `model` 与模型定义的 `revision` 一起传，只给 `model` 会被 `invalid` 拒绝，两个都不给在 provider 有配置时被 `needs-model` 拒绝；`revision` 只在 providers 私有契约 `WorkerDefinitions` 里。faux/radius 这类普通 kind 能过，但用户最常见的 models.json / compatible provider 静默失败。故改为 harness 的 `Models`。
- **抢在内置命名之前改 stand-in 名**：`standIn` 不公开；抢跑会和内置命名竞态，还得复刻它的检查。等内置命名落地再比较原文名更稳。
- **用 `OwnAgent.name` 改名**：那是 sessions 插件的私有对象（`own.ts`），不是插件 API；它也只在内置命名那一次生效。用自己的 `rename` tick 写在语义上就是普通更名。
- **只给新会话命名（不回填老会话）**：要区分「新建」与「已有首条输入的 resume」得额外持久化状态；统一按「名字仍是原文名」处理更简单。
- **经 harness 发一次消息让模型起名**：会进 transcript / token 统计，污染对话。
- **设置里加 `pi.json` 的 `policy.value` / `lock`**：v1 不做文件配置，设置只在 app 里改。

## 后果

- 依赖 `nameFrom` 与 Pi Roam 内置命名逐字一致：升级改了规则时只是不再匹配（安全退化：不覆盖任何名字），升级时复核 `plugins/sessions/naming.ts`。
- 人把会话名手动改成首条消息原文时会被当成自动名再命名一次（概率极低）。
- 依赖 `HookApi.models` 与 `Models.getModel/completeSimple` 的公开契约；升级时若这些形状变化，编译或运行会暴露（运行失败静默退回内置原文名）。
- 因为要等 `beforeRequest` 给出 `Models`：一个新会话必然有第一条消息的 run，所以正常新建会话立即生效；只是打开而无 run 的旧会话不会立即回填，等它下一次 run。
- 标题用会话模型的一枪小请求：如果会话模型是推理模型，也不带 reasoning（`off`），只花普通输出 token。
