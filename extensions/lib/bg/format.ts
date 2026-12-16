/**
 * pi-bg 的文本装配：把状态算成 `3.2s` / `done · exit 0 · 12.4s` 这类片段，
 * 再交给 `extensions/prompt/pi-bg.ts` 拼成模型可见文案。
 *
 * 这里只留「格式」与「TUI 专用」的文本；所有模型可见的句子都在 prompt/ 里。
 */

import { ERROR_PREFIX, piBgPrompt } from "../../prompt/pi-bg.ts";
import type { BgInfoJob } from "../tui/bg-info.ts";
import type { BgWidgetData, BgWidgetRow } from "../tui/bg-widget.ts";
import { type BgJob, type BgStatus, originLabel } from "./jobs.ts";

/** 完成消息的空输出占位，对齐内置 bash 的 `(no output)`。 */
const EMPTY_OUTPUT = piBgPrompt.results.noOutput();

/** 整秒以上的耗时片段：`42s` / `1m03s` / `1h04m`（服务可以跑几小时，所以有小时段）。 */
function coarseElapsedText(totalSeconds: number): string {
	if (totalSeconds < 60) return `${totalSeconds}s`;
	if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)}m${String(totalSeconds % 60).padStart(2, "0")}s`;
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	return `${Math.floor(totalSeconds / 3600)}h${String(minutes).padStart(2, "0")}m`;
}

/** 毫秒 → `3.2s` / `42s` / `1m03s` / `1h04m`。静态卡片与消息用，10 秒内保留一位小数。 */
export function elapsedText(ms: number): string {
	const secs = Math.max(0, ms) / 1000;
	if (secs < 10) return `${secs.toFixed(1)}s`;
	return coarseElapsedText(Math.round(secs));
}

/** 在跑清单用的整秒格式：`3s` / `42s` / `1m03s` / `1h04m`，与分级刷新对齐。 */
export function widgetElapsedText(ms: number): string {
	return coarseElapsedText(Math.round(Math.max(0, ms) / 1000));
}

export function statusLabel(status: BgStatus): string {
	return status === "done" ? "done" : status;
}

/** 等待预算的人类可读形式：`5 minutes` / `90 seconds`。 */
export function budgetText(seconds: number): string {
	if (seconds < 60) return `${Math.round(seconds)} seconds`;
	const minutes = seconds / 60;
	return Number.isInteger(minutes) ? `${minutes} minutes` : `${Math.round(seconds)} seconds`;
}

/**
 * 任务在文本里的正式称呼：**永远**带 `bg_job` 前缀。
 * 裸 8 位十六进制 id 与子 Agent 的 id 同形，模型会误调 `get_subagent_result`。
 * `bg_ops` 是工具名；任务本体叫 bg job，引用写作 `bg_job <id>`。
 */
export function jobRef(job: BgJob): string {
	return `bg_job ${job.id}`;
}

/** 状态行拆出的原始片段：状态词、退出码（若有）、耗时（若有）。 */
function statusParts(job: BgJob): string[] {
	const parts: string[] = [statusLabel(job.status)];
	if (job.service) parts.push("service");
	if (job.status !== "running" && job.exitCode !== undefined) parts.push(`exit ${job.exitCode}`);
	if (job.status === "running") parts.push(elapsedText(Date.now() - job.startedAt));
	else if (job.durationMs !== undefined) parts.push(elapsedText(job.durationMs));
	return parts;
}

/** `running · 3.2s` / `done · exit 0 · 12.4s` / `failed · exit 1 · 12.4s` / `killed · 3.2s`。 */
export function statusText(job: BgJob): string {
	return statusParts(job).join(" · ");
}

/** `/bg` 卡片的状态行：同一组片段，分隔换成空格，`running 3.2s` / `done exit 0 12.4s`。 */
export function tuiStatusText(job: BgJob): string {
	return statusParts(job).join(" ");
}

/** 错误结果正文：`Error: ` + 小写子句。 */
export function errorText(clause: string): string {
	return `${ERROR_PREFIX}${clause}`;
}

// ─── 模型可见文本 ───

/** 启动成功的工具返回。 */
export function startText(job: BgJob): string {
	return piBgPrompt.results.started(job.id);
}

/** 晋升结果的 tool result 正文。 */
export function promoteText(job: BgJob, ran: string, activity: string): string {
	return job.kind === "bash"
		? piBgPrompt.results.promotedBash(job.id, ran, activity)
		: piBgPrompt.results.promotedCodemode(job.id, ran, activity);
}

/** 完成消息的正文：头行 + 内置工具的原样输出。 */
export function deliveryContent(job: BgJob): string {
	const head = piBgPrompt.messages.deliveryHead(job.id, originLabel(job), job.label, statusText(job));
	const body = job.output && job.output.trim().length > 0 ? job.output : EMPTY_OUTPUT;
	return `${head}\n\n${body}`;
}

/** 完成消息的头行之外的部分，供 TUI 渲染器拆出来单独排版。 */
export function splitDelivery(content: string): { head: string; body: string } {
	const index = content.indexOf("\n\n");
	if (index < 0) return { head: content, body: "" };
	return { head: content.slice(0, index), body: content.slice(index + 2) };
}

/** 表格型的一行：`bg_job <id> — bash_bg · running · 3.2s · npm test`。来源用来源标签，不用 kind。 */
export function listRow(job: BgJob): string {
	return piBgPrompt.results.listRow(jobRef(job), originLabel(job), statusText(job), job.label);
}

/** `bg_ops list` 与 `/bg` 共用的行序：在跑在前（启动序），已完成在后（新到旧）。 */
export function orderedJobs(jobs: readonly BgJob[]): BgJob[] {
	const running = jobs.filter((job) => job.status === "running");
	const finished = jobs.filter((job) => job.status !== "running").reverse();
	return [...running, ...finished];
}

/** 模型可见的 `bg_ops list` 正文。 */
export function listText(jobs: readonly BgJob[]): string {
	if (jobs.length === 0) return piBgPrompt.results.listEmpty();
	const running = jobs.filter((job) => job.status === "running").length;
	const finished = jobs.length - running;
	return [piBgPrompt.results.listSummary(running, finished), "", ...orderedJobs(jobs).map(listRow)].join("\n");
}

// ─── TUI 专用（人类可读，英文） ───

/**
 * `/bg` 卡片里的任务：完整命令 / 脚本取工具入参原文，缺入参时退回单行 label。
 * 列表行序与 `bg_ops list` 一致。
 */
export function bgInfoJobs(jobs: readonly BgJob[]): BgInfoJob[] {
	return orderedJobs(jobs).map((job) => ({
		id: job.id,
		kind: originLabel(job),
		status: job.status,
		statusText: tuiStatusText(job),
		input: jobInput(job),
	}));
}

/** bash 取 `command`，codemode 取 `code`；两者都缺时退回 label。 */
function jobInput(job: BgJob): string {
	const input = job.kind === "bash" ? job.input?.command : job.input?.code;
	return typeof input === "string" ? input : job.label;
}

/**
 * 编辑器下方 widget 的数据：只收在跑任务，普通任务与服务分开两段（服务的存活语义不同）。
 * 耗时在每次采样时重算；elapsedMs 交给 widget 决定下一次刷新间隔。
 */
export function bgWidgetData(jobs: readonly BgJob[]): BgWidgetData {
	const running = jobs.filter((job) => job.status === "running").sort((left, right) => left.startedAt - right.startedAt);
	const row = (job: BgJob): BgWidgetRow => {
		const elapsedMs = Math.max(0, Date.now() - job.startedAt);
		return {
			id: job.id,
			kind: originLabel(job),
			label: job.label,
			elapsed: widgetElapsedText(elapsedMs),
			elapsedMs,
		};
	};
	return {
		tasks: running.filter((job) => job.service !== true).map(row),
		services: running.filter((job) => job.service === true).map(row),
	};
}
