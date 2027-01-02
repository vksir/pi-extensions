// The plugin's own names shared by its facets: the remote contracts between the session worker,
// the server and the page, and the shapes they answer. Not public API.

import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { tokenStatsPlugin } from "./plugin.ts";

// ─── 用量记录（worker → server） ───

/** 一次模型响应上报的字段；`session` 由 server 从 worker 身份补上，不从参数收。 */
export const TurnUsageFields = {
	/** 响应记录时刻（epoch ms） */
	at: int({ min: 0 }),
	provider: str({ max: 300 }),
	model: str({ max: 400 }),
	input: int({ min: 0 }),
	output: int({ min: 0 }),
	cacheRead: int({ min: 0 }),
	cacheWrite: int({ min: 0 }),
	cost: num({ min: 0 }),
	/** 响应耗时（ms）；缺失时不进速率样本 */
	durationMs: opt(int({ min: 0 })),
	/** 会话名（Pi Roam 会话即 workspace，名字改过就跟着最近一次更新） */
	sessionName: opt(str({ max: 200 })),
};

/** 一次模型响应上报。 */
export const TurnUsage = obj(TurnUsageFields);
export type TurnUsage = Static<typeof TurnUsage>;

/** 会话 worker 写用量到 server 的入口；session 取自 worker 身份（admission）。 */
export const TokenUsageFeed = tokenStatsPlugin.remote("feed", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		record: method(TurnUsage, obj({})),
	},
});

// ─── 报告形状 ───

/** 按天 × 模型的用量行；input 为未命中缓存的输入。 */
export const UsageRow = obj({
	date: str(),
	model: str(),
	input: int(),
	output: int(),
	cacheRead: int(),
	cacheWrite: int(),
	cost: num(),
});
export type UsageRow = Static<typeof UsageRow>;

/** 实际生效的用量时间范围。from/to 为本地日期 YYYY-MM-DD（含首尾）；all 时都缺省。 */
export const UsageRangeInfo = obj({
	mode: oneOf("days", "all", "custom"),
	days: opt(int({ min: 0 })),
	from: opt(str()),
	to: opt(str()),
	label: str(),
});
export type UsageRangeInfo = Static<typeof UsageRangeInfo>;

/** 单个模型在区间内的汇总。 */
export const UsageModelSummary = obj({
	model: str(),
	input: int(),
	cacheRead: int(),
	cacheWrite: int(),
	output: int(),
	cost: num(),
	share: num(),
	hitRate: opt(num()),
	requests: int(),
});
export type UsageModelSummary = Static<typeof UsageModelSummary>;

/** 区间总计。 */
export const UsageTotalSummary = obj({
	input: int(),
	cacheRead: int(),
	cacheWrite: int(),
	output: int(),
	cost: num(),
	hitRate: opt(num()),
	requests: int(),
});
export type UsageTotalSummary = Static<typeof UsageTotalSummary>;

/** `/token` 的等价报告：预设天数、全部历史或自定义起止日期。 */
export const UsageReport = obj({
	range: UsageRangeInfo,
	/** 共享 SQLite 数据库路径 */
	source: str(),
	showOutput: bool(),
	rows: arr(UsageRow),
	models: arr(UsageModelSummary),
	total: UsageTotalSummary,
	text: str(),
});
export type UsageReport = Static<typeof UsageReport>;

/** `/token rate` 的单模型行。 */
export const RateRow = obj({
	model: str(),
	lastAt: int(),
	turns: int(),
	timedOutput: int(),
	timedMs: int(),
	avgRate: opt(num()),
});
export type RateRow = Static<typeof RateRow>;

/** `/token rate` 的等价报告。 */
export const RateReport = obj({
	window: str(),
	since: int({ min: 0 }),
	label: str(),
	rows: arr(RateRow),
	text: str(),
});
export type RateReport = Static<typeof RateReport>;

/** 某会话最近一次有计时样本的输出速率。 */
export const LatestRate = obj({
	/** output / (durationMs / 1000)，token/s */
	rate: num(),
	output: int(),
	durationMs: int(),
	at: int(),
});
export type LatestRate = Static<typeof LatestRate>;

/** 没有计时样本时为 null。 */
export const LatestRateOrNull = union([LatestRate, nul()]);

/** 查询入口：已登录的人（页面）与 server 自己的代码可持有。 */
export const TokenStatsQuery = tokenStatsPlugin.remote("query", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		/** 每次响应落库后递增，页面页脚据此实时重查 latestRate（无需轮询） */
		revision: int({ min: 0 }),
	},
	methods: {
		/**
		 * 用量报告：`days` 缺省 7，0 表示全部历史；或给 `from`/`to`（YYYY-MM-DD，含首尾）自定义范围。
		 * `output` 为 true 时文本柱状图按 Output 统计。
		 */
		usage: method(
			obj({
				days: opt(int({ min: 0 })),
				from: opt(str({ max: 64 })),
				to: opt(str({ max: 64 })),
				output: opt(bool()),
			}),
			UsageReport,
		),
		/** 速率报告：`window` 缺省 1h，支持 m/h/d/all，可连写如 1h30m；只含平均输出速率与响应数。 */
		rate: method(obj({ window: opt(str({ max: 64 })) }), RateReport),
		/** 会话 `session` 最近一次有计时样本的输出速率；没有计时样本时为 null。 */
		latestRate: method(obj({ session: SessionId }), LatestRateOrNull),
	},
});

/** 速率样本行（DB 直接读出的聚合）。 */
export const RateDbRow = obj({
	model: str(),
	lastAt: int(),
	turns: int(),
	timedOutput: int(),
	timedMs: int(),
});
export type RateDbRow = Static<typeof RateDbRow>;
