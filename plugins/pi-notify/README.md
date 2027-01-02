# VK Notify

把 pi 编码助手的「任务完成后通知」带到 Pi Roam：会话的 agent 干完活、整个会话真正空闲下来时，在打开着 Pi 页面的浏览器所在机器上弹一条系统通知（标题 `π - <会话名>`，正文 `Task Completed`）。

只有页面通道，没有服务器兜底：必须有一个打开着的 Pi 页面且浏览器已授予通知权限才会弹；页面没开或权限未授予/被拒时就不弹。

## 什么时候通知

沿用 pi-notify 的触发语义，数据来自 sessions 插件发布的 `SessionSummary`（`run` / `busy` / `answeredAt`）：

| 情形 | 通知 |
| --- | --- |
| 主对话从忙碌变成 `idle`，`busy === 0`（会话内没有别的对话还在干活），且 `answeredAt` 有新回答 | **Task Completed** |
| 主对话从忙碌变成 `failed`，`busy === 0`（出错结束但没有被中止——对应 pi 的 `agent_settled` 非 `aborted`，原扩展同样通知） | **Task Completed** |
| 主对话仍在跑（`run === "busy"`），或还有别的对话在干活（`busy > 0`，如子代理） | 不通知，等真正空闲 |
| `stopped`（被 Stop 中止，对应原扩展的 `aborted`） | 不通知 |
| `idle` 但没有新回答（`answeredAt` 没变） | 不通知 |
| 页面首次观察到会话（刚加载、会话刚进列表） | 只做基线，不通知；之后的变化才通知 |

正文统一是原扩展的 `Task Completed`，不为失败另造文案。

## 怎么弹出

全部在页面侧完成（`notifier.tsx`）：

1. 每个页面都挂载 `Notifier`（`pageHold`，不分本机/远程/隧道），用 `useSelection(Sessions)` 持有服务器提供的会话列表（`selection.ts`）：正在工作的会话，以及最近 7 天有变化的会话，按 `busy` 降序、`touchedAt` 降序；第一页最多 50 条。
2. 每次列表变化：`snapshot()` 把行里的 `summary` 读成 `{ run, busy, answeredAt }`，`settleEvents(上一次, 这一次)` 算出刚完成的会话（纯函数，见 `watcher.ts`）。
3. 检查 Pi 上生效的 `vksir.notify.settings` 的 `enabled`（默认 `true`），为 `false` 时不弹。
4. 通过 `navigator.locks`（`vksir.notify`，`leader.ts`）保证同一 origin 多个标签页只有一个标签页发通知；每个标签页各自维护自己的基线。
5. 浏览器权限为 `granted` 时，用 `new Notification(title, { body, tag })` 在浏览器所在机器的桌面右下角弹出（`tag` 为 `vksir.notify:<会话 id>`，同会话替换旧通知）；权限通过窗口 focus、`visibilitychange` 与设置页授权后的 `PERMISSION_EVENT` 重新读取。
6. 默认不管页面是否前台（正在看、最小化、别的标签页）都会弹（`notifyWhenFocused` 默认开）。关掉 `notifyWhenFocused` 后，只要有任一 Pi 页面处于焦点（每个有焦点的页面持有 origin 级 Web Lock `vksir.notify.focus`，按此判断，覆盖多标签页），就不弹；只在 Pi 处于后台时弹。通知点击目前不做任何动作。

## 设置：插件自己的 Settings 页

设置是插件自己的一个配置 kind `vksir.notify.settings`（`configuration: true`，`override: true`），**不往内置的偏好设置（Preferences）里加任何东西**。它在 Pi 里 seed 一个名为 **VK Notify** 的 thing，在它的 Settings 页（Global 的 Settings，或任意位置的 Override here）里改：

- `enabled`（bool，默认 `true`）—— 一行开关 **Task notifications**：会话的 agent 完成任务时弹浏览器通知。关掉后页面不再弹通知；插件本身仍在跑，页面仍持有会话列表只是不发。原扩展的 `enabled` 的对应物。
- `notifyWhenFocused`（bool，默认 `true`）—— 一行开关 **Notify while Pi is focused**：Pi 页面在前台（有焦点）时也弹通知。关掉后只在 Pi 处于后台时弹。
- **浏览器通知权限（每个页面都显示）**：一行 `Browser notifications`：
  - 未询问（`default`）：**Enable browser notifications** 按钮，按下才调 `Notification.requestPermission()`，授权成功后广播 `PERMISSION_EVENT` 让 notifier 立即重读权限；
  - 已允许（`granted`）：显示 `Allowed`；
  - 已拒绝（`denied`）：显示被浏览器站点设置拦住，并提示去站点设置里改；窗口重新获得焦点时会重新读权限；
  - 不可用（`unsupported`）：`typeof Notification === "undefined"` 或页面不是安全上下文（HTTP 非 localhost），提示通知不可用。
- 权限：读 `read`（Viewer 及以上），改 `edit`（Editor 及以上，Viewer 看到的是只读开关）；`set({ enabled?, notifyWhenFocused? })` 只改给出的字段，其余不变；两个字段各是一个 per-thing 的值（`thingValue`，默认都是 `true`）。设置 kind 是 version 2（version 1 只有 `enabled`，经 `evolve` 升级）。
- 在某处把配置 kind Hide 掉后，配置面板隐藏（`hiddenLine` 写明）。
- **总开关**：整个插件的开关就是 Pi Roam 自己的插件开关（Plugins 页、`pi.json` 的 `plugins.off` 或 `pi__control__plugins__switch`）。关掉后服务器不再注册 Selection、设置 kind 不再提供、页面不再挂 notifier。

## 页面怎么读设置与会话

- `web.tsx` 注册 settings kind 的 Settings 页（`thingPage`：`configuration`、`settings` part、`hiddenLine`），并用 `pageHold` 挂 `Notifier`。
- 页面的 `Notifier` 持有 `useSelection(Sessions, { workspace: PI_WORKSPACE, screen: "vksir.notify.watch" })`（第一页，50 行）并读 Pi 上生效的 `enabled` 与 `notifyWhenFocused`。
- 服务器（`server.ts`）只做两件事：`serveSelections` 提供会话 Selection；`thingServer` 提供 settings kind（`set` 修改 `enabled`）。服务器不观察会话、不发送通知。
- Selection 以 Pi（全局根 `PI_WORKSPACE`）为根：这是「这个 Pi 上全部会话」的官方读法。被监视的只有列表第一页（50 条）；同一时刻超过 50 个会话在跑时，更早的可能被挤出第一页。
- 页面通知受登录者权限影响：Pi 上有角色的账号才拿得到会话列表，没有角色的账号收不到浏览器通知。

## 与原 pi 扩展的取舍

| 原 pi-notify | Pi Roam 插件 |
| --- | --- |
| iTerm2 / Kitty / Ghostty / WezTerm / Windows Terminal 的 OSC 777 / OSC 99 转义序列 | **去掉**：Pi Roam 的会话跑在服务端 worker 里，没有附着到用户终端的 stdout |
| Windows PowerShell + BurntToast 桌面提示 | **去掉**：通知由页面用浏览器 Web Notification 发送，弹在浏览器所在的机器上 |
| herdr 环境探测、`disableInHerdr` | **去掉**：Pi Roam 里没有 herdr 环境；由 `enabled` 设置开关替代 |
| `enabled` 总开关（settings.json 的 `extensionSetting.pi-notify`） | 插件自己的 settings kind `vksir.notify.settings` 的 `enabled`（默认开，可 Override）；整机总开关是 Pi Roam 的插件开关 |
| settle 后仍有 bg 任务 / cron / working 子代理不通知 | `run === "busy"` 或 `busy > 0`（会话内还有对话在干活，如子代理）时不通知；Pi Roam 没有 bg job / cron 这些东西 |
| `aborted` 不通知 | `run === "stopped"` 不通知 |
| 非交互模式（RPC/JSON/print）不通知 | 没有「非交互模式」：没有页面打开就没有通知 |
| 通知点击不做事 | 不做事（不聚焦窗口、不跳转会话） |

## 数据与消息

- 自己的数据只有一个 settings thing（件内一个 bool 值 `enabled`）；会话状态只读 sessions 的 Selection 行。
- 设置界面文本在 `messages.ts`（English 与 `zh-Hans` 两套），页面文案走 `useMessages(messages).t`；通知的标题与正文固定为 `π - <会话名>` 与 `Task Completed`（与原扩展一致，不随界面语言变化）。

## Develop

```sh
# 在仓库根安装依赖（plugins/ 不单独装 node_modules）
(cd ../.. && npm install --ignore-scripts)
npm run format
npm run check      # tsc + biome + pi-roam plugin check
npm test           # 纯函数测试（watcher / notify 的文本与通知）
npm run test:page  # 组件测试（Chromium，需要 CHROMIUM_BIN 或 PATH 里的 Chrome/Chromium）
```

- 测试与 CLI 需要 Node ≥ 26.15.1（Pi Roam 的要求）。
- `test/settings-form.test.tsx` 走 `componentPage`（真实 server + Chromium）：`// roam-test: server test/settings-form.node.ts` 里 `leaveOut: ["ssh"]` 是因为 Windows 上插件自测拿不到 pi-env daemon，`pi.ssh.access` 激活失败会污染用例；本插件与 SSH 无关。测试覆盖设置页（服务器保存开关）、权限行状态与按钮、`Notifier` 挂载无错误；判定与浏览器通知规则在 `test/notify.test.ts`、`test/watcher.test.ts` 的纯函数测试里。
- Windows 非管理员、未开开发者模式时 `fs.symlink` 会 EPERM：`pi-roam plugin check` 和 `npm run test:page`（起真实 test server，要建插件符号链接）需要能建链接（开发者模式、管理员，或让 `fs.symlink` 的 `dir` 类型改走 junction 的预加载 shim）。
