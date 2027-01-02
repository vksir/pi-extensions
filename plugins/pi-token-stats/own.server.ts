// The server-local database contract. Raw SQLite rows stay inside the server facet.

import { arr, int, method, obj, opt, SessionId, str } from "@earendil-works/pi-roam/v1";
import { LatestRateOrNull, RateDbRow, TurnUsageFields, UsageRow } from "./own.ts";
import { tokenStatsPlugin } from "./plugin.ts";

/** One recorded model response, with the session supplied by the worker's admission. */
export const StoredTurn = obj({ session: SessionId, ...TurnUsageFields });

/** Request counts in a date range: total turns and turns per model. */
const RequestCounts = obj({
	total: int({ min: 0 }),
	byModel: arr(obj({ model: str(), turns: int({ min: 0 }) })),
});

/** The plugin's SQLite store (shared with the pi agent extension). */
export const TokenStatsDatabase = tokenStatsPlugin.local("database", {
	version: 2,
	params: {},
	members: {
		/** Writes one response into `turn`, `day_model` and `session` in one transaction. */
		record: method(StoredTurn, obj({})),
		/** `day_model` rows in `[from, to]` (either omitted: open bound). */
		dayRows: method(obj({ from: opt(str()), to: opt(str()) }), arr(UsageRow)),
		/** Time-window aggregates per model, most recently used first. */
		rateRows: method(obj({ since: int({ min: 0 }) }), arr(RateDbRow)),
		/** Latest timed response of one session; null when it has none. */
		latestRate: method(obj({ session: SessionId }), LatestRateOrNull),
		/** Turn (request) counts in `[from, to]` by local date (either omitted: open bound). */
		turnCounts: method(obj({ from: opt(str()), to: opt(str()) }), RequestCounts),
		/** Incremented on every recorded response, so pages can re-query live. */
		revision: int({ min: 0 }),
	},
});
