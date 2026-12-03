/**
 * 后台任务清单 —— 编辑器下方的 widget（`ctx.ui.setWidget(key, …, { placement: "belowEditor" })`）。
 *
 * 展示位置：编辑器与 footer 之间。agent 空闲、任务还在跑时，这是屏幕上唯一的常驻信号；
 * 它不写 transcript，也不进模型上下文。只画在跑的任务：0 个在跑时由扩展把 widget 撤掉。
 * 普通任务（1 小时硬上限）在前，常驻服务（`service: true`）在后；服务只用标记 `◆` 区分
 * （普通任务是 `●`）——不再写 `(service)`，跟 `bash_bg` / `codemode_bg` 长短不一时
 * 的耗时对齐也不打架。
 * 效果（1 个任务 + 1 个服务 + 1 个 codemode 任务，耗时列对齐）：
 *
 *   ● 3706cd52  bash_bg      2m18s  npm test
 *   ● b3f1a2c4  codemode_bg  8.4s   fetch 12 urls
 *   ◆ 9c0ffee1  bash_bg      1h04m  node server.js
 *
 * 来源标签与耗时列宽都取本次要画的行里最长的那个（全是 `bash_bg`、耗时同长时不补空格），
 * 所以耗时和后面的命令（摘要）都上下对齐，又不会因为固定宽列把间隔拉长；窄于 64 列时
 * 放弃对齐，把宽度让给摘要。
 * 条数上限：任务 3 行、服务 2 行，多出的收成一行 `... N more`（与 `bg_ops list` 同一写法）；
 * `/bg` 看完整列表。任何宽度都只截成一行、行尾 `…`，不折行。
 * 颜色：标记（●/◆）与耗时 `accent`，id `muted`，来源标签 `dim`，摘要 `muted`。
 * 耗时不是快照：组件每秒调一次 `tui.requestRender()`，每次重绘重新取数据。
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component, type TUI } from "@earendil-works/pi-tui";

/** widget 键；扩展用它挂上与撤掉。 */
export const BG_WIDGET_KEY = "pi-bg-jobs";

/** 任务段最多画几行；超出的收成末尾的 `... N more`。 */
const TASK_ROWS = 3;
/** 服务段最多画几行。 */
const SERVICE_ROWS = 2;
/** 耗时刷新间隔。 */
const TICK_MS = 1_000;
/** 做列对齐的最小宽度；更窄时优先保住摘要，不补空格。 */
const ALIGNED_WIDTH = 64;

/** 清单里的一行。 */
export interface BgWidgetRow {
	id: string;
	/** 来源标签：`bash_bg` / `codemode (promoted)` …，与 `originLabel()` 同源。 */
	kind: string;
	/** 单行摘要，已经压过空白。 */
	label: string;
	/** `2m18s` / `1h04m`，在跑时长。 */
	elapsed: string;
}

/** 一次渲染需要的全部数据；两段分开给，服务段自带小标题。 */
export interface BgWidgetData {
	/** 普通任务，按启动序。 */
	tasks: readonly BgWidgetRow[];
	/** 常驻服务，按启动序。 */
	services: readonly BgWidgetRow[];
}

/**
 * 造 widget 组件。`read` 每次渲染都会被调用，所以耗时永远是最新的；
 * 组件自己每秒请求一次重绘，被 pi 换掉（`setWidget(undefined)` 或换新组件）时停表。
 */
export function createBgWidget(
	tui: TUI,
	read: () => BgWidgetData,
	theme: Theme,
): Component & { dispose(): void } {
	const timer = setInterval(() => tui.requestRender(), TICK_MS);
	timer.unref?.();
	return {
		invalidate(): void {
			// 无缓存：每次渲染都重新取数据。
		},
		render(width: number): string[] {
			return renderBgWidget(width, read(), theme);
		},
		dispose(): void {
			clearInterval(timer);
		},
	};
}

/** 纯渲染：段序、条数上限、来源列对齐与截断都在这里，便于单测。 */
export function renderBgWidget(width: number, data: BgWidgetData, theme: Theme): string[] {
	const lines: string[] = [];
	const tasks = data.tasks.slice(0, TASK_ROWS);
	const services = data.services.slice(0, SERVICE_ROWS);
	const hidden = data.tasks.length - tasks.length + (data.services.length - services.length);
	// 来源标签与耗时列宽只跟本次画的行有关：全是 `bash_bg` / 同长耗时时不补空格；
	// 混了更长的标签或耗时才撑开，保证耗时与它的命令列都上下对齐。
	// 窄终端放弃对齐，把宽度留给摘要。
	const rows = [...tasks, ...services];
	const columns =
		width < ALIGNED_WIDTH
			? { kindWidth: 0, elapsedWidth: 0 }
			: {
					kindWidth: Math.max(0, ...rows.map((row) => visibleWidth(row.kind))),
					elapsedWidth: Math.max(0, ...rows.map((row) => visibleWidth(row.elapsed))),
				};

	for (const row of tasks) lines.push(rowLine(row, false, width, theme, columns));
	for (const row of services) lines.push(rowLine(row, true, width, theme, columns));
	if (hidden > 0) lines.push(theme.fg("dim", `... ${hidden} more`));
	return lines;
}

/**
 * 一行任务：`● 3706cd52  bash_bg  2m18s  npm test`。
 * 服务只用标记 `◆` 区分，不写 `(service)`；来源标签与耗时都按本次的列宽补空格，
 * 耗时和后面的命令（摘要）也上下对齐。整行按显示宽度截断，摘要永远在最后。
 */
function rowLine(
	row: BgWidgetRow,
	service: boolean,
	width: number,
	theme: Theme,
	columns: { kindWidth: number; elapsedWidth: number },
): string {
	const mark = theme.fg("accent", service ? "◆" : "●");
	const id = theme.fg("muted", row.id);
	const kind = theme.fg("dim", pad(row.kind, columns.kindWidth));
	const elapsed = theme.fg("accent", pad(row.elapsed, columns.elapsedWidth));
	const label = theme.fg("muted", row.label);
	return truncateToWidth(`${mark} ${id}  ${kind}  ${elapsed}  ${label}`, width, theme.fg("dim", "…"));
}

/** 按显示宽度在右侧补空格；列宽为 0（窄终端）时原样返回。 */
function pad(text: string, width: number): string {
	return width <= 0 ? text : text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}
