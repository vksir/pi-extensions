// Pi Fix on a session's worker: raw Durable entries of a conversation, read and written for forks only.
//
// `FixSession` is reached by the server's `FixFork.copy`, never by a page or another worker (its admission lets the
// server alone in). `exportAnswer` walks the conversation's fork-aware history ascending (Durable's `Conversation.entries`,
// raw: images whole and context edits present, unlike `AgentConversation.entries`) up to the answer clicked;
// `importEntries` appends them to a fresh conversation in one commit, mapping each source entry id to the target's.

import {
	type Admit,
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { EntryDraft, EntryId, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { FixSession, type ForkAnswer } from "./contract.ts";
import { draftOf, isAnswer, type RawEntry } from "./entries.ts";

/** How many entries one page of a conversation's history asks the source worker for at most (Durable's bound). */
const PAGE = 100;

/** Only the server reaches the worker's raw-entry calls; a person or a worker is refused. */
const SERVER_ONLY: Admit<typeof FixSession, PiRoamPrincipal> = (_params, principal) =>
	constant(
		principal.kind === "server"
			? allow({ granted: ["read", "configure"] })
			: deny("pi-fix: only the server copies conversation history"),
	);

export default defineFacet((host) => {
	host.serve(
		FixSession,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			/** The open harness, once Durable is open (the registry gives it only when the runtime is live). */
			const open = async (context: Context) => {
				const found = await until(harness, (value) => value !== undefined, context);
				if (found === undefined) throw invalid("args", "pi-fix: the session's harness isn't open");
				return found;
			};
			return {
				exportAnswer: async (
					{
						conversation,
						answer,
					}: {
						readonly conversation: ConversationKey;
						readonly answer: ForkAnswer;
					},
					context,
				) => {
					const { durable } = await open(context);
					const source = await durable.conversation(conversationId(conversation), context);
					if (source === undefined)
						throw invalid("args", `pi-fix: no conversation ${conversation} in this session`);
					const entries: EntryRecord[] = [];
					let after: number | undefined;
					for (;;) {
						const page = await source.entries(
							{ ...(after === undefined ? {} : { minEntryId: after as EntryId }), order: "ascending" },
							PAGE,
							undefined,
							context,
						);
						for (const entry of page.items) {
							entries.push(entry);
							if (isAnswer(entry, answer)) return { entries: entries as unknown[] };
						}
						const last = page.items.at(-1);
						if (last === undefined || page.next === undefined)
							throw invalid("args", "pi-fix: the answer is no longer in this conversation");
						after = last.id + 1;
					}
				},
				importEntries: async (
					{
						conversation,
						entries,
					}: {
						readonly conversation: ConversationKey;
						readonly entries: readonly unknown[];
					},
					context,
				) => {
					const { durable } = await open(context);
					const id = conversationId(conversation);
					const target = await durable.conversation(id, context);
					if (target === undefined)
						throw invalid("args", `pi-fix: no conversation ${conversation} in this session`);
					const ids = new Map<number, number>();
					const count = await durable.commit(async (tx) => {
						if ((await tx.latestEntryId(id)) !== undefined)
							throw invalid("args", "pi-fix: the target conversation already has entries");
						let written = 0;
						for (const item of entries) {
							const entry = item as RawEntry;
							const draft = draftOf(entry, ids);
							const added = await tx.appendEntry(id, draft as unknown as EntryDraft);
							ids.set(entry.id, added.id);
							written++;
						}
						return written;
					}, context);
					return { count };
				},
			};
		},
		{ admit: SERVER_ONLY },
	);
});
