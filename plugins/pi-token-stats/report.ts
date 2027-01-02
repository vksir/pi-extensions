/**
 * token-stats 的纯展示/解析逻辑：格式化、窗口解析、范围解析、报告生成。
 *
 * 从 `extensions/pi-token-stats.ts` 移植并扩展：支持 `/token` 的 days/all 与自定义 from/to 日期范围，
 * `/token rate` 的 m/h/d/all 窗口；产出英文文本报告与结构化数据供页面应用使用。
 * 这里不引用任何 Node 或 pi 运行时 API，web facet 也可安全导入。
 */

import type { DayModelRow, RateModelRow } from "./storage.ts";

// ─── 数值格式化 ───

export function fmt(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return `${n}`;
}

export function fmtCost(n: number): string {
	if (n >= 1) return `$${n.toFixed(2)}`;
	if (n >= 0.01) return `$${n.toFixed(3)}`;
	return `$${n.toFixed(4)}`;
}

/** 整数千分位（请求数等）。 */
export function fmtInt(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

export function shortDate(date: Date = new Date()): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** 速率：两位数以上取整，个位数保留一位小数：`42t/s`、`3.4t/s`。 */
export function formatRate(rate: number): string {
	return `${rate >= 10 ? rate.toFixed(0) : rate.toFixed(1)}t/s`;
}

/**
 * 缓存命中率 = cacheRead / 总输入(含缓存)。不用 cacheRead/(cacheRead+cacheWrite)：
 * DeepSeek 等 OpenAI 兼容 provider 不报告 cache_write_tokens（未命中 token 被计入 input），
 * 旧口径会恒显示 100%。
 */
export function hitRatePercent(cacheRead: number, totalInput: number): number | undefined {
	if (totalInput === 0) return undefined;
	return (cacheRead / totalInput) * 100;
}

export function hitRate(cacheRead: number, totalInput: number): string {
	const pct = hitRatePercent(cacheRead, totalInput);
	return pct === undefined ? "-" : `CH${pct.toFixed(2)}%`;
}

// ─── 用量范围 ───

/** 自定义日期范围的校验/解析错误码，页面可据此本地化提示。 */
export type UsageRangeErrorCode = "both" | "format" | "order" | "days";

export class UsageRangeError extends Error {
	readonly code: UsageRangeErrorCode;

	constructor(code: UsageRangeErrorCode, message: string) {
		super(message);
		this.name = "UsageRangeError";
		this.code = code;
	}
}

export type UsageRangeMode = "days" | "all" | "custom";

/** 一次用量查询实际生效的范围。from/to 都是本地日期 YYYY-MM-DD（含首尾）；all 两者皆无。 */
export interface UsageRange {
	readonly mode: UsageRangeMode;
	readonly days?: number;
	readonly from?: string;
	readonly to?: string;
	/** 英文短标签：Last 7d / All time / 2026-01-01 – 2026-01-31 */
	readonly label: string;
}

/** 近 N 天 = 含今天往前数 N 天；days = 0 表示全部历史（没有起点）。 */
export function cutoffDate(days: number, now: Date = new Date()): string | undefined {
	if (days === 0) return undefined;
	const cutoff = new Date(now);
	cutoff.setDate(cutoff.getDate() - days + 1);
	return shortDate(cutoff);
}

/** 严格校验 YYYY-MM-DD 是否是真实存在的日历日期。 */
export function isValidDateText(text: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
	const [year, month, day] = text.split("-").map(Number);
	if (year === undefined || month === undefined || day === undefined) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export interface UsageRangeInput {
	readonly days?: number;
	readonly from?: string;
	readonly to?: string;
}

/**
 * 解析用量范围：
 * - 给了 `from` 或 `to` 即自定义范围，要求两者都有合法的 YYYY-MM-DD，且 from <= to；
 * - 否则按 `days`（缺省 7，0 = 全部历史）解析为实际 from/to（to 为今天，含今天）。
 */
export function parseUsageRange(input: UsageRangeInput, now: Date = new Date()): UsageRange {
	const fromText = input.from?.trim();
	const toText = input.to?.trim();
	if (fromText !== undefined || toText !== undefined) {
		if (!fromText || !toText) {
			throw new UsageRangeError("both", "choose both a start date and an end date");
		}
		if (!isValidDateText(fromText) || !isValidDateText(toText)) {
			throw new UsageRangeError("format", "dates must be in YYYY-MM-DD format");
		}
		if (fromText > toText) {
			throw new UsageRangeError("order", "the start date must not be after the end date");
		}
		return { mode: "custom", from: fromText, to: toText, label: `${fromText} – ${toText}` };
	}
	const days = input.days ?? 7;
	if (!Number.isInteger(days) || days < 0) {
		throw new UsageRangeError("days", "days must be a non-negative integer");
	}
	if (days === 0) return { mode: "all", label: "All time" };
	const from = cutoffDate(days, now);
	const to = shortDate(now);
	return { mode: "days", days, from: from ?? shortDate(now), to, label: `Last ${days}d` };
}

// ─── 用量报告 ───

export interface UsageRequests {
	readonly total: number;
	readonly byModel: ReadonlyMap<string, number>;
}

export const NO_REQUESTS: UsageRequests = { total: 0, byModel: new Map() };

export interface UsageModelSummary {
	readonly model: string;
	/** 总输入（未命中 + cacheRead + cacheWrite） */
	readonly input: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly output: number;
	readonly cost: number;
	/** 占总输入百分比 */
	readonly share: number;
	/** 缓存命中率百分比；总输入为 0 时缺省 */
	readonly hitRate?: number;
	/** 该模型的响应请求数 */
	readonly requests: number;
}

export interface UsageTotalSummary {
	/** 总输入（未命中 + cacheRead + cacheWrite） */
	readonly input: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly output: number;
	readonly cost: number;
	readonly hitRate?: number;
	readonly requests: number;
}

export interface UsageReportData {
	readonly range: UsageRange;
	readonly source: string;
	readonly showOutput: boolean;
	rows: DayModelRow[];
	models: UsageModelSummary[];
	readonly total: UsageTotalSummary;
	readonly text: string;
}

type ModelUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

function emptyUsage(): ModelUsage {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function computeTotalsByModel(rows: readonly DayModelRow[]): Map<string, ModelUsage> {
	const byModel = new Map<string, ModelUsage>();
	for (const row of rows) {
		let acc = byModel.get(row.model);
		if (!acc) {
			acc = emptyUsage();
			byModel.set(row.model, acc);
		}
		acc.input += row.input;
		acc.output += row.output;
		acc.cacheRead += row.cacheRead;
		acc.cacheWrite += row.cacheWrite;
		acc.cost += row.cost;
	}
	return byModel;
}

function sumUsage(byModel: Map<string, ModelUsage>): ModelUsage {
	const total = emptyUsage();
	for (const usage of byModel.values()) {
		total.input += usage.input;
		total.output += usage.output;
		total.cacheRead += usage.cacheRead;
		total.cacheWrite += usage.cacheWrite;
		total.cost += usage.cost;
	}
	return total;
}

function summarize(
	dayRows: readonly DayModelRow[],
	requests: UsageRequests,
): {
	readonly models: UsageModelSummary[];
	readonly total: UsageTotalSummary;
} {
	const byModel = computeTotalsByModel(dayRows);
	const total = sumUsage(byModel);
	const totalInput = total.input + total.cacheRead + total.cacheWrite;

	const models = [...byModel.entries()]
		.map(([key, usage]): UsageModelSummary => {
			const input = usage.input + usage.cacheRead + usage.cacheWrite;
			const pct = hitRatePercent(usage.cacheRead, input);
			return {
				model: key,
				input,
				cacheRead: usage.cacheRead,
				cacheWrite: usage.cacheWrite,
				output: usage.output,
				cost: usage.cost,
				share: totalInput > 0 ? (input / totalInput) * 100 : 0,
				...(pct === undefined ? {} : { hitRate: pct }),
				requests: requests.byModel.get(key) ?? 0,
			};
		})
		// 按用量（总输入 + 输出）降序，同量按模型名排序，便于标准用量页阅读。
		.sort((a, b) => b.input + b.output - (a.input + a.output) || a.model.localeCompare(b.model));

	const totalHit = hitRatePercent(total.cacheRead, totalInput);
	return {
		models,
		total: {
			input: totalInput,
			cacheRead: total.cacheRead,
			cacheWrite: total.cacheWrite,
			output: total.output,
			cost: total.cost,
			...(totalHit === undefined ? {} : { hitRate: totalHit }),
			requests: requests.total,
		},
	};
}

// ─── 文本报告（供兼容与调试；页面用自己的组件渲染） ───

interface DailyRow {
	date: string;
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

interface ChartData {
	rows: DailyRow[];
	maxInput: number;
	maxOutput: number;
}

function barWidth(termWidth: number): number {
	return Math.min(termWidth - 26, 80);
}

function renderBar(value: number, max: number, width: number): string {
	if (max === 0) return " ".repeat(width);
	return "█".repeat(Math.max(1, Math.round((value / max) * width)));
}

function collectChartData(dayRows: readonly DayModelRow[]): ChartData {
	const rows: DailyRow[] = [];
	let maxInput = 0;
	let maxOutput = 0;
	for (const day of dayRows) {
		const input = day.input + day.cacheRead + day.cacheWrite;
		const output = day.output;
		if (input > maxInput) maxInput = input;
		if (output > maxOutput) maxOutput = output;
		rows.push({
			date: day.date,
			model: day.model,
			input,
			output,
			cacheRead: day.cacheRead,
			cacheWrite: day.cacheWrite,
		});
	}
	return { rows, maxInput: maxInput || 1, maxOutput: maxOutput || 1 };
}

function appendChart(
	lines: string[],
	rows: DailyRow[],
	title: string,
	valueAt: (row: DailyRow) => number,
	maxValue: number,
	width: number,
	showHit: boolean,
): void {
	lines.push(`  ${title}`);
	let prevDate = "";
	for (const row of rows) {
		const value = valueAt(row);
		const dateLabel = row.date === prevDate ? "     " : row.date.slice(5);
		if (row.date !== prevDate && prevDate !== "") lines.push("");
		prevDate = row.date;
		const bar = renderBar(value, maxValue, width).padEnd(width);
		const hitPart = showHit ? ` (${hitRate(row.cacheRead, row.input).padStart(8)})` : "";
		lines.push(`  ${dateLabel} ${bar}  ${fmt(value).padStart(8)}${hitPart}  ${row.model}`);
	}
	lines.push("");
}

function appendModelSummary(lines: string[], models: readonly UsageModelSummary[], total: UsageTotalSummary): void {
	for (const model of models) {
		const hit = hitRate(model.cacheRead, model.input);
		lines.push(`  ● ${model.model} (${model.share.toFixed(1)}%)`);
		lines.push(
			`    In: ${fmt(model.input)} (${hit}) · Out: ${fmt(model.output)} · Req: ${fmtInt(model.requests)} · ${fmtCost(model.cost)}`,
		);
	}
	lines.push("");
	const totalHit = hitRate(total.cacheRead, total.input);
	lines.push(
		`  Input: ${fmt(total.input)} (${totalHit}) · Output: ${fmt(total.output)} · Requests: ${fmtInt(total.requests)} · ${fmtCost(total.cost)}`,
	);
	lines.push("");
}

const DEFAULT_COLUMNS = 100;

/** 英文文本报告（与旧 `/token` 版式一致，增加了范围、请求数与模型用量降序）。 */
export function renderStats(
	dayRows: readonly DayModelRow[],
	range: UsageRange,
	showOutput = false,
	requests: UsageRequests = NO_REQUESTS,
	columns = DEFAULT_COLUMNS,
): string[] {
	const lines: string[] = [`  📊 Token Usage · ${range.label}`, ""];
	if (dayRows.length === 0) {
		lines.push("  No data.", "");
	} else {
		const { rows, maxInput, maxOutput } = collectChartData(dayRows);
		const width = barWidth(columns);
		if (showOutput) {
			appendChart(lines, rows, "Tokens per Day (Output)", (row) => row.output, maxOutput, width, false);
		} else {
			appendChart(lines, rows, "Tokens per Day (Input)", (row) => row.input, maxInput, width, true);
		}
		const { models, total } = summarize(dayRows, requests);
		appendModelSummary(lines, models, total);
	}
	return lines;
}

/** 结构化用量报告（含原文本渲染）。 */
export function usageReport(
	dayRows: readonly DayModelRow[],
	range: UsageRange,
	showOutput = false,
	requests: UsageRequests = NO_REQUESTS,
	columns = DEFAULT_COLUMNS,
	source = "",
): UsageReportData {
	const rows = dayRows.map((row) => ({ ...row }));
	const { models, total } = summarize(rows, requests);
	return {
		range,
		source,
		showOutput,
		rows,
		models,
		total,
		text: renderStats(rows, range, showOutput, requests, columns).join("\n"),
	};
}

// ─── 速率视图 ───

const RATE_DEFAULT_MS = 3_600_000;
const RATE_UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

export interface RateWindow {
	/** 窗口起点（epoch ms，含）；0 表示全部历史 */
	since: number;
	/** 显示用标签：1h / 3h / 7d / 1h30m / all */
	label: string;
}

/** `/token rate` 的窗口参数：空 = 过去 1 小时；支持 m/h/d、可连写，或 all。 */
export function parseRateWindow(args: string, now: number = Date.now()): RateWindow {
	const text = args.trim().toLowerCase();
	if (!text) return { since: now - RATE_DEFAULT_MS, label: "1h" };
	if (text === "all") return { since: 0, label: "all" };

	let ms = 0;
	for (const part of text.split(/\s+/)) {
		if (!/^(?:\d+[mhd])+$/.test(part)) throw new Error(`unknown rate window '${part}'`);
		for (const match of part.matchAll(/(\d+)([mhd])/g)) {
			ms += Number(match[1]) * RATE_UNIT_MS[match[2]!]!;
		}
	}
	if (ms <= 0) throw new Error("rate window must be greater than 0");
	return { since: now - ms, label: formatRateWindowLabel(ms) };
}

/** 把毫秒写成紧凑标签：`30m`、`3h`、`1d`、`1h30m`。 */
export function formatRateWindowLabel(ms: number): string {
	const totalMinutes = Math.round(ms / 60_000);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	return `${days > 0 ? `${days}d` : ""}${hours > 0 ? `${hours}h` : ""}${minutes > 0 ? `${minutes}m` : ""}`;
}

const RATE_VALUE_WIDTH = 8;
const RATE_TURNS_WIDTH = 5;
const RATE_MODEL_MIN_WIDTH = 12;
/** 模型名以外的固定宽度：缩进 + 两个数值列 + 列间距。 */
const RATE_FIXED_WIDTH = 2 + 2 + RATE_VALUE_WIDTH + 2 + RATE_TURNS_WIDTH;

/** 模型名过长时只留后半段：provider 前缀重复度高，区分度在后半段。 */
function fitModel(name: string, width: number): string {
	if (name.length <= width) return name.padEnd(width);
	return `…${name.slice(name.length - width + 1)}`;
}

/** 模型列宽：取最长模型名，但不超过给定宽度，不撑出横向溢出。 */
function rateModelWidth(rows: readonly RateModelRow[], columns: number): number {
	const longest = rows.reduce((max, row) => Math.max(max, row.model.length), "Model".length);
	return Math.max(RATE_MODEL_MIN_WIDTH, Math.min(longest, columns - RATE_FIXED_WIDTH));
}

/**
 * `/token rate` 的排版：时间窗内每个模型一行，最近用过的在前；
 * 没有耗时样本的模型在平均速率列显示 `-`。纯函数，查询在 server 里做。
 */
export function renderRate(rows: readonly RateModelRow[], window: RateWindow, columns = DEFAULT_COLUMNS): string[] {
	const title = window.label === "all" ? "📊 Token Rate · All time" : `📊 Token Rate · Last ${window.label}`;
	const lines: string[] = [`  ${title}`, ""];
	if (rows.length === 0) {
		lines.push("  No data.", "");
		return lines;
	}

	const modelWidth = rateModelWidth(rows, columns);
	const line = (model: string, rate: string, turns: string): string =>
		`  ${fitModel(model, modelWidth)}  ${rate.padStart(RATE_VALUE_WIDTH)}  ${turns.padStart(RATE_TURNS_WIDTH)}`;
	lines.push(line("Model", "Avg Rate", "Turns"));
	lines.push(`  ${"─".repeat(modelWidth)}  ${"─".repeat(RATE_VALUE_WIDTH)}  ${"─".repeat(RATE_TURNS_WIDTH)}`);
	for (const entry of rows) {
		const rate = entry.timedMs > 0 ? formatRate(entry.timedOutput / (entry.timedMs / 1000)) : "-";
		lines.push(line(entry.model, rate, String(entry.turns)));
	}
	lines.push("");
	return lines;
}

export interface RateRowView {
	readonly model: string;
	readonly lastAt: number;
	readonly turns: number;
	readonly timedOutput: number;
	readonly timedMs: number;
	/** 平均输出速率（token/s）；没有计时样本时缺省 */
	readonly avgRate?: number;
}

export interface RateReportData {
	readonly window: string;
	readonly since: number;
	readonly label: string;
	rows: RateRowView[];
	readonly text: string;
}

/** 结构化速率报告（含原文本渲染）。 */
export function rateReport(
	rows: readonly RateModelRow[],
	window: RateWindow,
	columns = DEFAULT_COLUMNS,
): RateReportData {
	const view: RateRowView[] = rows.map((row) => ({
		model: row.model,
		lastAt: row.lastAt,
		turns: row.turns,
		timedOutput: row.timedOutput,
		timedMs: row.timedMs,
		...(row.timedMs > 0 ? { avgRate: row.timedOutput / (row.timedMs / 1000) } : {}),
	}));
	return {
		window: window.label,
		since: window.since,
		label: window.label,
		rows: view,
		text: renderRate(rows, window, columns).join("\n"),
	};
}
