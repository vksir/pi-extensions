// Which skills stay out of the agents' prompt list: a set of hidden skill names, matched by name alone,
// case-insensitively. Pure, no Pi Roam import (the worker's section wrap, the server's switch and the tests call it).

/** The hidden skill names of `entries`, lower-cased and trimmed: a name's case never matters, nor surrounding blanks. */
export function hiddenNames(entries: readonly string[]): ReadonlySet<string> {
	return new Set(entries.map((entry) => entry.trim().toLowerCase()).filter((name) => name !== ""));
}

/** Whether skill `name` is hidden by `hidden` (a set from `hiddenNames`). */
export function isHidden(name: string, hidden: ReadonlySet<string>): boolean {
	return hidden.has(name.trim().toLowerCase());
}

/**
 * `entries` with skill `name` shown (`visible`: every entry naming it, in any case, removed) or hidden (added as
 * `name` once). The other entries stay as they are, in their order.
 */
export function withVisibility(entries: readonly string[], name: string, visible: boolean): string[] {
	const lower = name.trim().toLowerCase();
	if (visible) return entries.filter((entry) => entry.trim().toLowerCase() !== lower);
	return entries.some((entry) => entry.trim().toLowerCase() === lower) ? [...entries] : [...entries, name];
}
