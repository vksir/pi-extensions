/**
 * 点击展开 —— 给自定义消息卡片和 entry 卡片补上工具块同款的左键展开。
 *
 * 展示位置：`registerMessageRenderer` / `registerEntryRenderer` 返回的、带折叠的卡片
 * （`agent-message.ts`、`bg-message.ts`、`/bg show` 的 `bg-info.ts`）。
 * 效果：不改变排版，只在原组件外再包一层 `MouseRegion`，左键点一下展开 / 收起。
 *
 * 语义与 pi 给工具块包的那层（`tool-execution.js` 的 `createResultRegion()`）一致：
 * - 点击只翻**本张**卡片；
 * - ctrl+o（渲染器 `options.expanded`）是全局开关，变化时覆盖所有卡片。
 * 鼠标事件只在全屏（alt-screen）模式有；主屏模式 pi 根本不分发鼠标。
 *
 * pi 只给工具块包 `MouseRegion`，自定义消息（`custom-message.js` 的 `CustomMessageComponent`）与
 * entry（`custom-entry.js` 的 `CustomEntryComponent`）都没有。这里统一补上；
 * 上游补上之后按 `docs/tui.md`「鼠标点击展开」一节的步骤删掉这层。
 */

import { MouseRegion, type Component } from "@earendil-works/pi-tui";

/** 一张卡片的展开状态；键是消息 / entry 对象本身，组件重建后状态仍在。 */
interface ExpansionState {
	expanded: boolean;
	/** 上次见到的全局开关（`options.expanded`），用来判断 ctrl+o 有没有动过。 */
	lastGlobal: boolean;
}

const states = new WeakMap<object, ExpansionState>();

/**
 * 取本张卡片的状态，并把全局开关的变化同步进来 —— 等价于 pi 对工具块调 `setExpanded()`：
 * ctrl+o 覆盖每一块，点击只改自己。
 */
function syncState(owner: object, globalExpanded: boolean): ExpansionState {
	const state = states.get(owner);
	if (!state) {
		const created = { expanded: globalExpanded, lastGlobal: globalExpanded };
		states.set(owner, created);
		return created;
	}
	if (state.lastGlobal !== globalExpanded) {
		state.expanded = globalExpanded;
		state.lastGlobal = globalExpanded;
	}
	return state;
}

/** 卡片本体：状态变了自己重建内部内容，和工具块的 `setExpanded()` 一个套路。 */
class ExpandableCard implements Component {
	private readonly build: (expanded: boolean) => Component;
	private expanded: boolean;
	private content: Component;

	constructor(build: (expanded: boolean) => Component, expanded: boolean) {
		this.build = build;
		this.expanded = expanded;
		this.content = this.build(expanded);
	}

	/** 点击后调用：一次点击只换来一帧 render，内容要在这里换好。 */
	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.content = this.build(expanded);
	}

	render(width: number): string[] {
		return this.content.render(width);
	}

	invalidate(): void {
		this.content.invalidate();
	}
}

/**
 * 把可折叠卡片包成可点击的组件。
 *
 * @param owner 消息 / entry 对象本身：pi 重建组件时还是同一个对象，点击状态不丢
 * @param globalExpanded 渲染器 options 的 `expanded`（ctrl+o 全局开关）
 * @param build 按当前展开状态构建卡片内容；点击后会用新状态回调
 */
export function clickableCard(
	owner: object,
	globalExpanded: boolean,
	build: (expanded: boolean) => Component,
): Component {
	const state = syncState(owner, globalExpanded);
	const card = new ExpandableCard(build, state.expanded);
	return new MouseRegion(card, (event) => {
		if (event.type !== "click" || event.button !== "left") return undefined;
		state.expanded = !state.expanded;
		card.setExpanded(state.expanded);
		return { handled: true };
	});
}
