/**
 * 群通知卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，用于被移出群、群解散、全员停止通知。
 * 效果：
 *
 *   group_notice  ← g1a2b3 · removed
 *   You were removed from this group.
 *
 * 不折叠；整块铺 `customMessageBg`，头行标签 `toolTitle` 加粗，kind 与正文 `muted`。
 */

import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupNoticeDetails } from "../agent-groups.ts";

/** 自定义消息类型。 */
export const GROUP_NOTICE = "pi-herdr-agent:group-notice";

/** 渲染器本体。 */
export const groupNoticeRenderer: MessageRenderer<GroupNoticeDetails> = (message, _options, theme) => {
	const details = message.details;
	const gid = details?.groupId ?? "?";
	const kind = details?.kind ?? "notice";
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	const label = theme.fg("toolTitle", theme.bold("group_notice"));
	box.addChild(new Text(`${label}  ${theme.fg("muted", `← ${gid}`)}${theme.fg("dim", ` · ${kind}`)}`, 0, 0));
	const content = typeof message.content === "string" ? message.content : "";
	if (content) {
		box.addChild(new Text(content.split("\n").map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
	}
	return box;
};
