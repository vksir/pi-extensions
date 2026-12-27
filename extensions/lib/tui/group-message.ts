/**
 * 群聊未读消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和 agent_message 卡片同级。
 * 头行不显示群名，突出触发来源（`mention` / `stopped`）、消息发送方与 `→ @you`；
 * 正文采用「引用栏式」：`#seq` 顶格加粗，正文每行带 `│` 轨道，正文内空行保留为 `│`，
 * 两条消息之间用真正的空行分隔；idle 通知以 `#!` 特殊标记顶格合并在卡片末尾。
 * 折叠只显示 name（无 name 显示 id），展开显示 `name (id)`。
 * 效果（折叠，群主 stopped 合并卡）：
 *
 *   group_message  stopped  from chat-b, chat-a · 2 new
 *   #2  chat-b → (no mention)
 *     │ 我会睡到自然醒……
 *     │
 *     │ - 上午：菜市场
 *     │ - 下午：公园长椅看书
 *
 *   #3  chat-a → (no mention)
 *     │ 那必须是「睡到自然醒 + 出门瞎逛」的一天……
 *   … 3 more lines · ctrl+o
 *
 *   #!  All group members have stopped. No member is mentioned.
 *
 * 只有 stopped 通知、没有消息时：
 *
 *   group_message  stopped
 *   #!  All group members have stopped. No member is mentioned.
 *
 * 触发卡（有人 @ 自己）头行是 `group_message  mention  alice → @you · 1 new`，正文对应
 * `#5  alice → @you`。展开：点击卡片或 ctrl+o 显示 id，如 `alice (aaaa) → @you`。
 * 头行标签 `toolTitle` 加粗，来源/箭头/`@you`/owner/`#seq`/`#!` `accent`，
 * 发送方、正文、`│` 轨道与 notice 正文 `muted`/`dim`；整块铺 `customMessageBg`。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupChatDetails } from "../agent-groups.ts";
import { clickableCard } from "./click-expand.ts";
import { agentLabel } from "./names.ts";

/** 自定义消息类型。 */
export const GROUP_MESSAGE = "pi-herdr-agent:group";

const COLLAPSED_LINES = 6;

function buildCard(
	theme: Theme,
	head: string,
	lines: string[],
	noticeLine: string | undefined,
	expanded: boolean,
	hint: string,
): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(head, 0, 0));
	if (lines.length > 0) {
		const collapsed = !expanded && lines.length > COLLAPSED_LINES;
		const shown = collapsed ? lines.slice(0, COLLAPSED_LINES) : lines;
		box.addChild(new Text(shown.join("\n"), 0, 0));
		if (collapsed) {
			box.addChild(new Text(theme.fg("dim", `… ${lines.length - COLLAPSED_LINES} more lines · ${hint}`), 0, 0));
		}
	}
	if (noticeLine) {
		box.addChild(new Text(lines.length > 0 ? `\n${noticeLine}` : noticeLine, 0, 0));
	}
	return box;
}

/** 渲染器本体。 */
export const groupMessageRenderer: MessageRenderer<GroupChatDetails> = (message, options, theme) => {
	const details = message.details;
	const hint = options.keyHint("app.tools.expand", "to expand");

	const build = (expanded: boolean) => {
		const messages = details?.messages ?? [];
		const count = messages.length;
		const selfId = details?.you?.id;
		const nameById = new Map<string, string | undefined>();
		for (const member of details?.members ?? []) nameById.set(member.id, member.name);
		for (const item of messages) if (item.name) nameById.set(item.from, item.name);
		if (details?.you) nameById.set(details.you.id, details.you.name);

		const senderIds: string[] = [];
		const mentionerIds = new Set<string>();
		for (const item of messages) {
			if (!senderIds.includes(item.from)) senderIds.push(item.from);
			if (selfId && item.mentions.includes(selfId)) mentionerIds.add(item.from);
		}
		const senderText = (id: string) =>
			theme.fg("muted", agentLabel(id, nameById.get(id), expanded));
		const mentioners = senderIds.filter((id) => mentionerIds.has(id));
		const others = senderIds.filter((id) => !mentionerIds.has(id));
		const summaryParts: string[] = [];
		if (mentioners.length > 0) {
			summaryParts.push(
				`${mentioners.map(senderText).join(", ")}${theme.fg("accent", " → @you")}`,
			);
		}
		if (others.length > 0) {
			const othersText = others.map(senderText).join(", ");
			summaryParts.push(mentioners.length > 0 ? othersText : `from ${othersText}`);
		}
		const summary = summaryParts.length > 0 ? `  ${summaryParts.join(theme.fg("dim", " · "))}` : "";
		const source = details?.source ? `  ${theme.fg("accent", details.source)}` : "";
		const suffix = count > 0 ? ` · ${count} new` : "";
		const head =
			`${theme.fg("toolTitle", theme.bold("group_message"))}` +
			`${source}${summary}${theme.fg("dim", suffix)}`;

		const lines: string[] = [];
		if (details?.truncated && details.truncated.count > 0) {
			lines.push(
				theme.fg("dim", `  … ${details.truncated.count} earlier messages archived at ${details.truncated.path}`),
			);
		}
		messages.forEach((item, index) => {
			const owner = details?.owner && item.from === details.owner ? theme.fg("accent", " · owner") : "";
			const targets =
				item.mentions.length > 0
					? item.mentions
							.map((id) =>
								id === selfId
									? theme.fg("accent", "@you")
									: theme.fg("muted", `@${agentLabel(id, nameById.get(id), expanded)}`),
							)
							.join(theme.fg("dim", ", "))
					: theme.fg("dim", "(no mention)");
			lines.push(
				`${theme.bold(theme.fg("accent", `#${item.seq}`))}  ${senderText(item.from)}${owner}${theme.fg("accent", " → ")}${targets}`,
			);
			for (const bodyLine of item.body ? item.body.split(/\r?\n/) : []) {
				lines.push(
					bodyLine
						? `${theme.fg("dim", "  │")} ${theme.fg("muted", bodyLine)}`
						: theme.fg("dim", "  │"),
				);
			}
			if (index < messages.length - 1) lines.push("");
		});
		const noticeLine =
			details?.notice === "idle"
				? `${theme.bold(theme.fg("accent", "#!"))}  ${theme.fg("muted", "All group members have stopped. No member is mentioned.")}`
				: undefined;
		return buildCard(theme, head, lines, noticeLine, expanded, hint);
	};

	return clickableCard(message, options.expanded, build);
};
