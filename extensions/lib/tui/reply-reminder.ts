/**
 * 收工前催回信的提醒卡片 —— transcript 里的自定义消息（`agent_before_settle` 的
 * `custom_message` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和工具结果同级；不是用户输入行。
 * 效果：
 *
 *   reply_reminder  ↻ still owes a reply
 *   You still owe a reply to asker (aaaa). Use agent_ops send with type="reply" now.
 *
 * 颜色与 agent_message 卡片一致：`reply_reminder` 用 `toolTitle` 加粗，头行的
 * `↻ still owes a reply` 与正文都用 `muted`（对应 agent_message 的 `← 名字 (id)`），
 * 整块铺 `customMessageBg`。提醒只有一两行，不折叠；窄终端由 `Text` 折行。
 */

import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

/** 提醒消息的 customType；`agent_before_settle` 注入时用它。 */
export const REPLY_REMINDER = "agent-reply-reminder";

/** 渲染器本体；扩展用 `pi.registerMessageRenderer(REPLY_REMINDER, replyReminderRenderer)` 挂上。 */
export const replyReminderRenderer: MessageRenderer = (message, _options, theme) => {
	const body =
		typeof message.content === "string"
			? message.content
			: message.content
					.map((part) => (part.type === "text" ? part.text : "[image]"))
					.join("\n");

	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	const label = theme.fg("toolTitle", theme.bold("reply_reminder"));
	const head = `${label}  ${theme.fg("muted", "↻ still owes a reply")}`;
	box.addChild(new Text(head, 0, 0));
	if (body) {
		const lines = body.split("\n").map((line) => theme.fg("muted", line));
		box.addChild(new Text(lines.join("\n"), 0, 0));
	}
	return box;
};
