// The answer key the transcript's AnswerFoot gives (`rows.ts`': `a:<timestamp>`, or `a:<timestamp>:<entry>` where two
// answers share a timestamp): what a fork starts from.

import type { ForkAnswer } from "../contract.ts";

/** Parses an answer foot's key; `undefined` for any other text. */
export function parseAnswerKey(key: string): ForkAnswer | undefined {
	const match = /^a:(\d+)(?::(\d+))?$/.exec(key);
	if (match === null) return undefined;
	const timestamp = Number(match[1]);
	if (!Number.isSafeInteger(timestamp) || timestamp < 0) return undefined;
	if (match[2] === undefined) return { timestamp };
	const entry = Number(match[2]);
	if (!Number.isSafeInteger(entry) || entry < 1) return undefined;
	return { timestamp, entry };
}
