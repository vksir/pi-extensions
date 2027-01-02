// Up/Down history in the composer, as a `ComposerParts` control that draws nothing (a hidden marker, so its own
// composer panel can be found in the DOM).
//
// Elanor's `Composer.useRecall` does the recall (ArrowUp on the first line recalls earlier sent messages, ArrowDown on
// the last line returns toward the draft, editing makes the recalled text the draft); Pi Roam's composer never hands
// it the sent messages. Here the conversation's own person inputs are read from the conversation's feed (the newest
// window live from `view`, older pages paged once through `entries`), and a capture keydown listener on the document
// runs the recall handler before Elanor's editor and the composer's own keys see the arrow (a suggestions popup open
// takes the arrows itself; other keys and other elements are left alone).

import { Composer, type ComposerValue } from "@earendil-works/elanor-react";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

/** A raw entry of the conversation as the feed gives it (the mapped fields this file reads). */
type EntryLike = {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly unknown[];
	readonly data?: unknown;
};

const NO_ENTRIES: readonly EntryLike[] = [];
/** How many pages back (`entries`, 100 each) the history loads at most: enough for the recent prompts. */
const MAX_PAGES = 20;
/** How many of the person's own inputs are collected at most. */
const MAX_MESSAGES = 100;

/** The composer's hidden history part (see the file's head). */
export function HistoryRecall({ where }: ComposerButtonProps) {
	const { session, conversation } = where;
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const params = session !== undefined && conversation !== undefined ? { session, conversation } : undefined;
	const key = params === undefined ? "" : `${params.session}/${params.conversation}`;
	const hold = useHeld(AgentConversation, params, ["view"]);
	const reader = hold.kind === "ready" ? hold.held.can.read : undefined;
	const { overlap } = useAction(reader);
	const [loaded, setLoaded] = useState<{ readonly key: string; readonly entries: readonly EntryLike[] }>();
	const [error, setError] = useState<string>();
	const marker = useRef<HTMLSpanElement>(null);

	// Older messages once per conversation: pages newest first, stopping at the oldest or after the caps.
	const readPage = useEffectEvent((maxEntry: number | undefined) =>
		overlap((ctx) =>
			reader!.entries(
				{ ...(maxEntry === undefined ? {} : { maxEntry: maxEntry as never }), order: "descending", limit: 100 },
				ctx,
			),
		),
	);
	useEffect(() => {
		if (session === undefined || conversation === undefined || reader === undefined || person === undefined) {
			setLoaded(undefined);
			return;
		}
		const at = `${session}/${conversation}`;
		let live = true;
		void (async () => {
			const collected: EntryLike[] = [];
			let maxEntry: number | undefined;
			let inputs = 0;
			for (let page = 0; page < MAX_PAGES && inputs < MAX_MESSAGES; page++) {
				const result = await readPage(maxEntry);
				if (!live) return;
				if (result.kind !== "done") {
					if (live) {
						if (result.kind === "failed") setError(result.error);
						setLoaded({ key: at, entries: collected });
					}
					return;
				}
				const items = result.value.items as EntryLike[];
				if (items.length === 0) break;
				for (const entry of items) {
					collected.push(entry);
					if (isOwnInput(entry, person)) inputs++;
				}
				const oldest = items[0]?.id;
				if (!result.value.more || oldest === undefined || oldest <= 1) break;
				maxEntry = oldest - 1;
			}
			collected.sort((a, b) => a.id - b.id);
			if (live) {
				setError(undefined);
				setLoaded({ key: at, entries: collected });
			}
		})();
		return () => {
			live = false;
		};
	}, [session, conversation, reader, person]);

	const view = hold.kind === "ready" ? (hold.held.data.view as { readonly entries?: unknown } | null) : null;
	const viewEntries = useMemo<readonly EntryLike[]>(
		() => (Array.isArray(view?.entries) ? (view.entries as EntryLike[]) : NO_ENTRIES),
		[view],
	);
	const history = useMemo(() => {
		const all = new Map<number, EntryLike>();
		if (loaded?.key === key) for (const entry of loaded.entries) all.set(entry.id, entry);
		for (const entry of viewEntries) if (typeof entry?.id === "number") all.set(entry.id, entry);
		const sorted = [...all.values()].sort((a, b) => a.id - b.id);
		return person === undefined ? [] : historyOf(sorted, person);
	}, [loaded, key, viewEntries, person]);

	const recall = Composer.useRecall(history);
	const recallRef = useRef(recall);
	useLayoutEffect(() => {
		recallRef.current = recall;
	});
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
			if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
			const prompt = marker.current?.closest("[data-composer]")?.querySelector<HTMLElement>("[data-message]");
			if (prompt === null || prompt === undefined) return;
			if (event.target instanceof Node && event.target !== prompt && !prompt.contains(event.target)) return;
			// An open suggestion list at the caret takes the arrows itself; the composer marks it on the prompt.
			if (prompt.hasAttribute("data-popup-open")) return;
			recallRef.current({
				nativeEvent: event,
				preventDefault: () => event.preventDefault(),
			} as unknown as ReactKeyboardEvent<HTMLElement>);
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, []);

	return (
		<span
			data-history-count={history.length}
			data-history-error={error}
			data-history-ready={loaded?.key === key ? "" : undefined}
			data-pi-fix-history=""
			hidden
			ref={marker}
		/>
	);
}

/** Whether `entry` is a message the person sent to the agent (their own input, not a drawn one). */
function isOwnInput(entry: EntryLike, person: PersonId): boolean {
	if (entry.kind !== INPUT_ENTRY) return false;
	const author = inputAuthor(entry);
	return author?.kind === "person" && author.person === person;
}

/** The person's sent messages among `entries` (oldest first), each as the plain text the composer recalls. */
function historyOf(entries: readonly EntryLike[], person: PersonId): ComposerValue[] {
	const out: ComposerValue[] = [];
	for (const entry of entries) {
		if (!isOwnInput(entry, person)) continue;
		const content = (entry.model?.[0] as { readonly content?: unknown } | undefined)?.content;
		if (!Array.isArray(content)) continue;
		const parts = saidParts(content as readonly { readonly type?: unknown; readonly text?: unknown }[], entry);
		let text = "";
		for (const part of parts) {
			if (part.type !== "text" || typeof part.text !== "string") continue;
			text = text === "" ? part.text : `${text}\n\n${part.text}`;
		}
		if (text.trim() === "") continue;
		out.push([text]);
	}
	return out;
}
