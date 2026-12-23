/**
 * `/bg` 的后台任务卡片 —— transcript 里的自定义 entry（`pi.appendEntry` + `registerEntryRenderer`）。
 *
 * 展示位置：敲 `/bg` 后在对话流里追加的一整块卡片，与工具结果同级；不进模型上下文。
 * 效果（1 个在跑、1 个已完成）：
 *
 *   bg_job · 1 running · 1 finished
 *
 *   ● 3706cd52  bash  running 2m18s
 *     cd /d/Workspace/sts2-rl-agent && pwsh -NoProfile
 *       -File ./dotnet-install.ps1 -Channel 8.0
 *
 *   ✓ 8f21c0aa  bash  done exit 0 12.4s
 *     npm test
 *
 * 命令 / 脚本原样完整显示、保留自身换行；窄终端下由 Text 按宽度换行，续行与命令首行左对齐
 * （`paddingX = 2`）。任务头行在窄终端放不下时拆成两行（状态词换行缩进），不把 `12.4s` 甩到下一行。
 * 已完成任务最多画 5 条，更多的只在末尾留一行计数；`/bg all` 全量展开：
 *
 *   ✓ 8f21c0aa  bash  done exit 0 12.4s
 *     npm test
 *
 *   + 3 more finished · /bg all
 *
 * 颜色：`bg_job` 用 toolTitle 加粗，id 用 muted，种类与计数用 dim；状态符号与状态词按状态上色
 * （running → accent，done → success，failed → error，killed → warning），命令正文 muted。
 *
 * 同一 entry 也承载 `/bg` 的零散提示行（`lines`，缺 id、已终止之类），那时退回单行 Box 排版。
 *
 * `/bg show <id>` 走第三种排版（`detail`）：头块（id / 命令 / 全文路径）照原样画，正文与 builtin bash
 * 工具结果一样只留最后 5 个视觉行，左键点击或 ctrl+o 展开全文（走 `click-expand.ts`，与工具块同一套
 * 语义：点击只翻本张，ctrl+o 覆盖全部）：
 *
 *   bg_job 8f21c0aa — bash_bg · done · exit 0 · 12.4s
 *   command: seq 1 120
 *
 *   ... (115 earlier lines, ctrl+o to expand)
 *   116
 *   117
 *   118
 *   119
 *   120
 */

import type { EntryRenderer, KeybindingHints, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { renderLineBox, type EntryLine } from "../render.ts";
import { clickableCard } from "./click-expand.ts";
import { VisualTailPreview } from "./visual-tail.ts";

/** `/bg` 卡片的 customType。 */
export const BG_INFO_ENTRY = "pi-bg-info";

/** 卡片里单个任务所需的全部数据，由扩展算好再交进来。 */
export interface BgInfoJob {
	id: string;
	/**
	 * 来源标签：起过的 `bash_bg` / `codemode_bg`，转后台的 `bash (promoted)` / `codemode (promoted)`。
	 * 只用于展示，`list` 行与完成消息头共用同一个函数。
	 */
	kind: string;
	status: "running" | "done" | "failed" | "killed";
	/** 状态行，例如 `running 2m18s` / `done exit 0 12.4s`。 */
	statusText: string;
	/** 完整命令或脚本，原样多行。 */
	input: string;
}

export interface BgInfoEntry {
	jobs?: BgInfoJob[];
	lines?: EntryLine[];
	/** `/bg show <id>` 的正文：头块与输出分开，输出折叠时只留尾部。 */
	detail?: { head: EntryLine[]; body: string };
	/** `true` 时不截断已完成任务（`/bg all`）。 */
	all?: boolean;
}

/** 卡片里最多展示的已完成任务数；更早的只在末尾留一行计数，`/bg all` 才全量展开。 */
const FINISHED_SHOWN = 5;

/** `/bg show` 折叠时保留的最后视觉行数；与内置 bash 工具结果卡片一致。 */
const DETAIL_PREVIEW_LINES = 5;

/** 状态 → 主题色与前置符号。 */
const STATUS_STYLE: Record<BgInfoJob["status"], { tone: ThemeColor; mark: string }> = {
	running: { tone: "accent", mark: "●" },
	done: { tone: "success", mark: "✓" },
	failed: { tone: "error", mark: "✗" },
	killed: { tone: "warning", mark: "■" },
};

/** 渲染器本体；扩展用 `pi.registerEntryRenderer(BG_INFO_ENTRY, bgInfoEntryRenderer)` 挂上。 */
export const bgInfoEntryRenderer: EntryRenderer<BgInfoEntry> = (entry, options, theme) => {
	const data = entry.data;
	if (data?.detail) {
		const detail = data.detail;
		return clickableCard(entry, options.expanded, (expanded) => detailBox(detail, expanded, theme, options));
	}
	if (!data?.jobs) return renderLineBox(theme, data?.lines ?? []);
	return jobListBox(data.jobs, theme, data.all === true);
};

/** `/bg show`：头块原样，正文与 bash 工具结果一样只留尾部。 */
function detailBox(
	detail: NonNullable<BgInfoEntry["detail"]>,
	expanded: boolean,
	theme: Theme,
	options: KeybindingHints,
): Box {
	const box = new Box(1, 1);
	for (const line of detail.head) {
		box.addChild(new Text(line.tone ? theme.fg(line.tone, line.text) : line.text, 0, 0));
	}
	if (!detail.body) return box;
	box.addChild(new Spacer(1));
	const styled = paintLines(theme, "muted", detail.body);
	if (expanded) {
		box.addChild(new Text(styled, 0, 0));
		return box;
	}
	const hint = options.keyHint("app.tools.expand", "to expand");
	box.addChild(
		new VisualTailPreview({
			text: styled,
			maxLines: DETAIL_PREVIEW_LINES,
			hint: (hidden) =>
				`${theme.fg("muted", `... (${hidden} earlier line${hidden === 1 ? "" : "s"},`)} ${hint}${theme.fg("muted", ")")}`,
		}),
	);
	return box;
}

function jobListBox(jobs: readonly BgInfoJob[], theme: Theme, all: boolean): Box {
	const { visible, hidden } = visibleJobs(jobs, all);
	const box = new Box(1, 1);
	box.addChild(new Text(summaryLine(jobs, theme), 0, 0));
	for (const job of visible) {
		box.addChild(new Spacer(1));
		box.addChild(new JobHeadline(job, theme));
		const input = job.input.replace(/\r/g, "").trimEnd();
		if (input) box.addChild(new Text(paintLines(theme, "muted", input), 2, 0));
	}
	if (hidden > 0) {
		box.addChild(new Spacer(1));
		box.addChild(new Text(theme.fg("dim", `+ ${hidden} more finished · /bg all`), 0, 0));
	}
	return box;
}

/**
 * 卡片要画的任务：在跑任务全留，已完成只取最新的 `FINISHED_SHOWN` 条（`all` 时不截断）。
 * 输入已按在跑在前、已完成新到旧的顺序排好（与 `bg_ops list` 同一套排序）。
 */
export function visibleJobs(
	jobs: readonly BgInfoJob[],
	all = false,
): { visible: BgInfoJob[]; hidden: number } {
	if (all) return { visible: [...jobs], hidden: 0 };
	const running = jobs.filter((job) => job.status === "running");
	const finished = jobs.filter((job) => job.status !== "running");
	const shown = finished.slice(0, FINISHED_SHOWN);
	return { visible: [...running, ...shown], hidden: finished.length - shown.length };
}

/** 头行：`bg_job · 1 running · 0 finished`；空表退回 `bg_job · no jobs`。 */
function summaryLine(jobs: readonly BgInfoJob[], theme: Theme): string {
	const title = theme.fg("toolTitle", theme.bold("bg_job"));
	if (jobs.length === 0) return `${title}${theme.fg("dim", " · no jobs")}`;
	const running = jobs.filter((job) => job.status === "running").length;
	const finished = jobs.length - running;
	return `${title}${theme.fg("dim", ` · ${running} running · ${finished} finished`)}`;
}

/**
 * 任务头行：`● 3706cd52  bash  running 2m18s`。
 * 放不下时拆成 `● 3706cd52  bash` + 缩进两格的 `running 2m18s`，避免状态行被硬拆。
 */
class JobHeadline implements Component {
	private readonly job: BgInfoJob;
	private readonly theme: Theme;
	private cache?: { width: number; lines: string[] };

	constructor(job: BgInfoJob, theme: Theme) {
		this.job = job;
		this.theme = theme;
	}

	invalidate(): void {
		this.cache = undefined;
	}

	render(width: number): string[] {
		if (this.cache?.width === width) return this.cache.lines;
		const style = STATUS_STYLE[this.job.status];
		const mark = `${this.theme.fg(style.tone, style.mark)} ${this.theme.fg("muted", this.job.id)}`;
		const kind = this.theme.fg("dim", this.job.kind);
		const status = this.theme.fg(style.tone, this.job.statusText);
		const oneLine = `${mark}  ${kind}  ${status}`;
		const lines =
			visibleWidth(oneLine) <= width
				? [oneLine]
				: [`${mark}  ${kind}`, `  ${status}`].map((line) => truncateToWidth(line, width, "…"));
		this.cache = { width, lines };
		return lines;
	}
}

/** 逐行染色：pi 每行结束会重置样式，多行字符串不能只包一次。 */
function paintLines(theme: Theme, tone: ThemeColor, text: string): string {
	return text
		.split("\n")
		.map((line) => theme.fg(tone, line))
		.join("\n");
}
