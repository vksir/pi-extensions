/**
 * progress 的工具行 —— transcript 里的 tool call 区域：调用行 + 结果行。
 *
 * 展示位置：工具调用那一块的头（调用行），以及紧跟在下面的结果行。
 * 效果（成功时只有调用行；错误时多一行红字）：
 *
 *   progress  Wiring the retry loop into the uploader
 *
 *   progress  Fixing the retry loop
 *   Error: progress text is empty.
 *
 * 头行：工具名 `progress` 白色加粗，正文灰色。成功结果不显示 —— 那句 `Success.` 只给模型，
 * 工具行已经把内容摆在眼前了；错误结果用 `error`，文案与模型看到的一致。
 */

import type { AgentToolResult, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";

/** renderCall 只关心 `text` 这个字段。 */
export interface ProgressCallArgs {
	text?: string;
}

/** 渲染工具调用行；扩展用 `renderCall: renderProgressCall` 挂上。 */
export function renderProgressCall(args: ProgressCallArgs, theme: Theme): Text {
	const text = (args.text ?? "").replace(/\s+/g, " ").trim();
	const head = theme.fg("toolTitle", theme.bold("progress"));
	return new Text(text ? `${head} ${theme.fg("muted", text)}` : head, 0, 0);
}

/** 结果行第一段文本；错误时就是 `Error: …`。 */
function resultText(result: AgentToolResult<unknown>): string {
	const block = result.content?.[0];
	return block && block.type === "text" ? block.text : "";
}

/** 渲染结果行；成功返回空组件，让工具行单独站在那里。
 * 成败看 `context.isError`：pi 传给 renderResult 的 result 只有 content / details，不带 isError。
 */
export const renderProgressResult: NonNullable<ToolRenderers["renderResult"]> = (
	result,
	_options,
	theme,
	context,
) => {
	if (!context.isError) return new Container();
	return new Text(theme.fg("error", resultText(result)), 0, 0);
};
