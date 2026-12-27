/**
 * 群聊未读消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和 agent_message 卡片同级。
 * 头行不显示群名，突出「谁发消息 / 谁 @ 了自己」；正文每行按 `#seq 发送方 → 目标` 展示方向；
 * 全员停止的 idle 通知合并成卡片末尾一条，不再单独发 group_notice。
 * 默认折叠只显示 name（无 name 显示 id），展开显示 `name (id)`。
 * 效果（折叠，群主 idle 合并卡）：
 *
 *   group_message  stop  lao-zhang, xiao-li · 2 new
 *     #2  lao-zhang → (no mention)
 *       这条线我觉得不是"好不好划"的问题……
 *
 *     #12  xiao-li → @you
 *       同意，补一个边界。
 *   … 2 more lines · ctrl+o
 *
 *     #!  All group members have stopped. No member is mentioned.
 *
 * 触发卡（有人 @ 自己）头行是 `group_message  mention  alice → @you · 1 new`，正文对应
 * `#5  alice → @you`。展开：点击卡片或 ctrl+o 显示 id，如 `alice (aaaa) → @you`。
 * `#seq` 与 `#!` 特殊标记加粗；两两消息之间空一行。
 * 头行标签 `toolTitle` 加粗，发送方/正文 `muted`，owner 徽标与 `→ @you` `accent`，
 * 序号 / `(no mention)` / 截断 / notice 行 `dim`；整块铺 `customMessageBg`。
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
		if (lines.length > 0) box.addChild(new Text("", 0, 0));
		box.addChild(new Text(noticeLine, 0, 0));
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
		if (others.length > 0) summaryParts.push(others.map(senderText).join(", "));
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
				`  ${theme.bold(theme.fg("accent", `#${item.seq}`))}  ${senderText(item.from)}${owner}${theme.fg("accent", " → ")}${targets}`,
			);
			for (const bodyLine of item.body ? item.body.split("\n") : []) {
				lines.push(theme.fg("muted", `    ${bodyLine}`));
			}
			if (index < messages.length - 1) lines.push("");
		});
		if (lines.length === 0) {
			const content = typeof message.content === "string" ? message.content : "";
			for (const line of content ? content.split("\n") : []) {
				lines.push(theme.fg("muted", line));
			}
		}
		const noticeLine =
			details?.notice === "idle"
				? `${theme.bold(theme.fg("accent", "#!"))}  ${theme.fg("dim", "All group members have stopped. No member is mentioned.")}`
				: undefined;
		return buildCard(theme, head, lines, noticeLine, expanded, hint);
	};

	return clickableCard(message, options.expanded, build);
};
