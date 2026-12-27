/**
 * TUI 里的 agent / 群标签。
 *
 * 展示位置：所有出现 agent 名字或群名的 TUI 文本（消息卡片头行、工具调用行、`/agent list` 树、
 * 结果行、群管理/群消息卡片、`/group` 输出）。默认名称（等于 id、空、pi 默认标题 `π - ...`、
 * 根兜底 `(root)`）不显示，只显示 id。
 *
 * 折叠/展开规则（群聊 TUI 统一）：默认折叠只显示 name（没有 name 就显示 id）；展开时
 * 显示 `name (id)`（没有 name 时仍只显示 id）。`/group` 这类无折叠的人工输出默认传 showId=true。
 *
 * 效果：
 *
 *   折叠：reviewer            展开：reviewer (a7k2)
 *   无名称：a7k2             无名称：a7k2
 *   群折叠：方案评审          群展开：方案评审 (g1a2b3)
 */
export function meaningfulAgentName(id: string, name?: string): string | undefined {
	const trimmed = name?.trim();
	if (!trimmed || trimmed === id) return undefined;
	if (trimmed.startsWith("π - ") || trimmed === "(root)") return undefined;
	return trimmed;
}

export function agentLabel(id: string, name?: string, showId = true): string {
	const meaningful = meaningfulAgentName(id, name);
	if (!meaningful) return id;
	return showId ? `${meaningful} (${id})` : meaningful;
}

/** 群标签：TUI 可展示群名，未命名时只显示群 id；折叠时省略 id，展开时附 id。 */
export function groupLabel(id: string, name?: string, showId = true): string {
	const trimmed = name?.trim();
	if (!trimmed) return id;
	return showId ? `${trimmed} (${id})` : trimmed;
}
