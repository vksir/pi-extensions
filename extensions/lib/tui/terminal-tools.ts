/**
 * terminal 工具行 —— transcript 里的 tool call 区域：调用行 + 结果行。
 *
 * 展示位置：工具调用那一块的头（调用行），以及紧跟在下面的结果行（折叠 / ctrl+o 展开）。
 * 效果（width 80，折叠 5 个视觉行）：
 *
 *   terminal open dev · npm run dev
 *   terminal t7 (dev) · running node · /repo
 *   ... (12 earlier lines, ctrl+o to expand)
 *   LISTENING on http://localhost:5173
 *   ready in 320 ms
 *   ...
 *
 *   terminal send t7: npm test
 *   terminal t7 · running node · /repo
 *   ...
 *
 *   terminal close dev
 *   Error: no terminal 'dev' in this session.
 *
 * 颜色：工具名 `toolTitle` 加粗；动作、参数、正文 `muted`；折叠提示 `dim`；错误 `error`。
 * 成功结果正文按与内置 bash 卡片相同的尾部折叠（最后 5 个视觉行 + 展开提示）。
 */

import type {
	AgentToolResult,
	Theme,
	ToolRenderResultOptions,
	ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { VisualTailPreview } from "./visual-tail.ts";

/** 折叠时保留的视觉行数，与内置 bash 卡片一致。 */
const COLLAPSED_VISUAL_LINES = 5;
const ARG_PREVIEW_CHARS = 100;

export interface TerminalToolDetails {
	action?: string;
	terminal?: string;
	error?: string;
}

export interface TerminalCallArgs {
	action?: string;
	terminal?: string;
	name?: string;
	cwd?: string;
	command?: string;
	text?: string;
	keys?: string[];
	scrollback?: number;
	wait?: string;
	match?: string;
}

function clip(text: string, max = ARG_PREVIEW_CHARS): string {
	const one = text.replace(/\s+/g, " ").trim();
	return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** `terminal` 工具的调用行。 */
export function renderTerminalCall(args: TerminalCallArgs, theme: Theme): Text {
	const action = args.action ?? "";
	let text = theme.fg("toolTitle", theme.bold("terminal"));
	if (action) text += ` ${theme.fg("muted", action)}`;
	switch (action) {
		case "open": {
			if (args.name) text += ` ${theme.fg("muted", args.name)}`;
			if (args.command) text += ` ${theme.fg("dim", `· ${clip(args.command)}`)}`;
			else if (args.cwd) text += ` ${theme.fg("dim", `· ${clip(args.cwd)}`)}`;
			break;
		}
		case "send": {
			if (args.terminal) text += ` ${theme.fg("muted", args.terminal)}`;
			if (args.text) text += theme.fg("dim", `: ${clip(args.text)}`);
			break;
		}
		case "keys": {
			if (args.terminal) text += ` ${theme.fg("muted", args.terminal)}`;
			if (args.keys?.length) text += theme.fg("dim", `: ${clip(args.keys.join(" "))}`);
			break;
		}
		case "read":
		case "capture": {
			if (args.terminal) text += ` ${theme.fg("muted", args.terminal)}`;
			if (args.scrollback !== undefined) text += ` ${theme.fg("dim", `· ${args.scrollback} lines`)}`;
			if (args.match) text += ` ${theme.fg("dim", `· match /${clip(args.match, 40)}/`)}`;
			break;
		}
		case "close":
			if (args.terminal) text += ` ${theme.fg("muted", args.terminal)}`;
			break;
		default:
			break;
	}
	return new Text(text, 0, 0);
}

function resultText(result: AgentToolResult<unknown>): string {
	const block = result.content?.[0];
	return block && block.type === "text" ? block.text : "";
}

/** 解析 XML 标签属性（`key="value"`）；只用于把模型格式还原成人可读的卡片文本。 */
function parseAttrs(tag: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const match of tag.matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) out[match[1]!] = match[2]!;
	return out;
}

/** 把 XML 工具结果还原成 TUI 展示文本（面板不直接显示标签）。 */
function displayTextFromXml(raw: string): string {
	const listRoot = raw.match(/^<terminal_list\b([^>]*)\/>/);
	if (listRoot) return "terminal list: no terminals in this session.";
	if (raw.startsWith("<terminal_list")) {
		const lines = ["terminal list"];
		for (const match of raw.matchAll(/<terminal\b([^>]*)\/>/g)) {
			const a = parseAttrs(match[1]!);
			const name = a.name ? ` (${a.name})` : "";
			const parts = [`${a.address}${name}`];
			if (a.cwd) parts.push(a.cwd);
			if (a.opener) parts.push(`opened by ${a.opener}`);
			if (a.state) parts.push(a.state);
			lines.push(`  ${parts.join(" · ")}`);
		}
		return lines.join("\n");
	}
	const single = raw.match(/^<terminal_result\b([^>]*)\/>/);
	if (single) {
		const a = parseAttrs(single[1]!);
		return `terminal ${a.action ?? ""} ${a.terminal ?? ""} closed.`.replace(/\s+/g, " ").trim();
	}
	const root = raw.match(/^<terminal_result\b([^>]*)>/);
	if (!root) return raw;
	const a = parseAttrs(root[1]!);
	const name = a.name ? ` (${a.name})` : "";
	const state = a.state ? ` · ${a.state}` : "";
	const cwd = a.cwd ? ` · ${a.cwd}` : "";
	const screen = a.screen === "true" ? " · full-screen screen" : "";
	const header = `terminal ${a.action ?? ""} ${a.terminal ?? ""}${name}${state}${cwd}${screen}`.replace(/\s+/g, " ");
	const contentMatch = raw.match(/<content>\n?([\s\S]*?)\n? {2}<\/content>/);
	const body = (contentMatch?.[1] ?? "")
		.split("\n")
		.map((line) => line.replace(/^ {4}/, ""))
		.join("\n");
	const noteMatch = raw.match(/<note>\n?([\s\S]*?)\n? {2}<\/note>/);
	const notes = noteMatch
		? noteMatch[1]!.split("\n").map((line) => line.replace(/^ {4}/, "")).filter(Boolean)
		: [];
	return [header, ...notes, ...(body === "" ? [] : [body])].join("\n");
}

/** `terminal` 工具的结果行：错误红字；成功折叠显示最后 5 个视觉行，展开显示全文。 */
export const renderTerminalResult: NonNullable<ToolRenderers["renderResult"]> = (
	result: AgentToolResult<TerminalToolDetails>,
	options: ToolRenderResultOptions,
	theme: Theme,
	context,
): Component => {
	const details = result.details as TerminalToolDetails | undefined;
	const text = resultText(result);
	if (context.isError || details?.error) {
		return new Text(theme.fg("error", text || `Error: ${details?.error ?? ""}`), 0, 0);
	}
	const display = displayTextFromXml(text);
	if (options.expanded) return new Text(theme.fg("muted", display), 0, 0);
	return new VisualTailPreview({
		text: display
			.split("\n")
			.map((line) => (line ? theme.fg("muted", line) : line))
			.join("\n"),
		maxLines: COLLAPSED_VISUAL_LINES,
		hint: (hidden) => theme.fg("dim", `... (${hidden} earlier lines, ${context.keyHint("app.tools.expand", "ctrl+o")} to expand)`),
	});
};
