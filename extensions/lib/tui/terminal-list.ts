/**
 * /terminal 的结果卡片 —— transcript 里的自定义 entry（`pi.appendEntry` + `registerEntryRenderer`）。
 *
 * 展示位置：对话流里插入的一整块卡片（`/terminal [list]`、`new`、`adopt`、`show` 的输出），
 * 不是模型消息，也不进模型上下文。
 * 效果：
 *
 *   terminal
 *   t7 (dev) · running node · /repo · opened by agent
 *   t9 · at the prompt · /repo · opened by person
 *   ─────────────────────────────
 *   t7 — dev · /repo · opened by agent · running node
 *
 * 每行一个 tone，由扩展按主题 token 语义填（text/muted/success/error/dim）；渲染只走统一
 * `renderLineBox`，宽度与截断由 pi 的 Box/Text 负责。
 */

import type { EntryRenderer } from "@earendil-works/pi-coding-agent";
import { renderLineBox, type EntryLine } from "../render.ts";

/** `/terminal` 卡片的 customType。 */
export const TERMINAL_LIST_ENTRY = "pi-herdr-terminal:list";

export interface TerminalListEntry {
	lines: EntryLine[];
}

/** 渲染器本体；扩展用 `pi.registerEntryRenderer(TERMINAL_LIST_ENTRY, terminalListEntryRenderer)` 挂上。 */
export const terminalListEntryRenderer: EntryRenderer<TerminalListEntry> = (entry, _options, theme) =>
	renderLineBox(theme, entry.data?.lines ?? []);
