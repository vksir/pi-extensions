/**
 * 群聊未读消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和 agent_message 卡片同级。默认折叠只显示 name
 * （无 name 显示 id），展开显示 `name (id)`；群名同理。
 * 效果（折叠）：
 *
 *   group_message  ← 方案评审 · 2 new
 *     #12  alice · owner → @bob
 *       先做接口拆分。
 *     #13  bob → @alice
 *       同意，但要补并发保护。
 *   … 2 more lines · ctrl+o
 *
 * 展开：点击卡片或 ctrl+o 显示每条消息的来源、序号、mention 与完整正文，并附群/成员 id，
 * 如 `#12  alice (aaaa) · owner → @bob (bbbb)`。
 * 头行标签 `toolTitle` 加粗，群名/发送方 `agentLabel` 与正文 `muted`，owner 徽标 `accent`，
 * 序号/mention/截断提示 `dim`；整块铺 `customMessageBg`。模型看到的仍是 XML，卡片只是 TUI 视图。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupChatDetails } from "../agent-groups.ts";
import { clickableCard } from "./click-expand.ts";
import { agentLabel, groupLabel } from "./names.ts";

/** 自定义消息类型。 */
export const GROUP_MESSAGE = "pi-herdr-agent:group";

const COLLAPSED_LINES = 6;

function buildCard(theme: Theme, head: string, lines: string[], expanded: boolean, hint: string): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(head, 0, 0));
	if (lines.length === 0) return box;
	const collapsed = !expanded && lines.length > COLLAPSED_LINES;
	const shown = collapsed ? lines.slice(0, COLLAPSED_LINES) : lines;
	box.addChild(new Text(shown.join("\n"), 0, 0));
	if (collapsed) {
		box.addChild(new Text(theme.fg("dim", `… ${lines.length - COLLAPSED_LINES} more lines · ${hint}`), 0, 0));
	}
	return box;
}

/** 渲染器本体。 */
export const groupMessageRenderer: MessageRenderer<GroupChatDetails> = (message, options, theme) => {
	const details = message.details;
	const hint = options.keyHint("app.tools.expand", "to expand");

	const build = (expanded: boolean) => {
		const gid = details?.groupId ?? "?";
		const messages = details?.messages;
		const count = messages?.length ?? 0;
		const suffix = count > 0 ? ` · ${count} new` : "";
		const head =
			`${theme.fg("toolTitle", theme.bold("group_message"))}  ` +
			`${theme.fg("muted", `← ${groupLabel(gid, details?.groupName, expanded)}`)}${theme.fg("dim", suffix)}`;
		const lines: string[] = [];
		if (messages && messages.length > 0) {
			if (details?.truncated && details.truncated.count > 0) {
				lines.push(
					theme.fg("dim", `  … ${details.truncated.count} earlier messages archived at ${details.truncated.path}`),
				);
			}
			const nameById = new Map((details?.members ?? []).map((member) => [member.id, member.name]));
			for (const item of messages) {
				const owner = details?.owner && item.from === details.owner ? theme.fg("accent", " · owner") : "";
				const targets =
					item.mentions.length > 0
						? theme.fg(
								"muted",
								item.mentions
									.map((id) => `@${agentLabel(id, nameById.get(id), expanded)}`)
									.join(", "),
							)
						: theme.fg("dim", "(no mention)");
				lines.push(
					`  ${theme.fg("dim", `#${item.seq}`)}  ${theme.fg("muted", agentLabel(item.from, item.name, expanded))}${owner}${theme.fg("accent", " → ")}${targets}`,
				);
				for (const bodyLine of item.body ? item.body.split("\n") : []) {
					lines.push(theme.fg("muted", `    ${bodyLine}`));
				}
			}
		} else {
			const content = typeof message.content === "string" ? message.content : "";
			for (const line of content ? content.split("\n") : []) {
				lines.push(theme.fg("muted", line));
			}
		}
		return buildCard(theme, head, lines, expanded, hint);
	};

	return clickableCard(message, options.expanded, build);
};
