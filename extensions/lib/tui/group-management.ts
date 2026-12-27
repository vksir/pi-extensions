/**
 * 群管理信息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片；内容在模型上下文里保留完整 XML，TUI 展示合并后的
 * 最新成员表 + 本次合并窗口内的全部变更动作。头行没有箭头。默认折叠只显示 name（无 name 显示 id），
 * 展开显示 `name (id)`。
 * 效果（折叠）：
 *
 *   group_management  方案评审 · 2 changes
 *     owner: alice
 *     + member added: bob — 负责实现
 *     ★ owner set: bob
 *     you: alice — 主持
 *     members:
 *       - alice · owner — 主持
 *       - bob — 负责实现
 *   … 2 more lines · ctrl+o
 *
 * 展开：点击卡片或 ctrl+o 同时显示 `方案评审 (g1a2b3)`、`alice (aaaa)` 等 id，以及完整变更列表、
 * you 与全部成员 role。整块铺 `customMessageBg`。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupChange, GroupManagementDetails } from "../agent-groups.ts";
import { clickableCard } from "./click-expand.ts";
import { agentLabel, groupLabel } from "./names.ts";

/** 自定义消息类型。 */
export const GROUP_MANAGEMENT = "pi-herdr-agent:group-management";

const COLLAPSED_LINES = 8;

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

function pushRoleLines(lines: string[], theme: Theme, prefix: string, role: string | undefined, indent: number): void {
	if (!role) {
		lines.push(theme.fg("muted", prefix));
		return;
	}
	const roleLines = role.split("\n");
	lines.push(theme.fg("muted", `${prefix} — ${roleLines[0] ?? ""}`));
	for (const continuation of roleLines.slice(1)) {
		lines.push(theme.fg("muted", `${" ".repeat(indent)}${continuation}`));
	}
}

function changeLabel(change: GroupChange, nameById: Map<string, string | undefined>, showId: boolean): string {
	const label = (id: string | undefined, name?: string) =>
		id ? agentLabel(id, name ?? nameById.get(id), showId) : "?";
	const by = label(change.by);
	const target = label(change.id, change.name);
	switch (change.action) {
		case "created":
			return `+ group created by ${by}${change.owner ? ` · owner ${label(change.owner)}` : ""}`;
		case "member_added":
			return `+ member added: ${target}`;
		case "member_removed":
			return `- member removed: ${target}`;
		case "member_left":
			return `- member left: ${target}`;
		case "role_set":
			return `~ role set: ${target}`;
		case "role_cleared":
			return `~ role cleared: ${target}`;
		case "owner_set":
			return `★ owner set: ${target}`;
		default:
			return change.action;
	}
}

/** 渲染器本体。 */
export const groupManagementRenderer: MessageRenderer<GroupManagementDetails> = (message, options, theme) => {
	const details = message.details;
	const hint = options.keyHint("app.tools.expand", "to expand");

	const build = (expanded: boolean) => {
		const gid = details?.groupId ?? "?";
		const changes = details?.changes ?? [];
		const suffix = changes.length > 0 ? ` · ${changes.length} change${changes.length === 1 ? "" : "s"}` : "";
		const head =
			`${theme.fg("toolTitle", theme.bold("group_management"))}  ` +
			`${theme.fg("muted", groupLabel(gid, details?.groupName, expanded))}${theme.fg("dim", suffix)}`;
		const lines: string[] = [];
		if (details && details.you && details.owner) {
			const nameById = new Map(details.members.map((member) => [member.id, member.name]));
			nameById.set(details.you.id, details.you.name);
			const ownerLabel = agentLabel(details.owner, nameById.get(details.owner), expanded);
			lines.push(theme.fg("muted", `  owner: ${ownerLabel}`));
			if (changes.length > 0) {
				for (const change of changes) {
					const label = changeLabel(change, nameById, expanded);
					if (change.action === "role_set" && change.role) {
						pushRoleLines(lines, theme, `  ${label}`, change.role, 6);
					} else if (change.action === "member_added" && change.role) {
						pushRoleLines(lines, theme, `  ${label}`, change.role, 6);
					} else {
						lines.push(theme.fg("muted", `  ${label}`));
					}
				}
			}
			if (details.you) {
				const ownerMark = details.you.id === details.owner ? " · owner" : "";
				pushRoleLines(
					lines,
					theme,
					`  you: ${agentLabel(details.you.id, details.you.name, expanded)}${ownerMark}`,
					details.you.role,
					6,
				);
			}
			lines.push(theme.fg("muted", "  members:"));
			for (const member of details.members) {
				const ownerMark = member.id === details.owner ? " · owner" : "";
				pushRoleLines(
					lines,
					theme,
					`    - ${agentLabel(member.id, member.name, expanded)}${ownerMark}`,
					member.role,
					8,
				);
			}
		} else {
			const content = typeof message.content === "string" ? message.content : "";
			for (const line of content ? content.split("\n") : []) lines.push(theme.fg("muted", line));
		}
		return buildCard(theme, head, lines, expanded, hint);
	};

	return clickableCard(message, options.expanded, build);
};
