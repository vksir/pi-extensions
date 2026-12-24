/**
 * `group_ops` 的工具调用行 —— transcript 里的 tool call 区域。
 *
 * 展示位置：工具调用那一块的头（调用行）。
 * 效果：
 *
 *   group_ops create 方案评审
 *   group_ops add 方案评审 (g1a2b3) bbbb
 *   group_ops role 方案评审 (g1a2b3) bbbb
 *   group_ops send 方案评审 (g1a2b3) @bbbb
 *   hello everyone
 *   … (1 more line, ctrl+o to expand)
 *
 * 头行：工具名 `group_ops` 白色加粗，动作与目标 `muted`（群目标显示 `群名 (gid)`，未知时只显示 gid）；
 * role / send 正文 `muted` 折叠预览。`group_ops send` 成功的结果行不显示（调用行已列出 mentions 与正文），
 * 出错仍用 `error` 显示结果文本；其余动作结果行用 `muted`。
 */

import type { AgentToolResult, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { previewArg } from "./agent-ops.ts";
import { groupLabel } from "./names.ts";

export interface GroupOpsResultDetails {
	action?: string;
	error?: string;
	id?: string;
	group?: string;
	triggered?: string[];
}

function resultText(result: AgentToolResult<unknown>): string {
	const block = result.content?.[0];
	return block && block.type === "text" ? block.text : "";
}

export interface GroupOpsCallArgs {
	action?: string;
	group?: string;
	name?: string;
	id?: string;
	role?: string;
	message?: string;
	mentions?: string[];
}

/** 渲染 group_ops 的调用行；`resolveGroupName` 查本地缓存显示 `群名 (gid)`。 */
export function createGroupOpsRenderCall(
	resolveGroupName: (id: string) => string | undefined = () => undefined,
): NonNullable<ToolRenderers["renderCall"]> {
	return (raw, theme: Theme, context) => {
		const args = raw as unknown as GroupOpsCallArgs;
		const verb = `${theme.fg("toolTitle", theme.bold("group_ops"))} ${theme.fg("muted", args.action ?? "")}`;
		const parts: string[] = [];
		if (args.group) parts.push(groupLabel(args.group, resolveGroupName(args.group)));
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

/** `group_ops` 的结果行：send 成功时隐藏（调用行已有 mentions/正文），错误仍显示。 */
export const groupOpsResultRenderer: NonNullable<ToolRenderers["renderResult"]> = (
	result,
	_options,
	theme,
	context,
) => {
	const details = result.details as GroupOpsResultDetails | undefined;
	if (context.isError || details?.error) {
		return new Text(theme.fg("error", resultText(result)), 0, 0);
	}
	if (details?.action === "send") return new Container();
	return new Text(theme.fg("muted", resultText(result)), 0, 0);
};
