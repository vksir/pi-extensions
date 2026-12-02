/**
 * 尾部预览组件 —— 「保留末尾、折叠前面」的视觉行截断，与内置 bash 工具卡片同一套机制。
 *
 * 展示位置：任何需要像 bash 工具结果那样折叠长输出的 TUI 区域
 * （`pi-bg` 完成消息卡片、`bg_ops show` 的工具结果、`/bg show` 的 entry）。
 * 效果（width 80、maxLines 5、正文 200 行）：
 *
 *   ... (195 earlier lines, ctrl+o to expand)
 *   196
 *   197
 *   198
 *   199
 *   200
 *
 * 只看**视觉行**（按 `width` 折行后的行），所以一行 10KB 的 JSON 不会把整块屏幕撑满。
 * 折叠提示由调用方给（通常 `theme.fg("muted", …)` + `keyHint`），正文颜色也由调用方先染好。
 * 展开态不归这里管：调用方在 `expanded` 为真时直接用 `Text` 渲染全文。
 */

import { DEFAULT_MAX_BYTES, formatSize } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { BgTruncation } from "../bg/jobs.ts";

export interface VisualTailOptions {
	/** 已染色的多行正文。 */
	text: string;
	/** 折叠时保留的最后视觉行数；bash 工具卡片是 5。 */
	maxLines: number;
	/** 折叠提示生成器；参数是被隐藏的视觉行数。返回值会被截到 `width` 内。 */
	hint: (hidden: number) => string;
}

/**
 * 缓存每宽度的渲染结果：transcript 每帧都会重渲染每一行，
 * 50KB 正文每次重新折行会把滚动拖慢。
 */
export class VisualTailPreview implements Component {
	private readonly options: VisualTailOptions;
	private cachedWidth?: number;
	private cachedLines?: string[];

	constructor(options: VisualTailOptions) {
		this.options = options;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		const all = new Text(this.options.text, 0, 0).render(width);
		if (all.length <= this.options.maxLines) {
			this.cachedLines = all;
		} else {
			const hidden = all.length - this.options.maxLines;
			const hint = truncateToWidth(this.options.hint(hidden), width, "…");
			this.cachedLines = [hint, ...all.slice(-this.options.maxLines)];
		}
		this.cachedWidth = width;
		return this.cachedLines;
	}
}

/**
 * 拆掉模型可见正文末尾的截断脚注，只给 TUI 用。
 *
 * 内置 bash 与 codemode 都把「全文在哪」写成正文最后一段
 * （`[Showing lines … Full output: <path>]` / `[Full output: <path> …]`）；
 * bash 的卡片会把这行摘掉、在下面用 warning 色重画一遍。这里照做：
 * 折叠时若不摘，脚注会占掉本就不多的预览行。
 *
 * 只在正文确实以脚注收尾、且脚注里出现这个路径时才动；其它情况原样返回。
 */
export function stripTruncationFooter(text: string, fullOutputPath: string | undefined): string {
	if (!fullOutputPath || !text.endsWith("]")) return text;
	const footerStart = text.lastIndexOf("\n\n[");
	if (footerStart === -1) return text;
	const footer = text.slice(footerStart);
	if (!footer.includes(fullOutputPath)) return text;
	return text.slice(0, footerStart).trimEnd();
}

/**
 * 与内置 bash 工具卡片同款的截断警告：`[Full output: <path>. Truncated: showing 2000 of 3000 lines]`。
 * 没有路径、也没有截断信息时返回 undefined。
 */
export function truncationWarning(
	fullOutputPath: string | undefined,
	truncation: BgTruncation | undefined,
): string | undefined {
	if (!fullOutputPath && !truncation) return undefined;
	const parts: string[] = [];
	if (fullOutputPath) parts.push(`Full output: ${fullOutputPath}`);
	if (truncation) {
		parts.push(
			truncation.truncatedBy === "bytes"
				? `Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`
				: `Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`,
		);
	}
	return `[${parts.join(". ")}]`;
}
