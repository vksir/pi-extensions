// Pi Fix's contract: the names and schemas its server, worker and page facets share.
//
// `FixFork` (on the server, called by the page): copies a source conversation's raw entries up to one answer into a
// target session's main conversation, between the two session workers (`FixSession`).
//
// `FixSession` (on a session's worker, only the server calls it): `exportAnswer` reads the conversation's raw Durable
// entries up to the answer clicked (images whole, context edits kept: the page feed maps them away); `importEntries`
// appends copies as the target session's main conversation, remapping the entry ids that `head` and `edits` refer to.

import { arr, int, method, obj, opt, Server, Session, SessionId, unknown } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { fixPlugin } from "./plugin.ts";

/**
 * The answer a fork starts from: its assistant message's timestamp (the AnswerFoot key's `a:<timestamp>`), and the
 * entry id when the transcript's key names it (`a:<timestamp>:<entry>`, duplicate timestamps): the source worker finds
 * the entry that ends the turn and copies every visible entry up to and including it.
 */
export const ForkAnswer = obj({ timestamp: int({ min: 0 }), entry: opt(int({ min: 1 })) });

/** The answer a fork starts from (see `ForkAnswer`). */
export type ForkAnswer = { readonly timestamp: number; readonly entry?: number | undefined };

/** What `FixFork.copy` takes: where to fork from, the answer, and the new session to copy into. */
export const ForkCopyArgs = obj({
	source: obj({ session: SessionId, conversation: ConversationKey }),
	answer: ForkAnswer,
	target: SessionId,
});

/** What `FixFork.copy` takes (see `ForkCopyArgs`). */
export type ForkCopyArgs = {
	readonly source: { readonly session: SessionId; readonly conversation: ConversationKey };
	readonly answer: ForkAnswer;
	readonly target: SessionId;
};

/**
 * Copies conversation history into a new session's main conversation, on the server: the caller is the person who
 * made the target session (it must have Configure there and Read on the source's agent thing). One call reads the
 * source worker's raw entries up to the answer and appends them to the target worker's root conversation.
 */
export const FixFork = fixPlugin.remote("fork", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		copy: method(ForkCopyArgs, obj({ count: int({ min: 0 }) })),
	},
});

/** What `FixSession.exportAnswer` takes: the conversation and the answer to copy up to. */
export const ExportAnswer = obj({ conversation: ConversationKey, answer: ForkAnswer });

/** What `FixSession.importEntries` takes: the target conversation and raw entries as the source read them. */
export const ImportEntries = obj({ conversation: ConversationKey, entries: arr(unknown()) });

/**
 * The session worker's raw-entry access for forks, served on `Session({ session })` and reached only by the server
 * (`FixFork.copy`): never a person or a worker. Its ticks are named like the agent thing's, as `admitBySessionAccess`
 * expects, but its admission lets the server alone in.
 */
export const FixSession = fixPlugin.remote("session-fork", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		exportAnswer: method(ExportAnswer, obj({ entries: arr(unknown()) })),
		importEntries: method(ImportEntries, obj({ count: int({ min: 0 }) })),
	},
	ticks: {
		read: { gives: ["exportAnswer"] },
		configure: { gives: ["read", "importEntries"] },
	},
});
