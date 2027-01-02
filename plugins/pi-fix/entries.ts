// Raw entry copying for forks: a source entry as the target session's Durable appends it.
//
// Entries are copied one by one in order, so an id a later entry names (`head`, `edits.target`) is mapped from the
// source's id to the target's freshly assigned one. Nothing else is kept from the source: the target assigns its own
// id and conversation, and no task wrote the entry there (`byTaskId` left out).

/** A context edit of an entry, as Durable stores it (the parts this plugin maps: the target id). */
export type RawEdit = {
	readonly target: number;
	readonly action: "omit" | "replace";
	readonly messages?: readonly unknown[];
};

/** The fields of a raw Durable entry this plugin copies (see `EntryRecord`). */
export type RawEntry = {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly unknown[];
	readonly data?: unknown;
	readonly head?: number;
	readonly edits?: readonly RawEdit[];
};

/** The draft appended for a copied entry: `head` may be `"self"`, the target's own new id. */
export type CopiedDraft = {
	readonly kind: string;
	readonly model?: readonly unknown[];
	readonly data?: unknown;
	readonly head?: number | "self";
	readonly edits?: readonly RawEdit[];
};

/**
 * The draft for raw entry `entry` appended to a forked conversation, with `ids` the source id to target id map of the
 * entries copied before it. A `head` that names the entry itself becomes `"self"`; one naming an id not copied is
 * left out. An edit whose target was not copied is left out.
 */
export function draftOf(entry: RawEntry, ids: ReadonlyMap<number, number>): CopiedDraft {
	let head: number | "self" | undefined;
	if (entry.head !== undefined) head = entry.head === entry.id ? "self" : ids.get(entry.head);
	const edits: RawEdit[] = [];
	for (const edit of entry.edits ?? []) {
		const target = ids.get(edit.target);
		if (target === undefined) continue;
		edits.push(
			edit.action === "replace"
				? { target, action: "replace", messages: edit.messages ?? [] }
				: { target, action: "omit" },
		);
	}
	return {
		kind: entry.kind,
		...(entry.model === undefined ? {} : { model: entry.model }),
		...(entry.data === undefined ? {} : { data: entry.data }),
		...(head === undefined ? {} : { head }),
		...(edits.length === 0 ? {} : { edits }),
	};
}

/** Whether `entry` is an assistant message whose `model` has the timestamp and no tool calls (a final answer). */
export function isAnswerAt(entry: RawEntry, timestamp: number): boolean {
	if (entry.kind !== "pi.assistant") return false;
	const message = entry.model?.[0] as { readonly timestamp?: unknown; readonly content?: unknown } | undefined;
	if (message?.timestamp !== timestamp) return false;
	const content = message.content;
	if (!Array.isArray(content)) return false;
	let text = false;
	for (const part of content) {
		if (typeof part !== "object" || part === null) continue;
		const { type, text: written } = part as { readonly type?: unknown; readonly text?: unknown };
		if (type === "toolCall") return false;
		if (type === "text" && typeof written === "string" && written.trim() !== "") text = true;
	}
	return text;
}

/**
 * Whether raw entry `entry` is the answer `answer` names: by its entry id when given, else the final assistant answer
 * with its timestamp (the last one, should a rolled-back duplicate share the timestamp).
 */
export function isAnswer(
	entry: RawEntry,
	answer: { readonly timestamp: number; readonly entry?: number | undefined },
): boolean {
	return answer.entry === undefined ? isAnswerAt(entry, answer.timestamp) : entry.id === answer.entry;
}
