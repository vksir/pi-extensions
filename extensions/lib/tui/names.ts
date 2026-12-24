/**
 * TUI 里的 agent 标签：`name (id)`。
 *
 * 展示位置：所有出现 agent 名字的 TUI 文本（消息卡片头行、工具调用行、`/agent list` 树、
 * 结果行、群管理/群消息卡片、`/group` 输出）。统一成这一个格式，避免一半 `name · id`、一半只有 id。
 * 默认名称（等于 id、空、pi 默认标题 `π - ...`、根兜底 `(root)`）不显示，只显示 id。
 *
 * 效果：
 *
 *   reviewer (a7k2)
 *   a7k2                 ← 没给名字、默认名称，或名字就等于 id
 */
export function meaningfulAgentName(id: string, name?: string): string | undefined {
	const trimmed = name?.trim();
	if (!trimmed || trimmed === id) return undefined;
	if (trimmed.startsWith("π - ") || trimmed === "(root)") return undefined;
	return trimmed;
}

export function agentLabel(id: string, name?: string): string {
	const meaningful = meaningfulAgentName(id, name);
	return meaningful ? `${meaningful} (${id})` : id;
}

/** 群标签：TUI 可展示群名，未命名时只显示群 id。 */
export function groupLabel(id: string, name?: string): string {
	const trimmed = name?.trim();
	return trimmed ? `${trimmed} (${id})` : id;
}
