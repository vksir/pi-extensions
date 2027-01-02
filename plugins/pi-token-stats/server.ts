// The plugin on the server: the shared SQLite store (opened once per server, closed with it), the
// worker's usage feed, and the query object the page holds.

import { allow, constant, defineFacet, deny, invalid, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { importLegacyCache } from "./legacy.ts";
import { TokenStatsDatabase } from "./own.server.ts";
import { TokenStatsQuery, TokenUsageFeed } from "./own.ts";
import { tokenStatsPaths } from "./paths.ts";
import {
	parseRateWindow,
	parseUsageRange,
	type RateReportData,
	rateReport,
	shortDate,
	type UsageReportData,
	usageReport,
} from "./report.ts";
import { openTokenStatsStore } from "./storage.ts";

/** A session worker's own feed calls only; the session comes from its identity, never from the payload. */
function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker"
			? allow({ session: principal.session })
			: deny("token-stats: a session's worker only"),
	);
}

/** Signed-in people (the app page) and the server's own code; no session worker needs it. */
function personOrServer(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "person" || principal.kind === "server"
			? allow({})
			: deny("token-stats: a signed-in person or the server only"),
	);
}

export default defineFacet((host) => {
	// The shared SQLite database: opened once for the server's life, closed with the plugin object.
	host.serve(
		TokenStatsDatabase,
		(_params, self) => {
			const paths = tokenStatsPaths();
			const revision = self.writable(0);
			const store = self.open(
				async () => {
					const opened = openTokenStatsStore(paths.dbPath);
					// 临时：旧 JSON 缓存的静默迁移（与 pi 扩展共用同一个库与标记）。
					importLegacyCache(opened, paths.legacyPath);
					return opened;
				},
				(opened) => opened.close(),
			);
			return {
				record: async (turn) => {
					const usage = {
						input: turn.input,
						output: turn.output,
						cacheRead: turn.cacheRead,
						cacheWrite: turn.cacheWrite,
						cost: turn.cost,
					};
					store.value.recordTurn({
						date: shortDate(new Date(turn.at)),
						at: turn.at,
						sessionId: turn.session,
						...(turn.sessionName === undefined ? {} : { sessionName: turn.sessionName }),
						provider: turn.provider,
						model: turn.model,
						usage,
						...(turn.durationMs === undefined ? {} : { durationMs: turn.durationMs }),
					});
					revision.set(revision.value + 1);
					return {};
				},
				dayRows: async ({ from, to }) => store.value.dayRows(from, to),
				rateRows: async ({ since }) => store.value.rateRows(since),
				latestRate: async ({ session }) => {
					const row = store.value.latestRate(session);
					return row === undefined
						? null
						: {
								rate: row.output / (row.durationMs / 1000),
								output: row.output,
								durationMs: row.durationMs,
								at: row.at,
							};
				},
				turnCounts: async ({ from, to }) => {
					const counts = store.value.turnCounts(from, to);
					return { total: counts.total, byModel: [...counts.byModel].map(([model, turns]) => ({ model, turns })) };
				},
				revision: self.derive([revision], ([value]) => value),
			};
		},
		{ untraced: true },
	);

	host.serve(
		TokenUsageFeed,
		(_params, _principal, { session }, self) => {
			const database = self.get(TokenStatsDatabase, {});
			return {
				record: async (turn, ctx) => {
					await database.record({ session, ...turn }, ctx);
					return {};
				},
			};
		},
		{ admit: workerOnly },
	);

	host.serve(
		TokenStatsQuery,
		(_params, _principal, _admitted, self) => {
			const database = self.get(TokenStatsDatabase, {});
			return {
				revision: self.derive([database.revision], ([value]) => value),
				usage: async ({ days, from, to, output }, ctx): Promise<UsageReportData> => {
					let range: ReturnType<typeof parseUsageRange>;
					try {
						range = parseUsageRange({
							...(days === undefined ? {} : { days }),
							...(from === undefined ? {} : { from }),
							...(to === undefined ? {} : { to }),
						});
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : String(error));
					}
					const bounds = {
						...(range.from === undefined ? {} : { from: range.from }),
						...(range.to === undefined ? {} : { to: range.to }),
					};
					const rows = await database.dayRows(bounds, ctx);
					const counts = await database.turnCounts(bounds, ctx);
					return usageReport(
						rows,
						range,
						output ?? false,
						{ total: counts.total, byModel: new Map(counts.byModel.map((row) => [row.model, row.turns])) },
						100,
						tokenStatsPaths().dbPath,
					);
				},
				rate: async ({ window: windowText }, ctx): Promise<RateReportData> => {
					let window: ReturnType<typeof parseRateWindow>;
					try {
						window = parseRateWindow(windowText ?? "");
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : String(error));
					}
					const rows = await database.rateRows({ since: window.since }, ctx);
					return rateReport(rows, window);
				},
				latestRate: async ({ session }, ctx) => database.latestRate({ session }, ctx),
			};
		},
		{ admit: personOrServer },
	);
});
