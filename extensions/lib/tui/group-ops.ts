/**
 * `group_ops` 的工具调用行 —— transcript 里的 tool call 区域。
 *
 * 展示位置：工具调用那一块的头（调用行）。
 * 效果（折叠）：
 *
 *   group_ops create 方案评审
 *   group_ops add thinker · 方案评审
 *   group_ops role thinker · 方案评审
 *   group_ops send [@thinker @skeptic] · 方案评审
 *   hello everyone
 *   … (1 more line, ctrl+o to expand)
 *
 * 展开（ctrl+o）后代理与群都附 id：
 *
 *   group_ops send [@thinker (10d219) @skeptic (e8033d)] · 方案评审 (ga18b8)
 *
 * 头行：工具名 `group_ops` 白色加粗，动作与目标 `muted`；send 先用 `[...]` 把要发给谁
 * （mentions）包成一组放在前面，群聊作为次级目标放在后面用 `dim`，不是主视觉。折叠只显示 name（无 name 显示 id），
 * 展开显示 `name (id)`。role / send 正文 `muted` 折叠预览。`group_ops send` 成功的结果行不显示
 * （调用行已列出 mentions 与正文），出错仍用 `error` 显示结果文本；其余动作结果行用 `muted`。
 */

import type { AgentToolResult, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { previewArg } from "./agent-ops.ts";
import { agentLabel, groupLabel } from "./names.ts";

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

/**
 * 渲染 group_ops 的调用行；`resolveGroupName` / `resolveName` 查本地缓存显示可读名称。
 * mentions / id 与群目标按 `context.expanded` 决定折叠只显示 name、展开附 id。
 */
export function createGroupOpsRenderCall(
	resolveGroupName: (id: string) => string | undefined = () => undefined,
	resolveName: (id: string) => string | undefined = () => undefined,
): NonNullable<ToolRenderers["renderCall"]> {
	return (raw, theme: Theme, context) => {
		const args = raw as unknown as GroupOpsCallArgs;
		const showId = Boolean(context.expanded);
		const verb = `${theme.fg("toolTitle", theme.bold("group_ops"))} ${theme.fg("muted", args.action ?? "")}`;
		const group = args.group
			? groupLabel(args.group, resolveGroupName(args.group), showId)
			: undefined;
		const groupSuffix = group ? ` ${theme.fg("dim", `· ${group}`)}` : "";

		const agentText = (id: string) => agentLabel(id, resolveName(id), showId);
		let primary: string | undefined;
		if (args.action === "send") {
			const mentions = args.mentions ?? [];
			if (mentions.length > 0) {
				primary = `[${mentions.map((id) => `@${agentText(id)}`).join(" ")}]`;
			}
		} else if (args.action === "create") {
			primary = args.name;
		} else if (args.id) {
			primary = agentText(args.id);
		} else if (args.action === "add" && args.name) {
			primary = args.name;
		} else if (args.action === "show" || args.action === "delete") {
			primary = group;
		}

		const head = primary
			? `${verb} ${theme.fg("muted", primary)}${args.action === "show" || args.action === "delete" ? "" : groupSuffix}`
			: group && args.action !== "list"
				? `${verb} ${theme.fg("dim", group)}`
				: verb;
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
