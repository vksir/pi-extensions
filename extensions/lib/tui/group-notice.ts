/**
 * 群通知卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，用于被移出群、群解散、全员停止通知。
 * 效果（折叠）：
 *
 *   group_notice  方案评审 · removed
 *   All members have stopped. No one is mentioned.
 *
 * 展开（ctrl+o）时群名附 id：`方案评审 (g1a2b3)`。不折叠；整块铺 `customMessageBg`，
 * 头行标签 `toolTitle` 加粗，群名/kind 与正文 `muted`/`dim`。头行不用箭头（没有人看的方向）。
 * 只用于 removed / disbanded；idle 通知合并进 group_message 卡片末尾。
 */

import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupNoticeDetails } from "../agent-groups.ts";
import { groupLabel } from "./names.ts";

/** 自定义消息类型。 */
export const GROUP_NOTICE = "pi-herdr-agent:group-notice";

/** 渲染器本体。 */
export const groupNoticeRenderer: MessageRenderer<GroupNoticeDetails> = (message, options, theme) => {
	const details = message.details;
	const gid = details?.groupId ?? "?";
	const kind = details?.kind ?? "notice";
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	const label = theme.fg("toolTitle", theme.bold("group_notice"));
	box.addChild(
		new Text(
			`${label}  ${theme.fg("muted", groupLabel(gid, details?.groupName, Boolean(options.expanded)))}${theme.fg("dim", ` · ${kind}`)}`,
			0,
			0,
		),
	);
	const body =
		details?.kind === "removed"
			? "You were removed from this group."
			: details?.kind === "disbanded"
				? "The group owner stopped and the group was deleted."
				: details?.kind === "idle"
					? "All group members have stopped. No member is mentioned."
					: typeof message.content === "string"
						? message.content
						: "";
	if (body) {
		box.addChild(new Text(body.split("\n").map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
	}
	return box;
};
