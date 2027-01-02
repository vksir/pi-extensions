import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { importLegacyCache } from "../legacy.ts";
import { tokenStatsPaths } from "../paths.ts";
import { averageFirstTokenMs, averageOutputRate } from "../session-usage.ts";
import { openTokenStatsStore, type TurnInput } from "../storage.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-token-stats-plugin-"));
}

function turn(overrides: Partial<TurnInput> = {}): TurnInput {
	return {
		date: "2026-11-18",
		at: 1_000,
		sessionId: "session-1",
		sessionName: "会话一",
		provider: "deepseek",
		model: "deepseek/deepseek-chat",
		usage: { input: 10, output: 100, cacheRead: 900, cacheWrite: 0, cost: 0.01 },
		durationMs: 1_000,
		...overrides,
	};
}

test("tokenStatsPaths：默认 ~/.pi/agent，尊重 PI_CODING_AGENT_DIR 与 ~ 展开", () => {
	const home = "/home/ann";
	const fallback = tokenStatsPaths({}, home);
	assert.equal(fallback.dbPath, join(home, ".pi", "agent", "pi-token-stats", "token-stats.db"));
	assert.equal(fallback.legacyPath, join(home, ".pi", "agent", "token-stats.json"));

	const configured = tokenStatsPaths({ PI_CODING_AGENT_DIR: "/data/pi-agent" }, home);
	assert.equal(configured.dir, join("/data/pi-agent", "pi-token-stats"));
	assert.equal(configured.dbPath, join("/data/pi-agent", "pi-token-stats", "token-stats.db"));
	assert.equal(configured.legacyPath, join("/data/pi-agent", "token-stats.json"));

	const tilde = tokenStatsPaths({ PI_CODING_AGENT_DIR: "~/custom/agent" }, home);
	assert.equal(tilde.dbPath, join(home, "custom", "agent", "pi-token-stats", "token-stats.db"));
});

test("recordTurn：一轮响应同时写 turn / day_model / session 三处", () => {
	const dir = tempDir();
	const dbPath = join(dir, "pi-token-stats", "token-stats.db");
	const store = openTokenStatsStore(dbPath);
	try {
		store.recordTurn(turn());
		store.recordTurn(
			turn({
				date: "2026-11-19",
				at: 2_000,
				usage: { input: 20, output: 300, cacheRead: 1_800, cacheWrite: 0, cost: 0.02 },
				durationMs: 3_000,
			}),
		);

		const rows = store.dayRows();
		assert.equal(rows.length, 2);
		assert.deepEqual(rows[0], {
			date: "2026-11-18",
			model: "deepseek/deepseek-chat",
			input: 10,
			output: 100,
			cacheRead: 900,
			cacheWrite: 0,
			cost: 0.01,
		});
		assert.deepEqual(
			store.dayRows("2026-11-19").map((row) => row.date),
			["2026-11-19"],
		);

		const session = store.sessionRecord("session-1");
		assert.ok(session);
		assert.equal(session.turns, 2);
		assert.equal(session.usage.output, 400);
		assert.equal(session.timedOutput, 400);
		assert.equal(session.timedMs, 4_000);
		assert.equal(session.firstTokenSamples, 0);
		assert.equal(averageOutputRate(session), 100);
		assert.equal(averageFirstTokenMs(session), undefined);

		assert.deepEqual(store.rateRows(0), [
			{
				model: "deepseek/deepseek-chat",
				lastAt: 2_000,
				turns: 2,
				timedOutput: 400,
				timedMs: 4_000,
			},
		]);
		assert.deepEqual(store.rateRows(2_001), []);

		const raw = new DatabaseSync(dbPath, { readOnly: true });
		try {
			assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM turn").get() as { n: number }).n, 2);
			const row = raw
				.prepare("SELECT session_id, provider, model, duration_ms, first_token_ms FROM turn WHERE at = 2_000")
				.get() as Record<string, unknown>;
			assert.deepEqual(
				{ ...row },
				{
					session_id: "session-1",
					provider: "deepseek",
					model: "deepseek/deepseek-chat",
					duration_ms: 3_000,
					first_token_ms: null,
				},
			);
		} finally {
			raw.close();
		}
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("rateRows：按模型分组，没有耗时或没有输出的响应不进速率样本", () => {
	const dir = tempDir();
	const store = openTokenStatsStore(join(dir, "pi-token-stats", "token-stats.db"));
	try {
		store.recordTurn(turn({ at: 1_000, durationMs: undefined }));
		store.recordTurn(
			turn({
				at: 2_000,
				usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
				durationMs: 2_000,
			}),
		);
		store.recordTurn(turn({ at: 3_000, model: "openai/gpt-5.1", durationMs: 2_000 }));

		assert.deepEqual(store.rateRows(0), [
			{
				model: "openai/gpt-5.1",
				lastAt: 3_000,
				turns: 1,
				timedOutput: 100,
				timedMs: 2_000,
			},
			{
				model: "deepseek/deepseek-chat",
				lastAt: 2_000,
				turns: 2,
				timedOutput: 0,
				timedMs: 0,
			},
		]);
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("importLegacyCache：旧 JSON 静默导入一次，先备份不删旧文件", () => {
	const dir = tempDir();
	const legacyPath = join(dir, "token-stats.json");
	const legacyText = JSON.stringify({
		version: 2,
		byDate: {
			"2026-11-18": {
				models: {
					"deepseek/deepseek-chat": { input: 5_000, output: 4_200, cacheRead: 95_000, cacheWrite: 0, cost: 0.09 },
				},
			},
		},
		sessions: {
			"legacy-session": {
				name: "旧会话",
				firstActiveAt: 1_700_000_000_000,
				lastActiveAt: 1_700_000_100_000,
				turns: 4,
				usage: { input: 5_000, output: 4_200, cacheRead: 95_000, cacheWrite: 0, cost: 0.09 },
				timedOutput: 4_200,
				timedMs: 120_000,
				firstTokenMs: 3_600,
				firstTokenSamples: 4,
			},
		},
	});
	writeFileSync(legacyPath, legacyText);

	const store = openTokenStatsStore(join(dir, "pi-token-stats", "token-stats.db"));
	try {
		importLegacyCache(store, legacyPath);
		assert.equal(store.hasMeta("legacy_json_imported"), true);
		assert.equal(readFileSync(`${legacyPath}.bak`, "utf-8"), legacyText);
		assert.equal(readFileSync(legacyPath, "utf-8"), legacyText);
		assert.equal(store.dayRows()[0]!.output, 4_200);
		assert.equal(store.sessionRecord("legacy-session")?.turns, 4);

		importLegacyCache(store, legacyPath);
		assert.equal(store.dayRows()[0]!.output, 4_200);
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("latestRate：取该会话最新一条有计时样本的响应，忽略无耗时/空输出", () => {
	const dir = tempDir();
	const store = openTokenStatsStore(join(dir, "pi-token-stats", "token-stats.db"));
	try {
		assert.equal(store.latestRate("session-1"), undefined);
		store.recordTurn(
			turn({ at: 1_000, usage: { input: 1, output: 100, cacheRead: 0, cacheWrite: 0, cost: 0 }, durationMs: 2_000 }),
		);
		assert.deepEqual(store.latestRate("session-1"), { at: 1_000, output: 100, durationMs: 2_000 });
		// 更晚但没有耗时、或输出为 0 的记录不覆盖
		store.recordTurn(turn({ at: 2_000, durationMs: undefined }));
		store.recordTurn(
			turn({ at: 3_000, usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, durationMs: 1_000 }),
		);
		assert.deepEqual(store.latestRate("session-1"), { at: 1_000, output: 100, durationMs: 2_000 });
		// 另一会话互不影响
		assert.equal(store.latestRate("other"), undefined);
		store.recordTurn(
			turn({
				sessionId: "other",
				at: 4_000,
				usage: { input: 1, output: 60, cacheRead: 0, cacheWrite: 0, cost: 0 },
				durationMs: 1_500,
			}),
		);
		assert.deepEqual(store.latestRate("other"), { at: 4_000, output: 60, durationMs: 1_500 });
		assert.deepEqual(store.latestRate("session-1"), { at: 1_000, output: 100, durationMs: 2_000 });
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("dayRows/turnCounts：日期范围含首尾，按本地日期边界计数", () => {
	const dir = tempDir();
	const store = openTokenStatsStore(join(dir, "pi-token-stats", "token-stats.db"));
	try {
		const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute, 0, 0).getTime();
		store.recordTurn(turn({ date: "2026-11-18", at: at(18, 0), model: "a/one" }));
		store.recordTurn(turn({ date: "2026-11-18", at: at(18, 23, 59), model: "a/one" }));
		store.recordTurn(turn({ date: "2026-11-19", at: at(19, 0), model: "b/two" }));
		store.recordTurn(turn({ date: "2026-11-20", at: at(20, 12), model: "b/two" }));

		assert.deepEqual(
			store.dayRows("2026-11-18", "2026-11-19").map((row) => [row.date, row.model]),
			[
				["2026-11-18", "a/one"],
				["2026-11-19", "b/two"],
			],
		);
		assert.deepEqual(
			store.dayRows(undefined, "2026-11-18").map((row) => row.date),
			["2026-11-18"],
		);
		assert.deepEqual(
			store.dayRows("2026-11-20").map((row) => row.date),
			["2026-11-20"],
		);

		const counts = store.turnCounts("2026-11-18", "2026-11-19");
		assert.equal(counts.total, 3);
		assert.deepEqual(Object.fromEntries(counts.byModel), { "a/one": 2, "b/two": 1 });
		const all = store.turnCounts();
		assert.equal(all.total, 4);
		assert.deepEqual(Object.fromEntries(all.byModel), { "a/one": 2, "b/two": 2 });
		assert.equal(store.turnCounts("2026-11-21", "2026-11-22").total, 0);
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
