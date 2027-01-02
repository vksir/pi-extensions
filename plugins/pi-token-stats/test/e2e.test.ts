// Records faux model responses from a real session worker into the shared SQLite database, then reads them
// back through the server query object the page app holds. The plugin exposes no agent tools.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { TokenStatsQuery } from "../own.ts";
import { tokenStatsPaths } from "../paths.ts";
import { shortDate } from "../report.ts";
import { openTokenStatsStore } from "../storage.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Why these cases are skipped here: `testServer` symlinks the plugin folder, which Windows may refuse without privileges. */
const skipSymlink = await (async (): Promise<string | false> => {
	const base = mkdtempSync(join(tmpdir(), "pi-token-stats-link-"));
	try {
		mkdirSync(join(base, "target"));
		await fs.symlink(join(base, "target"), join(base, "link"), "dir");
		return false;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? String(error);
		return `symlinks are not permitted here (${code}); testServer cannot link the plugin folder`;
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
})();

let dir: string;
let previousAgentDir: string | undefined;
let t: TestServer;
let h: TestHarness;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "pi-roam-token-stats-"));
	previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

it(
	"records each model response and answers the query object without adding agent tools",
	{ skip: skipSymlink },
	async () => {
		h.respond([fauxAssistantMessage([fauxText("Hello.")])]);
		const settled = await h.ask("Say hello.", context);
		assert.equal(settled.status, "done");

		// The worker's record reached the server's SQLite store before the run settled.
		const store = openTokenStatsStore(tokenStatsPaths().dbPath);
		try {
			const rows = store.dayRows();
			assert.equal(rows.length, 1);
			// The faux provider reports its own estimated usage (text tokens) and zero cost.
			assert.ok(rows[0]!.model.endsWith("/faux-1"), rows[0]!.model);
			assert.ok(rows[0]!.output > 0);
			assert.ok(rows[0]!.input + rows[0]!.cacheRead + rows[0]!.cacheWrite > 0);
			const session = store.sessionRecord(h.session);
			assert.ok(session, "the session row was written");
			assert.equal(session.turns, 1);
			assert.equal(session.usage.output, rows[0]!.output);
			// No first-token data is collected on the Pi Roam side.
			assert.equal(session.firstTokenSamples, 0);
		} finally {
			store.close();
		}

		const usage = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.usage({ days: 0 }, ctx);
		}, context);
		assert.equal(usage.range.mode, "all");
		assert.equal(usage.range.label, "All time");
		assert.equal(usage.rows.length, 1);
		assert.equal(usage.total.requests, 1);
		assert.equal(usage.models[0]!.requests, 1);
		assert.ok(usage.source.endsWith("token-stats.db"), usage.source);
		assert.match(usage.text, /Token Usage · All time/);
		assert.match(usage.text, /\/faux-1/);

		// Custom range (inclusive dates) and rate windows work through the same query object.
		const today = shortDate();
		const custom = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.usage({ from: today, to: today }, ctx);
		}, context);
		assert.equal(custom.range.mode, "custom");
		assert.equal(custom.range.from, today);
		assert.equal(custom.range.to, today);
		assert.equal(custom.rows.length, 1);
		await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			await assert.rejects(() => query.usage({ from: "2026-02-30", to: today }, ctx), /YYYY-MM-DD/);
			await assert.rejects(() => query.usage({ from: "2026-12-31", to: "2026-01-01" }, ctx), /start date/);
			await assert.rejects(() => query.usage({ from: today }, ctx), /both a start date/);
		}, context);

		const rate = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.rate({ window: "all" }, ctx);
		}, context);
		assert.equal(rate.label, "all");
		assert.equal(rate.rows.length, 1);
		assert.ok(rate.rows[0]!.model.endsWith("/faux-1"));
		assert.match(rate.text, /Token Rate · All time/);
		assert.match(rate.text, /Avg Rate/);
		assert.doesNotMatch(rate.text, /TTFT|first token/i);
		const customRate = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.rate({ window: "1h30m" }, ctx);
		}, context);
		assert.equal(customRate.window, "1h30m");
		assert.match(customRate.text, /Token Rate · Last 1h30m/);

		// latestRate reads the newest timed response of a session from the shared store.
		const seeded = openTokenStatsStore(tokenStatsPaths().dbPath);
		try {
			seeded.recordTurn({
				date: shortDate(),
				at: Date.now() + 1,
				sessionId: h.session,
				provider: "demo",
				model: "demo/model-1",
				usage: { input: 10, output: 100, cacheRead: 0, cacheWrite: 0, cost: 0.01 },
				durationMs: 2_000,
			});
		} finally {
			seeded.close();
		}
		const latest = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.latestRate({ session: h.session }, ctx);
		}, context);
		assert.ok(latest !== null);
		assert.equal(latest.output, 100);
		assert.equal(latest.durationMs, 2_000);
		assert.equal(latest.rate, 50);
		const none = await t.host.root(async (ctx) => {
			const query = await ctx.get(TokenStatsQuery, {});
			return query.latestRate({ session: "no-such-session" as typeof h.session }, ctx);
		}, context);
		assert.equal(none, null);

		// No token-stats tool namespace reaches the model's prompt.
		assert.ok(!(h.sections().get("codemode") ?? "").includes("token_stats"), "no token stats agent tools");
	},
);

it("refuses an invalid rate window with the pi extension's error", { skip: skipSymlink }, async () => {
	h.respond([fauxAssistantMessage([fauxText("Hello.")])]);
	assert.equal((await h.ask("Say hello.", context)).status, "done");
	await t.host.root(async (ctx) => {
		const query = await ctx.get(TokenStatsQuery, {});
		await assert.rejects(() => query.rate({ window: "7x" }, ctx), /unknown rate window/);
	}, context);
});
