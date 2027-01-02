// When a session's task counts as finished: a pure rule over the session rows of two looks at the watch Selection
// (`selection.ts`). A row's summary is the sessions plugin's (`SessionSummary`): `run` the main conversation's run
// state, `busy` how many of the session's conversations work in the foreground, `answeredAt` the newest final
// answer's time.
//
// The rule is pi-notify's: a task is done when nothing of the session is left working; an aborted run (a Stop, the
// extension's `aborted`) is no completion, and a run still going or a conversation still working (a subagent) holds
// the notification until the session really rests.

import type { SessionId } from "@earendil-works/pi-roam/v1";

/** A conversation's run state (the sessions plugin's `SessionSummary.run`). */
export type RunKind = "idle" | "busy" | "failed" | "stopped";

/** What one watched session showed at a look: the fields of its summary the rule reads, and its name. */
export interface WatchedSession {
	readonly name: string;
	readonly run: RunKind;
	/** Conversations of the session working in the foreground (the main one and its subagents). */
	readonly busy: number;
	/** The newest final answer's time (milliseconds since the epoch; 0 before the first). */
	readonly answeredAt: number;
}

/** The watched sessions at one look, by session. */
export type Watched = ReadonlyMap<SessionId, WatchedSession>;

/** A session's task finished: its run and every conversation of it rest. */
export interface SettleEvent {
	readonly session: SessionId;
	readonly name: string;
}

/** One row of the watch Selection, as the rule reads it. */
export interface WatchRow {
	readonly session: SessionId;
	readonly name: string;
	/** The row's summary (the sessions plugin's `SessionSummary`), or `null` before the session's first report. */
	readonly summary: unknown;
}

/** The state a row's summary says, or `undefined` while there is none (or it is not a session summary). */
export function stateOf(summary: unknown): Omit<WatchedSession, "name"> | undefined {
	if (typeof summary !== "object" || summary === null) return undefined;
	const value = summary as { readonly run?: unknown; readonly busy?: unknown; readonly answeredAt?: unknown };
	const run = value.run;
	if (run !== "idle" && run !== "busy" && run !== "failed" && run !== "stopped") return undefined;
	if (typeof value.busy !== "number" || !Number.isFinite(value.busy) || typeof value.answeredAt !== "number")
		return undefined;
	return { run, busy: value.busy, answeredAt: value.answeredAt };
}

/** The watched sessions of the rows of one look: rows without a summary yet are left out. */
export function snapshot(rows: readonly WatchRow[]): Watched {
	const watched = new Map<SessionId, WatchedSession>();
	for (const row of rows) {
		const state = stateOf(row.summary);
		if (state !== undefined) watched.set(row.session, { ...state, name: row.name });
	}
	return watched;
}

/** Whether the session has work going on: its main conversation runs, or any conversation of it works. */
function working(state: WatchedSession): boolean {
	return state.run === "busy" || state.busy > 0;
}

/**
 * The tasks that finished between two looks: `previous` is the look before (`undefined` at the first look, which
 * only sets the baseline and reports nothing). A session that just joined the watch is a baseline too.
 */
export function settleEvents(previous: Watched | undefined, next: Watched): readonly SettleEvent[] {
	if (previous === undefined) return [];
	const events: SettleEvent[] = [];
	for (const [session, now] of next) {
		const before = previous.get(session);
		if (before === undefined || !working(before)) continue;
		// Still working: the main conversation goes on, or a subagent the session's other conversation works.
		if (now.run === "busy" || now.busy > 0) continue;
		// A Stop is no completion (pi-notify's `aborted`).
		if (now.run === "stopped") continue;
		// An idle run counts with the answer it just gave; a failed run is a settle without one, as pi's
		// `agent_settled` (not aborted) counts an errored turn.
		if (now.run === "idle" && now.answeredAt <= before.answeredAt) continue;
		events.push({ session, name: now.name });
	}
	return events;
}
