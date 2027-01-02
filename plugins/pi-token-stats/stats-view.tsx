// The token stats app: a standard usage dashboard over the shared SQLite store. Top filters (presets + custom
// dates), KPI cards, stacked daily chart, model table, and a separate rates section with custom windows.

import { Button, Card, Container, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { messages } from "./messages.ts";
import { type RateReport, TokenStatsQuery, type UsageRangeInfo, type UsageReport } from "./own.ts";
import {
	cutoffDate,
	fmt,
	fmtCost,
	fmtInt,
	formatRate,
	parseRateWindow,
	parseUsageRange,
	shortDate,
	UsageRangeError,
	type UsageRangeErrorCode,
} from "./report.ts";
import styles from "./stats-view.module.css";

const PARAMS = {};
const NO_READ = [] as const;

type Held = Extract<ReturnType<typeof useHeld<typeof TokenStatsQuery, typeof NO_READ>>, { kind: "ready" }>["held"];

type QueryState<T> =
	| { readonly kind: "loading" }
	| { readonly kind: "ready"; readonly report: T }
	| { readonly kind: "failed"; readonly error: string };

type UsageRequest =
	| { readonly kind: "days"; readonly days: number }
	| { readonly kind: "custom"; readonly from: string; readonly to: string };

function usageArgs(request: UsageRequest, output: boolean) {
	return request.kind === "days" ? { days: request.days, output } : { from: request.from, to: request.to, output };
}

function useUsage(
	held: Held | undefined,
	request: UsageRequest,
	output: boolean,
	revision: number,
): QueryState<UsageReport> {
	const { overlap } = useAction(held);
	const run = useEffectEvent(overlap);
	const [state, setState] = useState<QueryState<UsageReport>>({ kind: "loading" });
	useEffect(() => {
		if (held === undefined) return;
		void revision;
		const abort = new AbortController();
		setState({ kind: "loading" });
		void run((ctx) => held.plain.usage(usageArgs(request, output), withAbortSignal(abort.signal, ctx))).then(
			(answer) => {
				if (abort.signal.aborted) return;
				setState(
					answer.kind === "done"
						? { kind: "ready", report: answer.value }
						: { kind: "failed", error: answer.error },
				);
			},
		);
		return () => abort.abort();
	}, [held, request, output, revision]);
	return state;
}

function useRates(held: Held | undefined, window: string, revision: number): QueryState<RateReport> {
	const { overlap } = useAction(held);
	const run = useEffectEvent(overlap);
	const [state, setState] = useState<QueryState<RateReport>>({ kind: "loading" });
	useEffect(() => {
		if (held === undefined) return;
		void revision;
		const abort = new AbortController();
		setState({ kind: "loading" });
		void run((ctx) => held.plain.rate({ window }, withAbortSignal(abort.signal, ctx))).then((answer) => {
			if (abort.signal.aborted) return;
			setState(
				answer.kind === "done" ? { kind: "ready", report: answer.value } : { kind: "failed", error: answer.error },
			);
		});
		return () => abort.abort();
	}, [held, window, revision]);
	return state;
}

function niceCeil(value: number): number {
	if (value <= 0) return 1;
	const exponent = Math.floor(Math.log10(value));
	const base = 10 ** exponent;
	const fraction = value / base;
	const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
	return nice * base;
}

function RangeErrorText({ code }: { readonly code: UsageRangeErrorCode }) {
	const { t } = useMessages(messages);
	switch (code) {
		case "both":
			return <ErrorLine text={t("rangeErrorBoth")} />;
		case "format":
			return <ErrorLine text={t("rangeErrorFormat")} />;
		case "order":
			return <ErrorLine text={t("rangeErrorOrder")} />;
		default:
			return <ErrorLine text={t("rangeErrorDays")} />;
	}
}

const RANGES = [
	{ days: 7, key: "last7" },
	{ days: 30, key: "last30" },
	{ days: 0, key: "allTime" },
] as const;

const RATE_WINDOWS = [
	{ window: "1h", key: "window1h" },
	{ window: "3h", key: "window3h" },
	{ window: "7d", key: "window7d" },
	{ window: "all", key: "windowAll" },
] as const;

export function TokenStatsAppView() {
	const { t } = useMessages(messages);
	const hold = useHeld(TokenStatsQuery, PARAMS, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;

	const [request, setRequest] = useState<UsageRequest>({ kind: "days", days: 7 });
	const [output, setOutput] = useState(false);
	const [fromDate, setFromDate] = useState(() => cutoffDate(7) ?? "");
	const [toDate, setToDate] = useState(() => shortDate());
	const [rangeError, setRangeError] = useState<UsageRangeErrorCode | undefined>();

	const [rateWindow, setRateWindow] = useState("1h");
	const [windowDraft, setWindowDraft] = useState("");
	const [windowError, setWindowError] = useState(false);
	const [revision, setRevision] = useState(0);

	const usage = useUsage(held, request, output, revision);
	const rates = useRates(held, rateWindow, revision);

	const choosePreset = (days: number) => {
		setRangeError(undefined);
		setRequest({ kind: "days", days });
		if (days > 0) {
			setFromDate(cutoffDate(days) ?? "");
			setToDate(shortDate());
		}
	};

	const applyCustomRange = () => {
		if (!fromDate.trim() || !toDate.trim()) {
			setRangeError("both");
			return;
		}
		try {
			const range = parseUsageRange({ from: fromDate, to: toDate });
			setRangeError(undefined);
			setRequest({ kind: "custom", from: range.from ?? "", to: range.to ?? "" });
		} catch (error) {
			setRangeError(error instanceof UsageRangeError ? error.code : "format");
		}
	};

	const applyCustomWindow = () => {
		const text = windowDraft.trim();
		if (!text) {
			setWindowError(true);
			return;
		}
		try {
			parseRateWindow(text);
			setWindowError(false);
			setRateWindow(text);
		} catch {
			setWindowError(true);
		}
	};

	const unavailable =
		hold.kind === "unavailable" ? hold.why || t("loadFailed") : hold.kind === "failed" ? hold.error : undefined;
	const sourceText = usage.kind === "ready" ? t("dataSource", usage.report.source) : t("sharedNote");

	return (
		<Container className={styles.page} data-token-stats="">
			<Stack gap="medium">
				<header className={styles.header} data-token-stats-header="">
					<Stack gap="xxSmall">
						<Heading level={1} size={2} data-token-stats-title="">
							{t("appTitle")}
						</Heading>
						<Text className={styles.muted} data-token-stats-source="">
							{sourceText}
						</Text>
					</Stack>
					<Button
						data-token-stats-refresh="all"
						hierarchy="secondary"
						onClick={() => setRevision((value) => value + 1)}
					>
						{t("refresh")}
					</Button>
				</header>

				{unavailable !== undefined ? (
					<ErrorLine text={unavailable} />
				) : (
					<>
						<section className={styles.panel} data-token-stats-filters="">
							<Stack gap="small">
								<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
									<Text className={styles.filterLabel}>{t("filterRange")}</Text>
									<fieldset className={styles.group} aria-label={t("filterRange")}>
										{RANGES.map((range) => {
											const active = request.kind === "days" && request.days === range.days;
											return (
												<Button
													key={range.days}
													data-token-stats-range={range.days}
													aria-pressed={active}
													density="compact"
													hierarchy={active ? "secondary" : "tertiary"}
													onClick={() => choosePreset(range.days)}
												>
													{t(range.key)}
												</Button>
											);
										})}
									</fieldset>
									<span className={styles.divider} aria-hidden="true" />
									<label className={styles.dateField}>
										<span className={styles.dateLabel}>{t("fromDate")}</span>
										<input
											aria-label={t("fromDate")}
											className={styles.dateInput}
											data-token-stats-from=""
											type="date"
											value={fromDate}
											onChange={(event) => {
												setFromDate(event.target.value);
												setRangeError(undefined);
											}}
										/>
									</label>
									<label className={styles.dateField}>
										<span className={styles.dateLabel}>{t("toDate")}</span>
										<input
											aria-label={t("toDate")}
											className={styles.dateInput}
											data-token-stats-to=""
											type="date"
											value={toDate}
											onChange={(event) => {
												setToDate(event.target.value);
												setRangeError(undefined);
											}}
										/>
									</label>
									<Button
										data-token-stats-apply-range=""
										density="compact"
										hierarchy={request.kind === "custom" ? "secondary" : "tertiary"}
										aria-pressed={request.kind === "custom"}
										onClick={applyCustomRange}
									>
										{t("apply")}
									</Button>
								</Stack>
								{rangeError !== undefined ? (
									<div data-token-stats-range-error="">
										<RangeErrorText code={rangeError} />
									</div>
								) : null}
								{usage.kind === "ready" ? <RangeSummary range={usage.report.range} /> : null}
							</Stack>
						</section>

						<UsageBody state={usage} showOutput={output} onShowOutput={setOutput} />

						<section className={styles.panel} data-token-stats-rate="">
							<Stack gap="small">
								<Stack gap="xxSmall">
									<Heading level={2} size={3}>
										{t("rateTitle")}
									</Heading>
									<Text className={styles.muted}>{t("rateSubtitle")}</Text>
								</Stack>
								<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
									<fieldset className={styles.group} aria-label={t("rateTitle")}>
										{RATE_WINDOWS.map((entry) => {
											const active = rateWindow === entry.window;
											return (
												<Button
													key={entry.window}
													data-token-stats-window={entry.window}
													aria-pressed={active}
													density="compact"
													hierarchy={active ? "secondary" : "tertiary"}
													onClick={() => {
														setRateWindow(entry.window);
														setWindowDraft("");
														setWindowError(false);
													}}
												>
													{t(entry.key)}
												</Button>
											);
										})}
									</fieldset>
									<span className={styles.divider} aria-hidden="true" />
									<input
										aria-label={t("customWindowLabel")}
										className={styles.textInput}
										data-token-stats-window-input=""
										placeholder={t("customWindowPlaceholder")}
										type="text"
										value={windowDraft}
										onChange={(event) => {
											setWindowDraft(event.target.value);
											setWindowError(false);
										}}
										onKeyDown={(event) => {
											if (event.key === "Enter") applyCustomWindow();
										}}
									/>
									<Button
										data-token-stats-apply-window=""
										density="compact"
										hierarchy="tertiary"
										onClick={applyCustomWindow}
									>
										{t("apply")}
									</Button>
								</Stack>
								{windowError ? (
									<div data-token-stats-window-error="">
										<ErrorLine text={t("rateInvalidWindow")} />
									</div>
								) : null}
								<RateBody state={rates} />
							</Stack>
						</section>
					</>
				)}
			</Stack>
		</Container>
	);
}

function RangeSummary({ range }: { readonly range: UsageRangeInfo }) {
	const { t } = useMessages(messages);
	const text =
		range.mode === "all"
			? t("rangeSummaryAll")
			: range.mode === "custom"
				? t("rangeSummaryCustom", range.from ?? "", range.to ?? "")
				: t("rangeSummaryDays", range.days ?? 0, range.from ?? "", range.to ?? "");
	return (
		<Text className={styles.muted} data-token-stats-range-summary="">
			{text}
		</Text>
	);
}

function UsageBody({
	state,
	showOutput,
	onShowOutput,
}: {
	readonly state: QueryState<UsageReport>;
	readonly showOutput: boolean;
	readonly onShowOutput: (value: boolean) => void;
}) {
	const { t } = useMessages(messages);
	if (state.kind === "loading") return <Text className={styles.muted}>{t("loading")}</Text>;
	if (state.kind === "failed") return <ErrorLine text={state.error} />;
	const { report } = state;
	const hit = report.total.hitRate === undefined ? "-" : `${report.total.hitRate.toFixed(2)}%`;
	return (
		<Stack gap="medium">
			<section className={styles.kpis} aria-label={t("usageTitle")} data-token-stats-kpis="">
				<Card
					data-token-stats-kpi="input"
					label={t("kpiInput")}
					value={fmt(report.total.input)}
					description={t("kpiInputHint")}
				/>
				<Card
					data-token-stats-kpi="output"
					label={t("kpiOutput")}
					value={fmt(report.total.output)}
					description={t("kpiOutputHint")}
				/>
				<Card
					data-token-stats-kpi="cacheHit"
					label={t("kpiCacheHit")}
					value={hit}
					description={t("kpiCacheHitHint")}
				/>
				<Card
					data-token-stats-kpi="cost"
					label={t("kpiCost")}
					value={fmtCost(report.total.cost)}
					description={t("kpiCostHint")}
				/>
				<Card
					data-token-stats-kpi="requests"
					label={t("kpiRequests")}
					value={fmtInt(report.total.requests)}
					description={t("kpiRequestsHint")}
				/>
			</section>

			<section className={styles.panel} data-token-stats-chart-panel="">
				<Stack direction="row" gap="small" align="center" wrap="wrap">
					<Heading level={2} size={3}>
						{t("chartTitle")}
					</Heading>
					<fieldset className={styles.group} aria-label={t("chartTitle")}>
						<Button
							data-token-stats-metric="input"
							aria-pressed={!showOutput}
							density="compact"
							hierarchy={!showOutput ? "secondary" : "tertiary"}
							onClick={() => onShowOutput(false)}
						>
							{t("chartMetricInput")}
						</Button>
						<Button
							data-token-stats-metric="output"
							aria-pressed={showOutput}
							density="compact"
							hierarchy={showOutput ? "secondary" : "tertiary"}
							onClick={() => onShowOutput(true)}
						>
							{t("chartMetricOutput")}
						</Button>
					</fieldset>
				</Stack>
				<UsageChart report={report} />
			</section>

			<section className={styles.panel} data-token-stats-models-panel="">
				<Heading level={2} size={3}>
					{t("modelsTitle")}
				</Heading>
				<ModelsTable report={report} />
			</section>
		</Stack>
	);
}

interface DayAggregate {
	readonly date: string;
	readonly input: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly output: number;
}

function UsageChart({ report }: { readonly report: UsageReport }) {
	const { t } = useMessages(messages);
	const showOutput = report.showOutput;
	const days = useMemo(() => {
		const byDate = new Map<
			string,
			{ date: string; input: number; cacheRead: number; cacheWrite: number; output: number }
		>();
		for (const row of report.rows) {
			let day = byDate.get(row.date);
			if (day === undefined) {
				day = { date: row.date, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
				byDate.set(row.date, day);
			}
			day.input += row.input;
			day.cacheRead += row.cacheRead;
			day.cacheWrite += row.cacheWrite;
			day.output += row.output;
		}
		return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
	}, [report.rows]);

	if (days.length === 0) {
		return (
			<Text className={styles.muted} data-token-stats-chart-empty="">
				{t("chartEmpty")}
			</Text>
		);
	}

	const metricValue = (day: DayAggregate) => (showOutput ? day.output : day.input + day.cacheRead + day.cacheWrite);
	const maxValue = days.reduce((highest, day) => Math.max(highest, metricValue(day)), 0);
	const axisTop = niceCeil(maxValue);
	const ticks = [0, 0.25, 0.5, 0.75, 1];
	const labelEvery = Math.max(1, Math.ceil(days.length / 10));
	const metricLabel = showOutput ? t("chartMetricOutput") : t("chartMetricInput");

	return (
		<div
			aria-label={t("chartLabel", metricLabel)}
			className={styles.chart}
			data-metric={showOutput ? "output" : "input"}
			data-token-stats-chart=""
			role="img"
		>
			<div className={styles.yAxis} aria-hidden="true">
				{[...ticks].reverse().map((fraction) => (
					<span key={fraction} className={styles.yTick}>
						{fmt(axisTop * fraction)}
					</span>
				))}
			</div>
			<div className={styles.plot}>
				{ticks.map((fraction) => (
					<span
						key={fraction}
						className={styles.gridLine}
						style={{ insetBlockEnd: `${fraction * 100}%` }}
						aria-hidden="true"
					/>
				))}
				<div className={styles.barRow}>
					{days.map((day) => {
						const segments = showOutput
							? [{ key: "output", value: day.output, label: t("legendOutput") }]
							: [
									{ key: "input", value: day.input, label: t("legendInput") },
									{ key: "cacheRead", value: day.cacheRead, label: t("legendCacheRead") },
									{ key: "cacheWrite", value: day.cacheWrite, label: t("legendCacheWrite") },
								];
						const total = segments.reduce((sum, segment) => sum + segment.value, 0);
						const height = total > 0 ? Math.max(1, (total / axisTop) * 100) : 0;
						return (
							<div
								key={day.date}
								className={styles.barColumn}
								data-token-stats-bar={day.date}
								title={t("barTotalTooltip", day.date, fmt(total))}
							>
								{total > 0 ? (
									<div className={styles.barStack} style={{ blockSize: `${height}%` }}>
										{segments.map((segment) =>
											segment.value > 0 ? (
												<span
													key={segment.key}
													className={`${styles.segment} ${styles[`seg_${segment.key}` as const]}`}
													data-token-stats-segment={segment.key}
													style={{ blockSize: `${(segment.value / total) * 100}%` }}
													title={t("barTooltip", day.date, segment.label, fmt(segment.value))}
												/>
											) : null,
										)}
									</div>
								) : null}
							</div>
						);
					})}
				</div>
			</div>
			<div className={styles.xAxis} aria-hidden="true">
				{days.map((day, index) => (
					<span key={day.date} className={styles.xLabel}>
						{index % labelEvery === 0 || index === days.length - 1 ? day.date.slice(5) : ""}
					</span>
				))}
			</div>
			<div className={styles.legend} data-token-stats-legend="">
				{showOutput ? (
					<span className={styles.legendItem}>
						<span className={`${styles.swatch} ${styles.seg_output}`} />
						{t("legendOutput")}
					</span>
				) : (
					<>
						<span className={styles.legendItem}>
							<span className={`${styles.swatch} ${styles.seg_input}`} />
							{t("legendInput")}
						</span>
						<span className={styles.legendItem}>
							<span className={`${styles.swatch} ${styles.seg_cacheRead}`} />
							{t("legendCacheRead")}
						</span>
						<span className={styles.legendItem}>
							<span className={`${styles.swatch} ${styles.seg_cacheWrite}`} />
							{t("legendCacheWrite")}
						</span>
					</>
				)}
			</div>
		</div>
	);
}

function ModelsTable({ report }: { readonly report: UsageReport }) {
	const { t } = useMessages(messages);
	if (report.models.length === 0) {
		return (
			<Text className={styles.muted} data-token-stats-models-empty="">
				{t("modelEmpty")}
			</Text>
		);
	}
	const totalHit = report.total.hitRate === undefined ? "-" : `${report.total.hitRate.toFixed(2)}%`;
	return (
		<div className={styles.tableWrap}>
			<table className={styles.table} data-token-stats-models="">
				<thead>
					<tr>
						<th>{t("colModel")}</th>
						<th className={styles.num}>{t("colShare")}</th>
						<th className={styles.num}>{t("colInput")}</th>
						<th className={styles.num}>{t("colOutput")}</th>
						<th className={styles.num}>{t("colCacheHit")}</th>
						<th className={styles.num}>{t("colCost")}</th>
						<th className={styles.num}>{t("colRequests")}</th>
					</tr>
				</thead>
				<tbody>
					{report.models.map((model) => (
						<tr key={model.model} data-token-stats-model={model.model}>
							<td className={styles.modelCell} title={model.model}>
								{model.model}
							</td>
							<td>
								<div className={styles.share}>
									<span className={styles.shareTrack} aria-hidden="true">
										<span
											className={styles.shareFill}
											style={{ inlineSize: `${Math.min(100, Math.max(0, model.share))}%` }}
										/>
									</span>
									<span className={styles.shareValue}>{model.share.toFixed(1)}%</span>
								</div>
							</td>
							<td className={styles.num}>{fmt(model.input)}</td>
							<td className={styles.num}>{fmt(model.output)}</td>
							<td className={styles.num}>
								{model.hitRate === undefined ? "-" : `${model.hitRate.toFixed(2)}%`}
							</td>
							<td className={styles.num}>{fmtCost(model.cost)}</td>
							<td className={styles.num}>{fmtInt(model.requests)}</td>
						</tr>
					))}
				</tbody>
				<tfoot>
					<tr data-token-stats-total="">
						<td>{t("totalRow")}</td>
						<td className={styles.num}>{report.total.input > 0 ? "100.0%" : "-"}</td>
						<td className={styles.num}>{fmt(report.total.input)}</td>
						<td className={styles.num}>{fmt(report.total.output)}</td>
						<td className={styles.num}>{totalHit}</td>
						<td className={styles.num}>{fmtCost(report.total.cost)}</td>
						<td className={styles.num}>{fmtInt(report.total.requests)}</td>
					</tr>
				</tfoot>
			</table>
		</div>
	);
}

function RateBody({ state }: { readonly state: QueryState<RateReport> }) {
	const { t } = useMessages(messages);
	if (state.kind === "loading") return <Text className={styles.muted}>{t("loading")}</Text>;
	if (state.kind === "failed") return <ErrorLine text={state.error} />;
	const { report } = state;
	return (
		<Stack gap="xSmall">
			<Text className={styles.muted} data-token-stats-rate-window="">
				{t("rateWindowCurrent", report.window)}
			</Text>
			{report.rows.length === 0 ? (
				<Text className={styles.muted} data-token-stats-rate-empty="">
					{t("rateEmpty")}
				</Text>
			) : (
				<div className={styles.tableWrap}>
					<table className={`${styles.table} ${styles.rateTable}`} data-token-stats-rates="">
						<thead>
							<tr>
								<th>{t("colModel")}</th>
								<th className={styles.num}>{t("colRate")}</th>
								<th className={styles.num}>{t("colTurns")}</th>
							</tr>
						</thead>
						<tbody>
							{report.rows.map((row) => (
								<tr key={row.model} data-token-stats-rate-model={row.model}>
									<td className={styles.modelCell} title={row.model}>
										{row.model}
									</td>
									<td className={styles.num}>{row.avgRate === undefined ? "-" : formatRate(row.avgRate)}</td>
									<td className={styles.num}>{fmtInt(row.turns)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Stack>
	);
}
