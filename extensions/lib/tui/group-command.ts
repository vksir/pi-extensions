/**
 * `/group` 命令输出条目 —— transcript 里的 entry 渲染器（`pi.appendEntry` + `registerEntryRenderer`）。
 *
 * 展示位置：执行 `/group [list]`、`/group show`、`/group history`、`/group export` 后追加的一块输出
 * （人看，不进模型上下文）。参考 `/agent list` 的树卡片：标题/说明 + 左侧内容与右侧对齐的状态；
 * 群列表行用 `▌` 引导，群成员/消息方向用分段着色与箭头表达。
 *
 * 效果：
 *
 *   群列表 · 2 个
 *
 *   ▌ 方案评审 · g1a2b3        owner alice (aaaa) · 2 人 · 12 条
 *   ▌ (未命名) · g9f8e7        owner 未指定 · 0 人 · 0 条
 *
 *   group · 方案评审 · g1a2b3
 *
 *   #3  alice (aaaa) · owner → @bob (bbbb)
 *       正文第一行
 *
 * 头行 `accent` 加粗，行内容 `text` / `muted` / `dim` / `error` 由分段 tone 决定；右侧状态右对齐。
 */

import type { EntryRenderer, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

/** 条目 customType。 */
export const GROUP_COMMAND_ENTRY = "pi-herdr-agent:group-command";

export interface GroupCommandSegment {
	text: string;
	tone?: ThemeColor;
	bold?: boolean;
}

export interface GroupCommandLine {
	/** 纯文本形式（测试/无障碍/复制用）；渲染优先用 segments/right。 */
	text: string;
	tone?: ThemeColor;
	/** 行内分段着色；缺省时整行按 tone 着色。 */
	segments?: GroupCommandSegment[];
	/** 非空时与 segments 组成左/右两段，右段按目标宽度右对齐（参考 /agent 树卡片）。 */
	right?: GroupCommandSegment[];
}

export interface GroupCommandEntry {
	lines: GroupCommandLine[];
}

function paintSegments(theme: Theme, segments: readonly GroupCommandSegment[]): string {
	return segments
		.map((segment) => {
			const painted = theme.fg(segment.tone ?? "text", segment.text);
			return segment.bold ? theme.bold(painted) : painted;
		})
		.join("");
}

function paintPlain(theme: Theme, line: GroupCommandLine): string {
	if (line.segments) return paintSegments(theme, line.segments);
	if (line.tone === "accent") return theme.bold(theme.fg("accent", line.text));
	return theme.fg(line.tone ?? "text", line.text);
}

function plainSegments(line: GroupCommandLine): GroupCommandSegment[] {
	if (line.segments) return line.segments;
	return [{ text: line.text, tone: line.tone }];
}

const MIN_WIDTH = 64;

class GroupCommandView implements Component {
	private readonly lines: GroupCommandLine[];
	private readonly theme: Theme;

	constructor(lines: GroupCommandLine[], theme: Theme) {
		this.lines = lines;
		this.theme = theme;
	}

	invalidate(): void {}

	render(width: number): string[] {
		let natural = 0;
		for (const line of this.lines) {
			const left = visibleWidth(paintSegments(this.theme, plainSegments(line)));
			const right = line.right?.length ? 2 + visibleWidth(paintSegments(this.theme, line.right)) : 0;
			natural = Math.max(natural, left + right);
		}
		const target = Math.min(width, Math.max(MIN_WIDTH, natural));
		return this.lines.map((line) => {
			if (line.right && line.right.length > 0) {
				return this.renderRow(line, target);
			}
			return truncateToWidth(paintPlain(this.theme, line), width, "…");
		});
	}

	private renderRow(line: GroupCommandLine, width: number): string {
		const left = paintSegments(this.theme, plainSegments(line));
		const right = paintSegments(this.theme, line.right ?? []);
		const rightWidth = visibleWidth(right);
		if (rightWidth + 2 >= width) return truncateToWidth(`${left}  ${right}`, width, "…");
		const available = width - rightWidth - 1;
		const cut = visibleWidth(left) > available ? truncateToWidth(left, available, "…") : left;
		const gap = Math.max(1, width - visibleWidth(cut) - rightWidth);
		return `${cut}${" ".repeat(gap)}${right}`;
	}
}

/** 渲染器本体。 */
export const groupCommandEntryRenderer: EntryRenderer<GroupCommandEntry> = (entry, _options, theme) => {
	const box = new Box(1, 1);
	box.addChild(new GroupCommandView(entry.data?.lines ?? [], theme));
	return box;
};
