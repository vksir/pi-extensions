/**
 * `group_ops` 的工具调用行 —— transcript 里的 tool call 区域。
 *
 * 展示位置：工具调用那一块的头（调用行）。
 * 效果：
 *
 *   group_ops create
 *   group_ops add g1a2b3 bbbb
 *   group_ops role g1a2b3 bbbb
 *   group_ops send g1a2b3 @bbbb
 *   hello everyone
 *   … (1 more line, ctrl+o to expand)
 *
 * 头行：工具名 `group_ops` 白色加粗，动作与目标 `muted`；role / send 正文 `muted` 折叠预览。
 */

import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { previewArg } from "./agent-ops.ts";

export interface GroupOpsCallArgs {
	action?: string;
	group?: string;
	name?: string;
	id?: string;
	role?: string;
	message?: string;
	mentions?: string[];
}

/** 渲染 group_ops 的调用行。 */
export function createGroupOpsRenderCall(): NonNullable<ToolRenderers["renderCall"]> {
	return (raw, theme: Theme, context) => {
		const args = raw as unknown as GroupOpsCallArgs;
		const verb = `${theme.fg("toolTitle", theme.bold("group_ops"))} ${theme.fg("muted", args.action ?? "")}`;
		const parts: string[] = [];
		if (args.group) parts.push(args.group);
		if (args.id) parts.push(args.id);
		if (args.action === "create" && args.name) parts.push(args.name);
		if (args.action === "send" && args.mentions && args.mentions.length > 0) {
			parts.push(args.mentions.map((id) => `@${id}`).join(" "));
		}
		const target = parts.length > 0 ? ` ${theme.fg("muted", parts.join(" "))}` : "";
		const head = `${verb}${target}`;
		const preview = args.action === "send" ? args.message : args.action === "role" ? args.role : undefined;
		if (!preview) return new Text(head, 0, 0);
		const hint = context.keyHint("app.tools.expand", "to expand");
		return new Text(`${head}\n${theme.fg("muted", previewArg(preview, context.expanded, theme, hint))}`, 0, 0);
	};
}
