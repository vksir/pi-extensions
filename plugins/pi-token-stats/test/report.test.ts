import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cutoffDate,
	fmtInt,
	formatRate,
	formatRateWindowLabel,
	isValidDateText,
	parseRateWindow,
	parseUsageRange,
	rateReport,
	renderRate,
	renderStats,
	UsageRangeError,
	usageReport,
} from "../report.ts";
import type { DayModelRow, RateModelRow } from "../storage.ts";

function dayRow(overrides: Partial<DayModelRow> = {}): DayModelRow {
	return {
		date: "2026-11-18",
		model: "deepseek/deepseek-chat",
		input: 100,
		output: 600,
		cacheRead: 900,
		cacheWrite: 0,
		cost: 0.01,
		...overrides,
	};
}

function rateModelRow(model: string, overrides: Partial<RateModelRow> = {}): RateModelRow {
	return {
		model,
		lastAt: 1_000,
		turns: 2,
		timedOutput: 1_000,
		timedMs: 10_000,
		...overrides,
	};
}

const NOW = new Date(2026, 10, 18);

test("格式：rate 两位取整，窗口标签紧凑，整数千分位", () => {
	assert.equal(formatRate(42.4), "42t/s");
	assert.equal(formatRate(3.44), "3.4t/s");
	assert.equal(formatRateWindowLabel(30 * 60_000), "30m");
	assert.equal(formatRateWindowLabel(90 * 60_000), "1h30m");
	assert.equal(formatRateWindowLabel(24 * 3_600_000), "1d");
	assert.equal(fmtInt(1_234), "1,234");
});

test("parseRateWindow：默认 1 小时，支持 m/h/d、连写与 all", () => {
	const now = 1_000_000_000;
	assert.deepEqual(parseRateWindow("", now), { since: now - 3_600_000, label: "1h" });
	assert.deepEqual(parseRateWindow("3h", now), { since: now - 3 * 3_600_000, label: "3h" });
	assert.deepEqual(parseRateWindow("30m", now), { since: now - 1_800_000, label: "30m" });
	assert.deepEqual(parseRateWindow("7d", now), { since: now - 7 * 86_400_000, label: "7d" });
	assert.deepEqual(parseRateWindow("1h 30m", now), { since: now - 5_400_000, label: "1h30m" });
	assert.deepEqual(parseRateWindow("all", now), { since: 0, label: "all" });
	assert.throws(() => parseRateWindow("7x"), /unknown rate window/);
	assert.throws(() => parseRateWindow("0h"), /greater than 0/);
});

test("cutoffDate：近 N 天含今天，0 表示全部历史", () => {
	assert.equal(cutoffDate(0, NOW), undefined);
	assert.equal(cutoffDate(7, NOW), "2026-11-12");
	assert.equal(cutoffDate(1, NOW), "2026-11-18");
});

test("parseUsageRange：days / all / custom 与校验错误", () => {
	const days = parseUsageRange({ days: 7 }, NOW);
	assert.deepEqual(days, {
		mode: "days",
		days: 7,
		from: "2026-11-12",
		to: "2026-11-18",
		label: "Last 7d",
	});
	assert.deepEqual(parseUsageRange({}, NOW), days);
	assert.deepEqual(parseUsageRange({ days: 0 }, NOW), { mode: "all", label: "All time" });
	assert.deepEqual(parseUsageRange({ from: "2026-01-01", to: "2026-01-31" }, NOW), {
		mode: "custom",
		from: "2026-01-01",
		to: "2026-01-31",
		label: "2026-01-01 – 2026-01-31",
	});

	assert.equal(isValidDateText("2026-02-28"), true);
	assert.equal(isValidDateText("2026-02-30"), false);
	assert.equal(isValidDateText("2026-2-3"), false);

	const code = (fn: () => unknown): string | undefined => {
		try {
			fn();
			return undefined;
		} catch (error) {
			assert.ok(error instanceof UsageRangeError);
			return error.code;
		}
	};
	assert.equal(
		code(() => parseUsageRange({ from: "2026-01-01" }, NOW)),
		"both",
	);
	assert.equal(
		code(() => parseUsageRange({ from: "", to: "2026-01-01" }, NOW)),
		"both",
	);
	assert.equal(
		code(() => parseUsageRange({ from: "2026-02-30", to: "2026-03-01" }, NOW)),
		"format",
	);
	assert.equal(
		code(() => parseUsageRange({ from: "2026/01/01", to: "2026-03-01" }, NOW)),
		"format",
	);
	assert.equal(
		code(() => parseUsageRange({ from: "2026-02-01", to: "2026-01-01" }, NOW)),
		"order",
	);
	assert.equal(
		code(() => parseUsageRange({ days: -1 }, NOW)),
		"days",
	);
});

test("renderStats 与 usageReport：范围、请求数、模型按用量降序与总计一致", () => {
	const rows = [
		dayRow(),
		dayRow({ model: "openai/gpt-5.1", input: 900, output: 100, cacheRead: 1_100, cacheWrite: 50, cost: 0.5 }),
	];
	const range = parseUsageRange({ days: 7 }, NOW);
	const requests = {
		total: 4,
		byModel: new Map([
			["deepseek/deepseek-chat", 3],
			["openai/gpt-5.1", 1],
		]),
	};
	const text = renderStats(rows, range, false, requests).join("\n");
	assert.match(text, /Token Usage · Last 7d/);
	assert.match(text, /Tokens per Day \(Input\)/);
	assert.match(text, /Requests: 4/);
	assert.match(text, /Req: 3/);

	const report = usageReport(rows, range, false, requests, 100, "/data/token-stats.db");
	assert.deepEqual(report.range, range);
	assert.equal(report.source, "/data/token-stats.db");
	assert.equal(report.rows.length, 2);
	// 总输入 = input + cacheRead + cacheWrite：第一行 1000，第二行 2050
	assert.equal(report.models.length, 2);
	// 用量降序：2050 > 1000
	assert.deepEqual(
		report.models.map((model) => model.model),
		["openai/gpt-5.1", "deepseek/deepseek-chat"],
	);
	const first = report.models[0]!;
	assert.equal(first.input, 2_050);
	assert.equal(first.hitRate, (1_100 / 2_050) * 100);
	assert.equal(first.requests, 1);
	assert.equal(first.share, (2_050 / 3_050) * 100);
	assert.equal(report.total.input, 3_050);
	assert.equal(report.total.output, 700);
	assert.equal(report.total.cost, 0.51);
	assert.equal(report.total.requests, 4);
	assert.equal(report.total.hitRate, (2_000 / 3_050) * 100);
	assert.equal(report.text, text);

	const out = usageReport(rows, range, true, requests);
	assert.equal(out.showOutput, true);
	assert.match(out.text, /Tokens per Day \(Output\)/);

	const all = usageReport([], parseUsageRange({ days: 0 }, NOW));
	assert.equal(all.range.mode, "all");
	assert.equal(all.total.requests, 0);
	assert.match(all.text, /No data\./);
});

test("renderRate 与 rateReport：每模型一行、最近用过的在前，无样本为 -", () => {
	const rows = [
		rateModelRow("new-api/opencode-go/deepseek-v4.1-flash", { lastAt: 2_000 }),
		rateModelRow("openai/gpt-5.1", { lastAt: 1_000, turns: 7, timedOutput: 2_000, timedMs: 20_000 }),
	];
	const window = parseRateWindow("1h", 0);
	const text = renderRate(rows, window, 100).join("\n");
	assert.match(text, /Token Rate · Last 1h/);
	assert.match(text, /Model\s+Avg Rate\s+Turns/);
	assert.doesNotMatch(text, /TTFT|first token/i);
	assert.match(text, /deepseek-v4\.1-flash\s+100t\/s\s+2/);
	assert.match(text, /openai\/gpt-5\.1\s+100t\/s\s+7/);
	assert.ok(text.indexOf("deepseek-v4.1-flash") < text.indexOf("gpt-5.1"));

	const report = rateReport(rows, window, 100);
	assert.equal(report.window, "1h");
	assert.equal(report.rows[0]!.avgRate, 100);
	assert.equal(report.text, text);

	const noTiming = rateReport([rateModelRow("deepseek/deepseek-chat", { timedOutput: 0, timedMs: 0 })], window);
	assert.equal(noTiming.rows[0]!.avgRate, undefined);
	assert.match(noTiming.text, /deepseek\/deepseek-chat\s+-\s+2/);

	const custom = rateReport(rows, parseRateWindow("1h30m", 0));
	assert.equal(custom.window, "1h30m");
	assert.match(custom.text, /Token Rate · Last 1h30m/);

	const empty = rateReport([], parseRateWindow("3h", 0));
	assert.match(empty.text, /No data\./);
});

test("renderRate：模型名过长时截尾，不撑破列宽", () => {
	const model = "new-api/opencode-go/deepseek-v4.1-flash";
	const lines = renderRate([rateModelRow(model)], { since: 0, label: "1h" }, 48);
	const row = lines.find((line) => line.includes("…"));
	assert.ok(row, "应当截断并带省略号");
	assert.equal(row.length, 48);
	assert.match(row, /….*v4\.1-flash/);
});
