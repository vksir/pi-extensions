// Automatic session titles: the pure helpers (the built-in first-message naming rule, title cleanup, width truncation,
// input truncation) and the retry loop that turns a model's answer into the session's new name. Everything is
// injected so the tests run without a worker, a model or a clock (see the file's tests in test/naming.test.ts).
//
// The rules (see README.md):
// - A session is named only while its name is still the one the built-in naming gives its first message (`nameFrom`),
//   or while it is still the name it had when the first input was seen (the built-in naming has not landed yet).
// - Up to 3 attempts with delays 0 / 1s / 3s; before each attempt and after the title comes back the name is read
//   again: a name someone chose (neither `rawName` nor `startName`) abandons the whole run.
// - Once a title is here and the built-in naming has landed, the title is applied only while the name is still
//   `rawName`; when the name changed meanwhile to anything else, the title is dropped. A failed rename write is
//   final (no retry: naming is icing).

/** The most characters the built-in naming keeps from a first message. */
export const FIRST_MESSAGE_NAME_MAX = 100;

/** The model's output budget: a title needs far less; room is left for light reasoning models (as the pi extension). */
export const AUTO_NAME_MAX_TOKENS = 1024;

/** The widest title in display columns (CJK and full-width characters count 2): 16 Chinese chars / 32 ASCII chars. */
export const TITLE_MAX_COLUMNS = 32;

/** How much of the first message the title model reads. */
export const INPUT_MAX_CHARS = 2000;

/** The delays before the attempts; the length is the number of attempts. */
export const AUTO_NAME_DELAYS_MS: readonly number[] = [0, 1000, 3000];

/** How long a title waits for the built-in naming to land (the name leaving `startName`). */
export const NAME_SETTLE_MS = 10_000;

/**
 * The name the built-in naming (`plugins/sessions/naming.ts` of Pi Roam) gives `said`: whitespace and control
 * characters collapse to one space, trim, at most `FIRST_MESSAGE_NAME_MAX` characters, never half a surrogate pair.
 * Must stay the same rule: it is how this plugin recognises a session still named from its first message.
 */
export function nameFrom(said: string): string {
	const words = said.replace(/[\s\p{Cc}]+/gu, " ").trim();
	if (words.length <= FIRST_MESSAGE_NAME_MAX) return words;
	// A high surrogate at the cut would leave half a character.
	const end = /[\uD800-\uDBFF]/.test(words[FIRST_MESSAGE_NAME_MAX - 1] as string)
		? FIRST_MESSAGE_NAME_MAX - 1
		: FIRST_MESSAGE_NAME_MAX;
	return words.slice(0, end).trimEnd();
}

/** `text` cut to at most `max` characters with a trailing `…`; whitespace folded to one line for the model. */
export function truncateInput(text: string, max = INPUT_MAX_CHARS): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	if (oneLine.length <= max) return oneLine;
	return `${oneLine.slice(0, max - 1)}…`;
}

/**
 * The model's answer as a one-line title: code fences gone, a `{"title": …}` field taken when it parses as JSON,
 * whitespace folded, wrapping quotes stripped. `undefined` when nothing is left (a failed attempt).
 */
export function sanitizeTitle(raw: string): string | undefined {
	let text = raw.trim();
	text = text.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null && "title" in parsed) {
			const title = (parsed as { title: unknown }).title;
			if (typeof title === "string") text = title;
		}
	} catch {
		// Not JSON: the model answered a sentence, use it as text.
	}
	text = text.replace(/\s+/g, " ").trim();
	text = text.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
	return text || undefined;
}

/** Characters a title may be cut after: whitespace and Chinese/English punctuation. */
const BREAK_AFTER = " ，。、；：！？,.;:!?·—-";

/** `title` cut to at most `maxColumns` display columns (CJK / full-width count 2), preferring punctuation breaks. */
export function fitTitle(title: string, maxColumns = TITLE_MAX_COLUMNS): string {
	if (columnWidth(title) <= maxColumns) return title;

	// Hard-cut a prefix that fits.
	const chars = Array.from(title);
	let used = 0;
	let cut = chars.length;
	for (let i = 0; i < chars.length; i += 1) {
		const width = charWidth(chars[i] as string);
		if (used + width > maxColumns) {
			cut = i;
			break;
		}
		used += width;
	}
	const head = chars.slice(0, cut).join("");

	// Prefer a break at punctuation or a space, don't cut a word in half; a boundary that drops over half is no break.
	let at = -1;
	for (let i = head.length - 1; i >= 0; i -= 1) {
		if (BREAK_AFTER.includes(head[i] as string)) {
			at = i;
			break;
		}
	}
	const candidate = at > 0 ? head.slice(0, at) : head;
	const chosen = at > 0 && columnWidth(candidate) >= Math.floor(maxColumns / 2) ? candidate : head;
	const trimmed = chosen.replace(/[\s，。、；：！？,.;:!?·—-]+$/u, "");
	return trimmed || head;
}

/** The whole string's display width. */
function columnWidth(text: string): number {
	let width = 0;
	for (const char of text) width += charWidth(char);
	return width;
}

/** One character's display width: CJK, kana, hangul and full-width forms count 2. */
function charWidth(char: string): number {
	const code = char.codePointAt(0) ?? 0;
	const wide =
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe6f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6);
	return wide ? 2 : 1;
}

/**
 * Whether this run may name the session now: its name is the built-in first-message name already, or (while it is
 * still the name the first input was seen with) the built-in naming lands on that name within `settleMs`. A name that
 * became anything else was chosen by a person or an agent: false, with no model call.
 */
export async function settleRawName(options: {
	/** The session's name now. */
	currentName(): string;
	/** The session's name when the first input was seen (a stand-in while the built-in naming has not landed). */
	startName: string;
	/** The built-in naming's name for the first message (`nameFrom`). */
	rawName: string;
	/** Waits until the session's name leaves `startName` (at most `ms`); its new name, or undefined on timeout. */
	waitForNameChange(ms: number): Promise<string | undefined>;
	/** How long to wait for the built-in naming; default {@link NAME_SETTLE_MS}. */
	settleMs?: number;
}): Promise<boolean> {
	const name = options.currentName();
	if (name === options.rawName) return true;
	if (name !== options.startName) return false;
	const changed = await options.waitForNameChange(options.settleMs ?? NAME_SETTLE_MS);
	return changed === options.rawName;
}

/** What {@link runAutoTitle} needs: all effects injected. */
export interface AutoTitleOptions {
	/** One model call: the cleaned title, or undefined for a failed attempt. */
	attempt(): Promise<string | undefined>;
	/** The session's name now. */
	currentName(): string;
	/** The built-in naming's name for the first message (`nameFrom`): the only name this run may replace. */
	rawName: string;
	/** Writes `title` as the session's name. */
	apply(title: string): Promise<void>;
	/** The delays before each attempt; default {@link AUTO_NAME_DELAYS_MS}. */
	delaysMs?: readonly number[];
	/** Overrides waiting; tests make it immediate. */
	sleep?(ms: number): Promise<void>;
}

/** Generates a title (up to the attempt count) and writes it while the session's name is still `rawName`. */
export async function runAutoTitle(options: AutoTitleOptions): Promise<void> {
	const { attempt, currentName, rawName, apply } = options;
	const delaysMs = options.delaysMs ?? AUTO_NAME_DELAYS_MS;
	const sleep = options.sleep ?? wait;

	for (const delay of delaysMs) {
		if (delay > 0) await sleep(delay);
		if (currentName() !== rawName) return;

		let title: string | undefined;
		try {
			title = await attempt();
		} catch {
			title = undefined; // network, auth, model choice: one failed attempt
		}
		if (!title) continue;

		// Only the built-in first-message name is replaced; anything else was chosen by a person or an agent meanwhile.
		if (currentName() !== rawName) return;
		if (title === rawName) return; // already this name
		try {
			await apply(title);
		} catch {
			// Writing the name failed: give up, naming is icing.
		}
		return;
	}
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
