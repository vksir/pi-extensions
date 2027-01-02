// The finish rule of the watch (`watcher.ts`), pure: the state a session's summary says at one look, and which
// tasks finished between two looks. No server and no page: rows are plain values.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { settleEvents, snapshot, stateOf, type Watched, type WatchRow } from "../watcher.ts";

/** A session id of the test's own: the rule passes ids through. */
function id(text: string): SessionId {
	return text as SessionId;
}

/** A session's summary as the sessions plugin publishes it (`SessionSummary`). */
function summary(run: "idle" | "busy" | "failed" | "stopped", busy: number, answeredAt: number) {
	return { run, reason: run === "failed" ? "model_error" : undefined, busy, answeredAt, main: "1" };
}

/** One row of the watch Selection. */
function row(session: string, value: unknown, name = session): WatchRow {
	return { session: id(session), name, summary: value };
}

/** The watch at a look: rows to the snapshot. */
function look(...rows: WatchRow[]): Watched {
	return snapshot(rows);
}

describe("stateOf", () => {
	it("reads the fields of a session summary", () => {
		assert.deepEqual(stateOf(summary("busy", 2, 1700000000000)), {
			run: "busy",
			busy: 2,
			answeredAt: 1700000000000,
		});
	});

	it("is undefined without a summary, or one that is not a session summary", () => {
		assert.equal(stateOf(null), undefined);
		assert.equal(stateOf(undefined), undefined);
		assert.equal(stateOf("busy"), undefined);
		assert.equal(stateOf({ run: "running", busy: 1, answeredAt: 1 }), undefined);
		assert.equal(stateOf({ run: "idle", busy: 1 }), undefined);
		assert.equal(stateOf({ run: "idle", answeredAt: 1 }), undefined);
	});
});

describe("snapshot", () => {
	it("keeps the sessions with a summary and leaves out those without one yet", () => {
		const watched = look(
			row("s1", summary("busy", 1, 10), "Fix login"),
			row("s2", null, "Never reported"),
			row("s3", undefined, "Not a summary"),
		);
		assert.deepEqual([...watched.keys()], [id("s1")]);
		assert.deepEqual(watched.get(id("s1")), { name: "Fix login", run: "busy", busy: 1, answeredAt: 10 });
	});
});

describe("settleEvents", () => {
	it("reports nothing at the first look: it sets the baseline", () => {
		const first = look(row("s1", summary("idle", 0, 10)), row("s2", summary("busy", 1, 10)));
		assert.deepEqual(settleEvents(undefined, first), []);
	});

	it("reports a task that went from working to idle with a new answer", () => {
		const before = look(row("s1", summary("busy", 1, 10), "Fix login"));
		const after = look(row("s1", summary("idle", 0, 20), "Fix login"));
		assert.deepEqual(settleEvents(before, after), [{ session: id("s1"), name: "Fix login" }]);
	});

	it("reports nothing while the run goes on", () => {
		const before = look(row("s1", summary("busy", 1, 10)));
		const after = look(row("s1", summary("busy", 1, 20)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("reports nothing when an idle run has no new answer", () => {
		const before = look(row("s1", summary("busy", 1, 10)));
		const after = look(row("s1", summary("idle", 0, 10)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("reports nothing while another conversation of the session still works (a subagent)", () => {
		const before = look(row("s1", summary("busy", 2, 10)));
		const after = look(row("s1", summary("idle", 1, 20)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("reports nothing for a stopped run (a Stop, pi-notify's aborted)", () => {
		const before = look(row("s1", summary("busy", 1, 10)));
		const after = look(row("s1", summary("stopped", 0, 10)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("reports an errored run (failed) once nothing is left working: pi's settle is not an abort", () => {
		const before = look(row("s1", summary("busy", 1, 10), "Nightly"));
		const after = look(row("s1", summary("failed", 0, 10), "Nightly"));
		assert.deepEqual(settleEvents(before, after), [{ session: id("s1"), name: "Nightly" }]);
	});

	it("holds an errored run while another conversation still works", () => {
		const before = look(row("s1", summary("busy", 2, 10)));
		const after = look(row("s1", summary("failed", 1, 10)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("reports once when the main conversation is idle and the last subagent ends with a new answer", () => {
		const before = look(row("s1", summary("idle", 1, 10)));
		const after = look(row("s1", summary("idle", 0, 20)));
		assert.deepEqual(settleEvents(before, after), [{ session: id("s1"), name: "s1" }]);
	});

	it("reports nothing when the last subagent ends without a new answer", () => {
		const before = look(row("s1", summary("idle", 1, 10)));
		const after = look(row("s1", summary("idle", 0, 10)));
		assert.deepEqual(settleEvents(before, after), []);
	});

	it("takes a session that joins the watch while working as a baseline, then reports its finish", () => {
		const before = look();
		const joined = look(row("s9", summary("busy", 1, 10)));
		const after = look(row("s9", summary("idle", 0, 20)));
		assert.deepEqual(settleEvents(before, joined), []);
		assert.deepEqual(settleEvents(joined, after), [{ session: id("s9"), name: "s9" }]);
	});

	it("reports nothing for a session that left the watch, and treats it as new when it comes back", () => {
		const before = look(row("s1", summary("busy", 1, 10)));
		const gone = look();
		const back = look(row("s1", summary("idle", 0, 20)));
		assert.deepEqual(settleEvents(before, gone), []);
		assert.deepEqual(settleEvents(gone, back), []);
	});

	it("reports each finished session of one look once", () => {
		const before = look(
			row("s1", summary("busy", 1, 10), "One"),
			row("s2", summary("busy", 1, 10), "Two"),
			row("s3", summary("idle", 0, 10), "Three"),
		);
		const after = look(
			row("s1", summary("idle", 0, 20), "One"),
			row("s2", summary("failed", 0, 10), "Two"),
			row("s3", summary("busy", 1, 20), "Three"),
		);
		assert.deepEqual(settleEvents(before, after), [
			{ session: id("s1"), name: "One" },
			{ session: id("s2"), name: "Two" },
		]);
	});
});
