/**
 * 群管理信息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片；内容在模型上下文里保留完整 XML，TUI 展示合并后的
 * 最新成员表 + 本次合并窗口内的全部变更动作。头行没有箭头，直接写群名、owner 与变更数量。
 * 默认折叠只显示 name（无 name 显示 id），展开显示 `name (id)`。
 * 效果（折叠，2 changes）：
 *
 *   group_management  方案评审 · owner alice · 2 changes
 *   │ + member added  bob — 负责实现
 *   │ ★ owner set  bob
 *   │
 *   │ members  3
 *   │   ★ alice · owner · you — 主持
 *   │   · bob — 负责实现
 *   │   · carol
 *   … 1 more line · ctrl+o
 *
 * 展开：点击卡片或 ctrl+o 显示 `方案评审 (g1a2b3)`、`alice (aaaa)` 等 id，以及完整变更列表、
 * 全部成员 role。quote 栏 `│` 顶格；成员按 owner 优先排序，排头 `★` 标 owner，`· you` 标自己。
 * 头行标签 `toolTitle` 加粗；群名/名字/role muted，owner/you 徽标 accent，次级信息 dim；
 * 变更符号按动作上色（+ success、- error、~ warning、★ accent）；整块铺 `customMessageBg`。
 */

import type { MessageRenderer, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { GroupChange, GroupManagementDetails } from "../agent-groups.ts";
import { clickableCard } from "./click-expand.ts";
import { agentLabel, groupLabel } from "./names.ts";

/** 自定义消息类型。 */
export const GROUP_MANAGEMENT = "pi-herdr-agent:group-management";

const COLLAPSED_LINES = 8;

interface ChangeStyle {
	mark: string;
	tone: ThemeColor;
}

const CHANGE_STYLES: Record<GroupChange["action"], ChangeStyle> = {
	created: { mark: "+", tone: "accent" },
	member_added: { mark: "+", tone: "success" },
	member_removed: { mark: "-", tone: "error" },
	member_left: { mark: "-", tone: "error" },
	role_set: { mark: "~", tone: "warning" },
	role_cleared: { mark: "~", tone: "warning" },
	owner_set: { mark: "★", tone: "accent" },
};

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

/** 一条带 quote 栏 `│` 的行；role 多行时首行接 ` — role`，续行缩进对齐。 */
function pushRoleLines(
	lines: string[],
	theme: Theme,
	head: string,
	role: string | undefined,
	continuationIndent: number,
): void {
	const rail = theme.fg("dim", "│");
	if (!role) {
		lines.push(`${rail} ${head}`);
		return;
	}
	const [first, ...rest] = role.split(/\r?\n/);
	lines.push(`${rail} ${head}${theme.fg("dim", " — ")}${theme.fg("muted", first ?? "")}`);
	for (const line of rest) {
		lines.push(`${rail} ${" ".repeat(continuationIndent)}${theme.fg("muted", line)}`);
	}
}

function changeHead(
	change: GroupChange,
	theme: Theme,
	nameById: Map<string, string | undefined>,
	showId: boolean,
): { head: string; role?: string } {
	const label = (id: string | undefined, name?: string) =>
		theme.fg("muted", id ? agentLabel(id, name ?? nameById.get(id), showId) : "?");
	const style = CHANGE_STYLES[change.action] ?? { mark: "•", tone: "dim" as ThemeColor };
	const mark = theme.fg(style.tone, style.mark);
	const by = label(change.by);
	const target = label(change.id, change.name);
	const verb = (text: string) => `${mark} ${theme.fg("dim", text)}`;
	switch (change.action) {
		case "created": {
			const owner = change.owner
				? `${theme.fg("dim", " · owner ")}${label(change.owner)}`
				: "";
			return {
				head: `${verb("group created by")} ${by}${owner}`,
			};
		}
		case "member_added":
			return { head: `${verb("member added")}  ${target}`, role: change.role };
		case "member_removed":
			return { head: `${verb("member removed")}  ${target}` };
		case "member_left":
			return { head: `${verb("member left")}  ${target}` };
		case "role_set":
			return { head: `${verb("role set")}  ${target}`, role: change.role };
		case "role_cleared":
			return { head: `${verb("role cleared")}  ${target}` };
		case "owner_set":
			return { head: `${verb("owner set")}  ${target}` };
		default:
			return { head: `${mark} ${theme.fg("muted", change.action)}` };
	}
}

/** 渲染器本体。 */
export const groupManagementRenderer: MessageRenderer<GroupManagementDetails> = (message, options, theme) => {
	const details = message.details;
	const hint = options.keyHint("app.tools.expand", "to expand");

	const build = (expanded: boolean) => {
		const gid = details?.groupId ?? "?";
		const changes = details?.changes ?? [];
		const nameById = new Map<string, string | undefined>();
		for (const member of details?.members ?? []) nameById.set(member.id, member.name);
		if (details?.you) nameById.set(details.you.id, details.you.name);
		const suffix = changes.length > 0 ? ` · ${changes.length} change${changes.length === 1 ? "" : "s"}` : "";
		const ownerPart = details?.owner
			? `${theme.fg("dim", " · owner ")}${theme.fg("muted", agentLabel(details.owner, nameById.get(details.owner), expanded))}`
			: "";
		const head =
			`${theme.fg("toolTitle", theme.bold("group_management"))}  ` +
			`${theme.fg("muted", groupLabel(gid, details?.groupName, expanded))}${ownerPart}${theme.fg("dim", suffix)}`;
		const lines: string[] = [];
		if (details && details.you && details.owner) {
			for (const change of changes) {
				const built = changeHead(change, theme, nameById, expanded);
				pushRoleLines(lines, theme, built.head, built.role, 5);
			}
			if (changes.length > 0) lines.push(theme.fg("dim", "│"));

			const youMember = details.you;
			const members = details.members.some((member) => member.id === youMember.id)
				? details.members
				: [
					{
						id: youMember.id,
						...(youMember.name ? { name: youMember.name } : {}),
						...(youMember.role ? { role: youMember.role } : {}),
					},
					...details.members,
				];
			const ownerMember = members.find((member) => member.id === details.owner);
			const ordered = ownerMember
				? [ownerMember, ...members.filter((member) => member.id !== ownerMember.id)]
				: members;
			lines.push(
				`${theme.fg("dim", "│")} ${theme.fg("dim", "members")}  ${theme.fg("muted", String(ordered.length))}`,
			);
			for (const member of ordered) {
				const isOwner = member.id === details.owner;
				const isYou = member.id === youMember.id;
				const mark = theme.fg(isOwner ? "accent" : "dim", isOwner ? "★" : "·");
				const badges =
					`${isOwner ? theme.fg("accent", " · owner") : ""}` +
					`${isYou ? theme.fg("accent", " · you") : ""}`;
				const memberHead = `  ${mark} ${theme.fg("muted", agentLabel(member.id, member.name, expanded))}${badges}`;
				pushRoleLines(lines, theme, memberHead, member.role, 5);
			}
		} else {
			const content = typeof message.content === "string" ? message.content : "";
			for (const line of content ? content.split("\n") : []) lines.push(theme.fg("muted", line));
		}
		return buildCard(theme, head, lines, expanded, hint);
	};

	return clickableCard(message, options.expanded, build);
};
