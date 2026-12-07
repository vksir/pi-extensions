/**
 * agent 消息卡片 —— transcript 里的自定义消息（`pi.sendMessage` + `registerMessageRenderer`）。
 *
 * 展示位置：对话流里一张独立的卡片，和工具结果同级；不是用户输入行，也不跟 human 打字混在一起。
 * 效果（折叠）：
 *
 *   agent_message  ← reviewer (a7k2) · reply
 *   line01
 *   line02
 *   line03
 *   line04
 *   … 6 more lines · ctrl+o
 *
 * 展开：左键点卡片或 ctrl+o 都行，和工具块（`agent_ops send`）一致 —— 点击只翻本张卡片，
 * ctrl+o 走全局开关、覆盖所有卡片。鼠标事件只在全屏（alt-screen）模式有。
 * 展开后显示全文。统一风格：紫底白字 —— `agent_message` 加粗 + `toolTitle`（默认白）；
 * `← name (id)` 与正文都是灰色（`muted`，不加粗），`· type` 用 `dim`。
 * 正文顶格，不缩进。模型看到的仍是完整 XML，卡片只是 TUI 视图。
 *
 * 点击是扩展自己补的：pi 只给工具块包 `MouseRegion`，自定义消息卡片没有（见 `docs/tui.md`
 * 「鼠标点击展开」一节，pi 上游补上后按那里的步骤删掉这层）。
 */

import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, MouseRegion, Text, type Component } from "@earendil-works/pi-tui";
import type { AgentMessageType } from "../agent-protocol.ts";

/** 自定义消息类型；会话文件里的 customType 也是它。 */
export const AGENT_MESSAGE = "pi-herdr-agent";

/** 卡片头行显示的标签；催回信卡片（`reply-reminder.ts`）共用它，两处标签不会走散。 */
export const AGENT_MESSAGE_LABEL = "agent_message";

/** 折叠时最多显示几行正文。 */
export const COLLAPSED_LINES = 4;

export interface AgentMessageDetails {
	from: string;
	name?: string;
	type: AgentMessageType;
	body: string;
}

/** 一张卡片的展开状态；键是 `CustomMessage` 对象，卡片重建（ctrl+o / 主题切换）后还在。 */
interface CardExpansion {
	expanded: boolean;
	/** 上次见到的全局开关（`options.expanded`），用来判断 ctrl+o 有没有动过。 */
	lastGlobal: boolean;
}

const expansions = new WeakMap<object, CardExpansion>();

/**
 * 取本张卡片的状态，并把全局开关的变化同步进来 —— 等价于 pi 对工具块调 `setExpanded()`：
 * ctrl+o 覆盖每一块，点击只改自己。
 */
function syncExpansion(message: object, globalExpanded: boolean): CardExpansion {
	const state = expansions.get(message);
	if (!state) {
		const created = { expanded: globalExpanded, lastGlobal: globalExpanded };
		expansions.set(message, created);
		return created;
	}
	if (state.lastGlobal !== globalExpanded) {
		state.expanded = globalExpanded;
		state.lastGlobal = globalExpanded;
	}
	return state;
}

/** 卡片本体：状态变了自己重建内部的 Box，和工具块的 `setExpanded()` 一个套路。 */
class AgentMessageCard implements Component {
	private readonly build: (expanded: boolean) => Box;
	private expanded: boolean;
	private box: Box;

	constructor(build: (expanded: boolean) => Box, expanded: boolean) {
		this.build = build;
		this.expanded = expanded;
		this.box = this.build(this.expanded);
	}

	/** 点击后调用：一次点击只换来一帧 render，内容要在这里换好。 */
	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.box = this.build(expanded);
	}

	render(width: number): string[] {
		return this.box.render(width);
	}

	invalidate(): void {
		this.box.invalidate();
	}
}

/** 头行 + 正文；折叠时只留 `COLLAPSED_LINES` 行，末尾补一行提示。 */
function buildCard(theme: Theme, head: string, body: string[], expanded: boolean, hint: string): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(new Text(head, 0, 0));
	if (body.length === 0) return box;

	const collapsed = !expanded && body.length > COLLAPSED_LINES;
	const shown = collapsed ? body.slice(0, COLLAPSED_LINES) : body;
	box.addChild(new Text(shown.map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
	if (collapsed) {
		box.addChild(
			new Text(theme.fg("dim", `… ${body.length - COLLAPSED_LINES} more lines · ${hint}`), 0, 0),
		);
	}
	return box;
}

/** 渲染器本体；扩展用 `pi.registerMessageRenderer(AGENT_MESSAGE, agentMessageRenderer)` 挂上。 */
export const agentMessageRenderer: MessageRenderer<AgentMessageDetails> = (message, options, theme) => {
	const details = message.details;
	const body = details?.body ?? (typeof message.content === "string" ? message.content : "");
	const from = details?.from ?? "?";
	const who = details?.name ? `${details.name} (${from})` : from;
	const kind = details?.type ?? "ask";

	const label = theme.fg("toolTitle", theme.bold(AGENT_MESSAGE_LABEL));
	const head = `${label}  ${theme.fg("muted", `← ${who}`)}${theme.fg("dim", ` · ${kind}`)}`;
	const bodyLines = body ? body.split("\n") : [];
	const hint = options.keyHint("app.tools.expand", "to expand");

	const state = syncExpansion(message, options.expanded);
	const card = new AgentMessageCard((expanded) => buildCard(theme, head, bodyLines, expanded, hint), state.expanded);
	return new MouseRegion(card, (event) => {
		if (event.type !== "click" || event.button !== "left") return undefined;
		state.expanded = !state.expanded;
		card.setExpanded(state.expanded);
		return { handled: true };
	});
};
