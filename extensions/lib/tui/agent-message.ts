/**
 * agent 消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和工具结果同级；不是用户输入行，也不跟 human 打字混在一起。
 * 效果（折叠）：
 *
 *   agent_message  ← reviewer (a7k2) · reply
 *   line01
 *   line02
 *   line03
 *   line04
 *   … 6 more lines · ctrl+o
 *
 * 展开：左键点卡片或 ctrl+o 都行，和工具块（`agent_ops send`）一致 —— 点击只翻本张卡片，
 * ctrl+o 走全局开关、覆盖所有卡片。鼠标事件只在全屏（alt-screen）模式有。
 * 展开后显示全文。统一风格：紫底白字 —— `agent_message` 加粗 + `toolTitle`（默认白）；
 * `← name (id)` 与正文都是灰色（`muted`，不加粗），`· type` 用 `dim`。
 * 正文顶格，不缩进。模型看到的仍是完整 XML，卡片只是 TUI 视图。
 *
 * 点击是扩展补的：pi 只给工具块包 `MouseRegion`，自定义消息卡片没有；统一走 `click-expand.ts`
 * （见 `docs/tui.md`「鼠标点击展开」一节，pi 上游补上后按那里的步骤删掉这层）。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { AgentMessageType } from "../agent-protocol.ts";
import { clickableCard } from "./click-expand.ts";

/** 自定义消息类型；会话文件里的 customType 也是它。 */
export const AGENT_MESSAGE = "pi-herdr-agent";

/** 卡片头行显示的标签；催回信卡片（`reply-reminder.ts`）共用它，两处标签不会走散。 */
export const AGENT_MESSAGE_LABEL = "agent_message";

/** 折叠时最多显示几行正文。 */
export const COLLAPSED_LINES = 4;

export interface AgentMessageDetails {
	from: string;
	name?: string;
	type: AgentMessageType;
	body: string;
}

/** 头行 + 正文；折叠时只留 `COLLAPSED_LINES` 行，末尾补一行提示。 */
function buildCard(theme: Theme, head: string, body: string[], expanded: boolean, hint: string): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(head, 0, 0));
	if (body.length === 0) return box;

	const collapsed = !expanded && body.length > COLLAPSED_LINES;
	const shown = collapsed ? body.slice(0, COLLAPSED_LINES) : body;
	box.addChild(new Text(shown.map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
	if (collapsed) {
		box.addChild(
			new Text(theme.fg("dim", `… ${body.length - COLLAPSED_LINES} more lines · ${hint}`), 0, 0),
		);
	}
	return box;
}

/** 渲染器本体；扩展用 `pi.registerMessageRenderer(AGENT_MESSAGE, agentMessageRenderer)` 挂上。 */
export const agentMessageRenderer: MessageRenderer<AgentMessageDetails> = (message, options, theme) => {
	const details = message.details;
	const body = details?.body ?? (typeof message.content === "string" ? message.content : "");
	const from = details?.from ?? "?";
	const who = details?.name ? `${details.name} (${from})` : from;
	const kind = details?.type ?? "ask";

	const label = theme.fg("toolTitle", theme.bold(AGENT_MESSAGE_LABEL));
	const head = `${label}  ${theme.fg("muted", `← ${who}`)}${theme.fg("dim", ` · ${kind}`)}`;
	const bodyLines = body ? body.split("\n") : [];
	const hint = options.keyHint("app.tools.expand", "to expand");

	return clickableCard(message, options.expanded, (expanded) => buildCard(theme, head, bodyLines, expanded, hint));
};
