// The fork the page asked for (`ForkButton` -> `ForkHost`), and how it went, by answer key.
//
// The button finds its session and conversation in the DOM ancestors of the transcript it sits in and asks here; the
// page's one `ForkHost` (a page hold) runs the request: it makes the new session as the person and has the server copy
// the source conversation's entries into it. One request runs at a time; a failure stays by its answer key until the
// answer is clicked again.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ForkAnswer } from "../contract.ts";

/** A fork the page asked for: where from, and the answer's key (`a:<timestamp>[:<entry>]`). */
export type ForkRequest = {
	readonly id: number;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly answerKey: string;
	readonly answer: ForkAnswer;
};

/** How a fork stood: running, or failed with the refusal's words. */
export type ForkStatus = { readonly phase: "pending" } | { readonly phase: "failed"; readonly error: string };

let nextId = 1;
let current: ForkRequest | undefined;
const statuses = new Map<string, ForkStatus>();
const listeners = new Set<() => void>();

const changed = (): void => {
	for (const listener of listeners) listener();
};

/** Subscribes to the store (for `useSyncExternalStore`). */
export function subscribeFork(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** The fork waiting to run (`undefined`: none). */
export function currentFork(): ForkRequest | undefined {
	return current;
}

/** How the fork from `answerKey` stands, if it was asked for. */
export function forkStatusOf(answerKey: string): ForkStatus | undefined {
	return statuses.get(answerKey);
}

/**
 * Asks to fork from `input`, unless another fork is still running. A new request replaces a failure shown for the same
 * answer.
 */
export function requestFork(input: Omit<ForkRequest, "id">): void {
	if (current !== undefined) return;
	current = { ...input, id: nextId++ };
	statuses.set(input.answerKey, { phase: "pending" });
	changed();
}

/** A fork that could not even be asked for (no session or transcript around the button, an unreadable key). */
export function failFork(answerKey: string, error: string): void {
	statuses.set(answerKey, { phase: "failed", error });
	changed();
}

/** Settles `request`: `error` shown by its answer's button, else nothing shown. */
export function settleFork(request: ForkRequest, error: string | undefined): void {
	if (error === undefined) statuses.delete(request.answerKey);
	else statuses.set(request.answerKey, { phase: "failed", error });
	if (current?.id === request.id) current = undefined;
	changed();
}
