/**
 * `/group` 命令输出条目 —— transcript 里的 entry 渲染器（`pi.appendEntry` + `registerEntryRenderer`）。
 *
 * 展示位置：执行 `/group list|show|history|export` 后追加的一条多行输出（人看，不进模型上下文）。
 * 效果：
 *
 *   group list
 *   g1a2b3 — 方案评审 · owner aaaa · 2 members · 12 messages
 *   g9f8e7 — (unnamed) · owner bbbb · 1 members · 0 messages
 *
 * 头行 `accent` 加粗，行内容 `muted` / `text` / `error`，由 entry 的 tone 决定。
 */

import type { EntryRenderer, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

/** 条目 customType。 */
export const GROUP_COMMAND_ENTRY = "pi-herdr-agent:group-command";

export interface GroupCommandLine {
	text: string;
	tone?: ThemeColor;
}

export interface GroupCommandEntry {
	lines: GroupCommandLine[];
}

/** 渲染器本体。 */
export const groupCommandEntryRenderer: EntryRenderer<GroupCommandEntry> = (entry, _options, theme) => {
	const box = new Box(0, 1);
	for (const line of entry.data?.lines ?? []) {
		const tone = line.tone ?? "text";
		const paint = tone === "accent" ? theme.bold(theme.fg(tone, line.text)) : theme.fg(tone, line.text);
		box.addChild(new Text(paint, 0, 0));
	}
	return box;
};
