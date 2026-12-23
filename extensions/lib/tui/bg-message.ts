/**
 * pi-bg 的完成消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：后台任务结束时投递的 `pi-bg` 消息，与工具结果同级。
 * 效果（折叠，输出 120 行）：
 *
 *   bg_job fdbe6e2a · bash_bg · seq 1 120 — done · exit 0 · 0.0s
 *
 *   ... (115 earlier lines, ctrl+o to expand)
 *   116
 *   117
 *   118
 *   119
 *   120
 *   [Full output: C:\Users\…\pi-bash-….log]
 *
 * 展开：左键点卡片或 ctrl+o 都行，和工具块一致（点击只翻本张卡片，ctrl+o 是全局开关；
 * 走 `click-expand.ts`，鼠标事件只在全屏模式有）。展开后显示完整正文。
 * 折叠规则与内置 bash 工具的结果卡片一致：只留最后 5 个视觉行（按终端宽度折行后的行），
 * 折叠提示写明被藏起来的行数。正文末尾的截断脚注由 `stripTruncationFooter` 摘掉，
 * 全文路径改用 warning 色单独一行。
 *
 * 颜色：`bg_job` 用 `toolTitle` 加粗；id / 种类 / 标签用 muted 或 dim；状态按结果上色
 * （done → success，failed → error，其余 → warning）；正文 muted；截断警告 warning。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { BgJob, BgTruncation } from "../bg/jobs.ts";
import { originLabel } from "../bg/jobs.ts";
import { splitDelivery } from "../bg/format.ts";
import { clickableCard } from "./click-expand.ts";
import { VisualTailPreview, stripTruncationFooter, truncationWarning } from "./visual-tail.ts";

/** 完成消息的 customType；会话文件里的 customType 也是它。 */
export const BG_MESSAGE = "pi-bg";

/** 与内置 bash 工具结果卡片相同的折叠行数。 */
const COLLAPSED_VISUAL_LINES = 5;

export interface BgMessageDetails {
	id: string;
	kind: BgJob["kind"];
	origin: BgJob["origin"];
	label: string;
	status: BgJob["status"];
	text: string;
	fullOutputPath?: string;
	truncation?: BgTruncation;
}

/** 渲染器本体；扩展用 `pi.registerMessageRenderer(BG_MESSAGE, bgMessageRenderer)` 挂上。 */
export const bgMessageRenderer: MessageRenderer<BgMessageDetails> = (message, options, theme) => {
	const details = message.details;
	const raw =
		typeof message.content === "string"
			? message.content
			: message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("");
	const { head, body } = splitDelivery(raw);
	const shownBody = stripTruncationFooter(body, details?.fullOutputPath);

	const tone = details?.status === "failed" ? "error" : details?.status === "done" ? "success" : "warning";
	// 头行由 details 重排：正文里的头行只给模型看，TUI 不重复渲染状态。
	// 来源标签与完成消息正文共用 originLabel，转后台的任务不会显示成 bash_bg。
	const headline = details
		? `${theme.fg("toolTitle", theme.bold("bg_job"))} ${theme.fg("muted", details.id)}` +
			theme.fg("dim", ` · ${originLabel({ kind: details.kind, origin: details.origin ?? "start" })} · ${details.label}`) +
			theme.fg(tone, ` — ${details.text}`)
		: theme.fg(tone, head);

	const hint = options.keyHint("app.tools.expand", "to expand");
	const warning = truncationWarning(details?.fullOutputPath, details?.truncation);
	return clickableCard(message, options.expanded, (expanded) =>
		buildCard(theme, headline, shownBody, expanded, hint, warning),
	);
};

/** 卡片本体：折叠只留最后 5 个视觉行；点击与 ctrl+o 都只换这个函数的 `expanded`。 */
function buildCard(
	theme: Theme,
	headline: string,
	body: string,
	expanded: boolean,
	hint: string,
	warning: string | undefined,
): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(headline, 0, 0));
	if (body) {
		box.addChild(new Text("", 0, 0));
		const styled = paintLines(theme, body);
		if (expanded) {
			box.addChild(new Text(styled, 0, 0));
		} else {
			box.addChild(
				new VisualTailPreview({
					text: styled,
					maxLines: COLLAPSED_VISUAL_LINES,
					hint: (hidden) =>
						`${theme.fg("muted", `... (${hidden} earlier line${hidden === 1 ? "" : "s"},`)} ${hint}${theme.fg("muted", ")")}`,
				}),
			);
		}
	}
	if (warning) box.addChild(new Text(theme.fg("warning", warning), 0, 0));
	return box;
}

/** 逐行染色：pi 每行结束会重置样式，多行字符串不能只包一次。 */
function paintLines(theme: Theme, text: string): string {
	return text
		.split("\n")
		.map((line) => theme.fg("muted", line))
		.join("\n");
}
