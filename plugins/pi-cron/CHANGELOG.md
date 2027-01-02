## [0.1.0]

### Added

- 第一版：`vksir.cron` 插件——会话级 cron job（`vksir.cron.store` 表 + 调度器 `onLive`），一个 agent 工具 `vksir__cron__tools__cron`（`action: create | list | delete`，与原 pi agent 扩展同接口同英文文案），会话 Settings 的 Cron 面板（列表 / 添加 / 删除；空排期默认 15m；循环任务创建即跑第一轮），触发输入的 transcript 卡片（`vksir.cron.input`，含 catch-up 标记）；忙时欠跑（`missed`）空闲即补、手动 Stop 作废欠跑（D51）。移植自 pi agent 扩展 `extensions/pi-cron.ts`。

### Changed

- `vksir.cron.tools` 与 `vksir.cron.switches` 升 version 2（v1 的三个开关 create/list/delete 合并为一个 cron 开关；旧值 migrate 保留 manage、其余丢弃），线上契约 `Cron` / `SessionCron` / `CronStore` 同升 version 2。
