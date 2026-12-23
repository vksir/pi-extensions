/**
 * 群聊未读消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和 agent_message 卡片同级。
 * 效果（折叠）：
 *
 *   group_message  ← g1a2b3
 *   <group_messages group="g1a2b3">
 *   <group_message seq="12" from="bbbb" name="writer">
 *   … 4 more lines · ctrl+o
 *
 * 展开：点击卡片或 ctrl+o 显示完整内容。整块铺 `customMessageBg`；
 * 头行标签 `toolTitle` 加粗，`← gid` 用 `muted`，正文 `muted`。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupChatDetails } from "../agent-groups.ts";
import { clickableCard } from "./click-expand.ts";

/** 自定义消息类型。 */
export const GROUP_MESSAGE = "pi-herdr-agent:group";

const COLLAPSED_LINES = 4;

function buildCard(theme: Theme, head: string, body: string[], expanded: boolean, hint: string): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(head, 0, 0));
	if (body.length === 0) return box;
	const collapsed = !expanded && body.length > COLLAPSED_LINES;
	const shown = collapsed ? body.slice(0, COLLAPSED_LINES) : body;
	box.addChild(new Text(shown.map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
	if (collapsed) {
		box.addChild(new Text(theme.fg("dim", `… ${body.length - COLLAPSED_LINES} more lines · ${hint}`), 0, 0));
	}
	return box;
}

/** 渲染器本体。 */
export const groupMessageRenderer: MessageRenderer<GroupChatDetails> = (message, options, theme) => {
	const details = message.details;
	const gid = details?.groupId ?? "?";
	const head = `${theme.fg("toolTitle", theme.bold("group_message"))}  ${theme.fg("muted", `← ${gid}`)}`;
	const content = typeof message.content === "string" ? message.content : "";
	const lines = content ? content.split("\n") : [];
	const hint = options.keyHint("app.tools.expand", "to expand");
	return clickableCard(message, options.expanded, (expanded) => buildCard(theme, head, lines, expanded, hint));
};
