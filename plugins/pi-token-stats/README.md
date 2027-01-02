# VK Token Stats

把 pi 编码助手的 token 用量统计带到 Pi Roam：session worker 在每次模型响应后把 usage 写入与 pi 扩展完全相同的 SQLite 库；页面应用 **Token stats** 作为 `/token` 与 `/token rate` 的人工查看入口，页面里可选 7 天 / 30 天 / 全部历史、Input / Output 指标与 `1h` / `3h` / `7d` / `all` 速率窗口（原 `/token` 的任意 `Nd` 与任意速率窗口在页面上收窄为这些常用档位）。与原扩展一致，不新增 agent 工具。

## 数据

- 数据库默认位于 `~/.pi/agent/pi-token-stats/token-stats.db`，与 pi agent 的 `pi-token-stats` 扩展共用；设置 `PI_CODING_AGENT_DIR` 时与 pi 一样改用该目录下的 `pi-token-stats/token-stats.db`。
- 复用同一套表结构（`turn` / `day_model` / `session` / `meta`）与写入语义：每次响应在一个 `BEGIN IMMEDIATE` 事务里同时更新三处；WAL、`busy_timeout` 与 pi 扩展一致，多进程并发写安全。
- 首次打开时同样会静默迁移旧版 `token-stats.json`（与 pi 扩展共用一个迁移标记）。
- 记录字段：`input` / `output` / `cacheRead` / `cacheWrite` / `cost`、provider 与模型（`provider/model`）、会话（Pi Roam 的 session id 与名称）与响应耗时（`durationMs`）。不采集首字时间（TTFT）。

## 页面

插件注册了 **Token 用量** 应用（英文 **Token usage**；Home 有磁贴，也可在 Switch app 里打开；编程页左侧 rail 顶部另有 **Token 用量 / Token usage** 按钮一步直达）。界面文案提供英文与简体中文（`zh-Hans`）两套：

- 顶部：标题、共享数据库路径说明与刷新按钮；时间范围筛选组（近 7 天 / 近 30 天 / 全部 + 自定义起止日期 `YYYY-MM-DD`，含首尾；格式/顺序错误给出明确提示）。
- 概览 KPI 卡片：总输入（含缓存）、总输出、缓存命中率、总费用、请求数（按 `turn` 记录计数）。
- 按天用量：带 y 轴刻度与参考线的堆叠柱状图，输入（未缓存 / 缓存读取 / 缓存写入）与输出指标可切换，带图例与逐段 tooltip；无数据有明确空状态。
- 按模型表：模型（过长截断并带 title）、占比（迷你进度条 + 百分比）、输入、输出、缓存命中率、费用、请求数，按用量降序并带合计行；窄屏可横向滚动。
- 速率区：1h / 3h / 7d / all 预设 + 自定义时间窗输入（如 `30m`、`1h30m`、`3d`；非法输入显示错误），展示每模型平均速率与响应数。

## 会话页脚速率

会话 composer 的 footer 行显示当前会话最近一次有计时样本的模型响应速率（如 `97t/s`、`3.4t/s`），无样本时不显示；宽 composer 里排在模型选择器之后、内置 figures 之前，窄 composer（容器宽度 ≤40rem，内置会隐藏 cache 命中率）时隐藏，避免把 footer 挤换行。数据来自共享库 `turn` 表中该 `session_id` 最新一条 `duration_ms > 0 且 output > 0` 的记录；server 的 `TokenStatsQuery` 每次响应落库后递增 live `revision`，页脚组件据此实时重查 `latestRate({ session })`，不轮询。

## 开关

整个插件可在 Plugins 页或 `pi.json` 的 `plugins.off` 关闭，关闭后既不记录也不提供页面。

## Develop

```sh
# 在仓库根安装依赖（plugins/ 不单独装 node_modules）
(cd ../.. && npm install --ignore-scripts)
npm run format
npm run check
npm test
npm run test:page
```

`npm run test:page` 需要 Chrome 或 Chromium（`CHROMIUM_BIN` 指定路径）。
