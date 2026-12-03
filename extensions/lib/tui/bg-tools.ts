/**
 * pi-bg 的工具行 —— transcript 里的 tool call 区域（`bash_bg` / `codemode_bg` / `bg_ops`）。
 *
 * 展示位置：工具调用那一块的头（调用行）与结果行；`bg_ops` 的三条分支各有一套。
 * 效果（折叠）：
 *
 *   bash_bg seq 1 120
 *   bg_job fdbe6e2a started in background
 *
 *   bash_bg sleep 3600        （service: true）
 *   bg_job 513c2299 started in background (service)
 *
 *   bg_ops show fdbe6e2a
 *   bg_job fdbe6e2a — bash_bg · done · exit 0 · 0.0s
 *   command: seq 1 120
 *
 *   ... (1 earlier line, ctrl+o to expand)
 *   118
 *   119
 *   120
 *
 * 展开（ctrl+o）后 `bg_ops show` 显示完整输出，与内置 bash 工具的结果卡片同一套折叠机制
 * （尾部 5 个视觉行 + 尾部提示）。`bg_ops list` 折叠时只画前 5 条任务。
 *
 * 颜色：工具名 `toolTitle` 加粗；参数、正文 `muted`；折叠提示、列表行 `dim`；
 * 结果行的 `(service)` 与 `started in background` 同色（`muted`）；完成状态用 `accent`；
 * 错误用 `error`。命令/脚本预览折叠时最多 3 行、每行 100 字符。
 */

import {
	type AgentToolResult,
	type Theme,
	type ToolDefinition,
	type ToolRenderResultOptions,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { ERROR_PREFIX } from "../../prompt/pi-bg.ts";
import type { BgJob, BgTruncation } from "../bg/jobs.ts";
import { originLabel } from "../bg/jobs.ts";
import { splitDelivery } from "../bg/format.ts";
import { truncate } from "../text.ts";
import { VisualTailPreview, stripTruncationFooter, truncationWarning } from "./visual-tail.ts";

/** 与内置 bash 工具结果卡片相同的折叠行数。 */
const COLLAPSED_VISUAL_LINES = 5;

/** 折叠时最多显示的命令行数，以及每行的字符上限。 */
const ARG_PREVIEW_LINES = 3;
const ARG_PREVIEW_CHARS = 100;

/** `bg_ops` 工具结果的快照：列表与 show 共用；show 额外带全文路径与截断信息。 */
export interface BgJobSnapshot {
	id: string;
	kind: BgJob["kind"];
	origin: BgJob["origin"];
	label: string;
	status: BgJob["status"];
	/** true = 常驻服务（`service: true`）；结果行据此补 `. service`。 */
	service?: boolean;
	text: string;
	fullOutputPath?: string;
	truncation?: BgTruncation;
}

export interface BgToolDetails {
	action: "list" | "show" | "kill";
	error?: string;
	jobs?: BgJobSnapshot[];
}

/** `bash_bg` / `codemode_bg` 共用的结果渲染：只显示 id，正文在完成消息里。 */
export function backgroundResultRenderer(
	result: AgentToolResult<BgToolDetails | undefined>,
	_options: ToolRenderResultOptions,
	theme: Theme,
): Text {
	const details = result.details;
	if (details?.error) return new Text(theme.fg("error", `${ERROR_PREFIX}${details.error}`), 0, 0);
	const job = details?.jobs?.[0];
	const first = result.content[0];
	const text = first?.type === "text" ? first.text : "";
	if (!job) return new Text(theme.fg("muted", text), 0, 0);
	const suffix = job.service ? ` ${theme.fg("muted", "(service)")}` : "";
	return new Text(
		`${theme.fg("accent", `bg_job ${job.id}`)} ${theme.fg("muted", "started in background")}${suffix}`,
		0,
		0,
	);
}

/** `bash_bg` / `codemode_bg` 的调用行：工具名 + 命令/脚本的折叠预览。 */
export function backgroundCallRenderer(
	name: "bash_bg" | "codemode_bg",
	field: "command" | "code",
): NonNullable<ToolRenderers["renderCall"]> {
	return (args, theme, context) => {
		const input = (args ?? {}) as Record<string, unknown>;
		const value = typeof input[field] === "string" ? (input[field] as string) : "";
		const hint = context.keyHint("app.tools.expand", "to expand");
		return new Text(
			theme.fg("toolTitle", theme.bold(`${name} `)) + theme.fg("muted", previewArg(value, context.expanded, theme, hint)),
			0,
			0,
		);
	};
}

/** `bg_ops` 的调用行：`bg_ops <action> [id]`。 */
export const bgOpsCallRenderer: NonNullable<ToolRenderers["renderCall"]> = (raw, theme) => {
	const args = (raw ?? {}) as { action?: string; id?: string };
	const head = `${theme.fg("toolTitle", theme.bold("bg_ops"))} ${theme.fg("muted", args.action ?? "")}`;
	return new Text(args.id ? `${head} ${theme.fg("muted", args.id)}` : head, 0, 0);
};

/** `bg_ops` 的结果行：list / show / kill 三条分支。 */
export const bgOpsResultRenderer: NonNullable<ToolRenderers["renderResult"]> = (result, options, theme, context) => {
	const details = result.details as BgToolDetails | undefined;
	if (details?.error) return new Text(theme.fg("error", `${ERROR_PREFIX}${details.error}`), 0, 0);
	const first = result.content[0];
	const text = first?.type === "text" ? first.text : "";

	if (details?.action === "list" && (details.jobs?.length ?? 0) > 0 && !options.expanded) {
		const shown = details.jobs!.slice(0, 5);
		const head = theme.fg("muted", `${details.jobs!.length} background job(s):`);
		const rows = shown.map(
			(job) =>
				`${theme.fg("accent", `bg_job ${job.id}`)} ${theme.fg("muted", originLabel(job))} ${theme.fg("dim", job.text)} ${theme.fg("muted", truncate(job.label, 40))}`,
		);
		const more =
			details.jobs!.length > shown.length
				? `\n${theme.fg("dim", `... ${details.jobs!.length - shown.length} more`)}`
				: "";
		return new Text([head, ...rows].join("\n") + more, 0, 0);
	}

	if (details?.action === "show") return renderShow(text, details.jobs?.[0], options.expanded, theme, context);
	return new Text(theme.fg("muted", text), 0, 0);
};

/**
 * `bg_ops show` 的结果：头块（id / 命令 / 全文路径）原样保留，正文与 bash 工具卡片一样只留尾部。
 * 头块由扩展按 `splitDelivery` 的空行切口拼好，这里不重新解析字段。
 */
function renderShow(
	text: string,
	job: BgJobSnapshot | undefined,
	expanded: boolean,
	theme: Theme,
	context: Parameters<NonNullable<ToolRenderers["renderResult"]>>[3],
): Container {
	const { head, body } = splitDelivery(text);
	const shownBody = stripTruncationFooter(body, job?.fullOutputPath);
	const container = new Container();
	if (head) container.addChild(new Text(paintLines(theme, "muted", head), 0, 0));
	if (!shownBody) return container;
	container.addChild(new Text("", 0, 0));
	if (expanded) {
		container.addChild(new Text(paintLines(theme, "toolOutput", shownBody), 0, 0));
	} else {
		const hint = context.keyHint("app.tools.expand", "to expand");
		container.addChild(
			new VisualTailPreview({
				text: paintLines(theme, "toolOutput", shownBody),
				maxLines: COLLAPSED_VISUAL_LINES,
				hint: (hidden) => theme.fg("muted", `... (${hidden} earlier line${hidden === 1 ? "" : "s"},`) + ` ${hint}${theme.fg("muted", ")")}`,
			}),
		);
	}
	const warning = truncationWarning(undefined, job?.truncation);
	if (warning) container.addChild(new Text(theme.fg("warning", warning), 0, 0));
	return container;
}

/**
 * 覆盖内置 `bash` / `codemode` 的 result 渲染。
 * 非晋升分支完全委托内置渲染；晋升分支保留晋升瞬间的画面并追加一行标记。
 */
export function promotingRenderResult(
	base: ToolDefinition<any, any, any>,
	kind: BgJob["kind"],
	promotedRows: Map<string, AgentToolResult<any>>,
): NonNullable<ToolRenderers["renderResult"]> {
	return (result, options, theme, context) => {
		const promoted = (result.details as { promoted?: string } | undefined)?.promoted;
		if (!promoted) {
			const component = base.renderResult?.(result, options, theme, context);
			if (component) return component;
			const text = result.content[0];
			return new Text(theme.fg("muted", text?.type === "text" ? text.text : ""), 0, 0);
		}

		const box = new Container();
		const partial = promotedRows.get(context.toolCallId);
		const inner = partial ? base.renderResult?.(partial, { ...options, isPartial: false }, theme, context) : undefined;
		if (inner) box.addChild(inner);
		else if (kind === "codemode") box.addChild(new Text(theme.fg("muted", "script still running"), 0, 0));
		box.addChild(new Text(promotedMarker(theme, promoted), 0, 0));
		return box;
	};
}

/**
 * 晋升那一行的末行标记，TUI 专用文案。
 * 用 `promoted` 而不是 `in background`：后者跟 `*_bg` 的启动行（`started in background`）长得一模一样，
 * 分不出是刚起还是被接走的。不写耗时：上一行的渲染已经带了时间，再标一遍是废话。
 */
function promotedMarker(theme: Theme, id: string): string {
	return `${theme.fg("muted", "→ ")}${theme.fg("accent", `bg_job ${id}`)}${theme.fg("muted", " promoted")}`;
}

/**
 * 命令 / 脚本的折叠预览：最多 3 行、每行 100 字符，截断就提示 ctrl+o。
 * 展开时原样返回，换行交给 Text 处理（与内置 codemode 的 renderCall 同一思路）。
 */
export function previewArg(text: string, expanded: boolean, theme: Theme, hint: string): string {
	const normalized = text.replace(/\r/g, "").trimEnd();
	if (expanded) return normalized;
	const allLines = normalized.split("\n");
	const shown = allLines.slice(0, ARG_PREVIEW_LINES).map((line) => clipLine(line, ARG_PREVIEW_CHARS));
	const hiddenLines = allLines.length - shown.length;
	const clipped = hiddenLines > 0 || shown.some((line, index) => line !== allLines[index]);
	if (!clipped) return shown.join("\n");
	const detail = hiddenLines > 0 ? `${hiddenLines} more line${hiddenLines === 1 ? "" : "s"}` : "truncated";
	return `${shown.join("\n")}\n${theme.fg("dim", `… (${detail}, `)}${hint}${theme.fg("dim", ")")}`;
}

/** 按字符截断单行，不压缩空白（命令里的缩进有意义）。 */
function clipLine(line: string, max: number): string {
	return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

/** 逐行染色：pi 每行结束会重置样式，多行字符串不能只包一次。 */
function paintLines(theme: Theme, tone: "muted" | "toolOutput", text: string): string {
	return text
		.split("\n")
		.map((line) => theme.fg(tone, line))
		.join("\n");
}
