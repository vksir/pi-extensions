// Shared text helpers of the VK Pi Roam plugins: pure, used by more than one plugin of this repository.

/** `text` on one line, whitespace folded, cut to at most `max` characters with a trailing `…` (single-line UI/result rows). */
export function truncate(text: string, max: number): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

/**
 * `path` shortened to at most `max` characters: when longer, its start and end kept and the middle replaced by `…` (the
 * end keeps the longer half, so the file's name shows whole).
 */
export function shortPath(path: string, max = 60): string {
	if (path.length <= max) return path;
	const kept = max - 1;
	const head = Math.floor(kept / 2);
	const tail = kept - head;
	return `${path.slice(0, head)}…${path.slice(path.length - tail)}`;
}
