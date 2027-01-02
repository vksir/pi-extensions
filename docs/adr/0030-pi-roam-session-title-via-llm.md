# Pi Roam 会话用短标题模型自动起名（vksir.title 插件）

Pi Roam 对 `nameFromFirstMessage` 新建的会话（coding app 的 Start、add sheet）由内置命名把首条消息原文截前 100 字符当会话名。长 prompt 会变成半句话，中文首条消息多半不成词，rail 里难扫读。决策：插件 `vksir.title`（`plugins/pi-title/`）在会话 worker 里观察主会话第一条输入，用模型生成 2–6 词短标题，替换**仍是内置原文名**的会话名；人起的名字绝不覆盖。

## 决策

- **只认内置原文名**：`nameFrom(said)` 与 Pi Roam `plugins/sessions/naming.ts` 同口径。发现首条输入时名字已是原文名（内置命名已落地或 worker 重启）→ 继续；名字仍是发现输入时的名字（stand-in）→ 最多等 10 秒让内置命名落地，落到原文名才继续，落到别的名字或超时 → 放弃且**不调模型**（显式起名的会话不花这次调用）；其他名字 → 放弃。之后模型调用期间（最多 3 次，退避 0/1/3 秒）每次前与拿到标题后都重查名字，不再是原文名就丢弃。
- **不碰 `standIn`**：`standIn` 不对外暴露，所以不抢在内置命名前面改名，只在内置命名之后用「名字等于原文名」识别自动名。改名用 worker 自己会话 Workspace 的 `rename` tick（会话自己的 agent 本来就有 Rename），不走 server。
- **老会话回填**：名字仍是首条消息原文的旧会话，在 worker 下次起来（打开/恢复）时补起一次名；名字已是标题或人名的不会。成功一次后名字不再等于原文名，resume 不重复调用。
- **默认开启**：`vksir.title.settings.enabled` 默认 `true`（装了就是要它生效，设置里可关）；关闭时 worker 在做任何等待前就返回，不调模型。
- **标题模型**：设置 `model`（`ModelChoice | null`）优先，经 `SessionModels.definition` 试取，取不到就回落会话模型（`SessionSettings.model`）；都没有可用模型则放弃。配置模型的 thinking 级别 clamp 后传给请求；跟随会话模型时不带推理选项（省 token/延迟）。
- **worker 内直连 pi-ai，不经 harness**：不往 transcript 塞消息、不动 Durable。请求代码用 `ModelProviderCode`（按 provider 的 kind 取 pi-ai `Provider`）；模型 `api` 不在该 kind 的 API 里时回落 `/v1/worker` 暴露的 5 个 lazy API，仍然不行就放弃（普通 kind 如 faux 直接用自己的请求代码）。鉴权用本插件注册的 `ModelProvider` 接口 part 拿到会话持有的提供者引用，`authorize({ model })`（Use）取当次 `apiKey` / `headers` / `baseUrl` / `env`，照 providers 的 `held-provider` 合进请求。请求 `maxTokens: 1024`、`cacheRetention: "none"`；在飞时计入 `WorkerBusy` 防 worker 中途 idle 停掉。
- **标题格式**：提示词在 `plugins/prompt/pi-title.ts`（英文，只给孩子模型）；输出按 `{"title": …}` 解析，解析失败按纯文本；清洗后按显示宽度硬截 **32 列**（中文 16 字 / 英文 32 字符，rail 一行的宽度），尽量在空白/标点处断开。发给模型的首条消息折叠空白后截 2000 字符。
- **失败静默**：无 Use、authorize 拒绝、不支持的 API、网络/模型错误、空输出、改名写入失败都不重试到别的路径、不弹提示、不写日志；会话保留内置原文名。重试只在同一触发内 3 次。
- **代价**：这次调用不经 harness，不进 `pi-token-stats` 的 SQLite，只花 provider 的 token。

## 被否决的选项

- **在 server 端做**：server 拿不到 Durable 里的第一条输入（worker 的 store），读 entries 也不如 worker 内直接；改名也要绕 server 的 Workspace 引用。
- **抢在内置命名之前改 stand-in 名**：`standIn` 不公开；抢跑会和内置命名竞态，还得复刻它的检查。等内置命名落地再比较原文名更稳。
- **用 `OwnAgent.name` 改名**：那是 sessions 插件的私有对象（`own.ts`），不是插件 API；它也只在内置命名那一次生效。用自己的 `rename` tick 写在语义上就是普通更名。
- **只给新会话命名（不回填老会话）**：要区分「新建」与「已有首条输入的 resume」得额外持久化状态；统一按「名字仍是原文名」处理更简单，打开旧会话多一次小模型调用可接受。
- **经 harness 发一次消息让模型起名**：会进 transcript / token 统计，污染对话。
- **设置里加 `pi.json` 的 `policy.value` / `lock`**：v1 不做文件配置，设置只在 app 里改。

## 后果

- 依赖 `nameFrom` 与 Pi Roam 内置命名逐字一致：升级改了规则时只是不再匹配（安全退化：不覆盖任何名字），升级时复核 `plugins/sessions/naming.ts`。
- 人把会话名手动改成首条消息原文时会被当成自动名再命名一次（概率极低）。
- 直连 pi-ai 复刻了 providers 的鉴权注入；Pi Roam 升级 providers 内部协议时可能失效，失效时静默退回内置原文名。
- 跟随会话模型时同一 faux/真实 provider 会同时收到 agent 的请求与标题请求（各带自己的上下文），互不影响。
