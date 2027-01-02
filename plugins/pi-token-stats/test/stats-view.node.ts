// Node-side setup for the component test (`// roam-test: server test/stats-view.node.ts`): points
// PI_CODING_AGENT_DIR at a temporary folder and seeds the shared SQLite database before the server starts.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tokenStatsPaths } from "../paths.ts";
import { shortDate } from "../report.ts";
import { openTokenStatsStore } from "../storage.ts";

export function server() {
	const dir = mkdtempSync(join(tmpdir(), "pi-token-stats-view-"));
	const store = openTokenStatsStore(tokenStatsPaths({ PI_CODING_AGENT_DIR: dir }).dbPath);
	try {
		store.recordTurn({
			date: shortDate(),
			at: Date.now(),
			sessionId: "s1",
			sessionName: "Demo",
			provider: "demo",
			model: "demo/model-1",
			usage: { input: 100, output: 50, cacheRead: 900, cacheWrite: 10, cost: 0.12 },
			durationMs: 2_000,
		});
	} finally {
		store.close();
	}
	return {
		// The pi-env daemon the SSH hosts need is not set up for a plugin's own test run on Windows.
		options: { leaveOut: ["ssh"] },
		env: { PI_CODING_AGENT_DIR: dir },
		close: () => rmSync(dir, { recursive: true, force: true }),
	};
}
