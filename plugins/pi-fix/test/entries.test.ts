// Pure tests of the fork helpers: the answer key parser, the raw entry copy's id remapping, and the answer match.

import assert from "node:assert/strict";
import { it } from "node:test";
import { draftOf, isAnswer, type RawEntry } from "../entries.ts";
import { parseAnswerKey } from "../fork/answer-key.ts";

it("parses the answer foot's keys with and without an entry", () => {
	assert.deepEqual(parseAnswerKey("a:1700000000000"), { timestamp: 1700000000000 });
	assert.deepEqual(parseAnswerKey("a:1700000000000:42"), { timestamp: 1700000000000, entry: 42 });
	assert.equal(parseAnswerKey("a:"), undefined);
	assert.equal(parseAnswerKey("a:x"), undefined);
	assert.equal(parseAnswerKey("a:12:0"), undefined);
	assert.equal(parseAnswerKey("other:12"), undefined);
});

it("remaps head and edits to the copied ids, keeping self heads and dropping unknown references", () => {
	const ids = new Map([
		[10, 1],
		[11, 2],
	]);
	const entry: RawEntry = {
		id: 12,
		kind: "pi.reset",
		model: [{ role: "user", content: "hi" }],
		data: { x: 1 },
		head: 11,
		edits: [
			{ target: 10, action: "omit" },
			{ target: 99, action: "replace", messages: [{ role: "system", content: "x" }] },
		],
	};
	assert.deepEqual(draftOf(entry, ids), {
		kind: "pi.reset",
		model: [{ role: "user", content: "hi" }],
		data: { x: 1 },
		head: 2,
		edits: [{ target: 1, action: "omit" }],
	});
	assert.equal(draftOf({ id: 13, kind: "pi.reset", head: 13 }, ids).head, "self");
	assert.equal(draftOf({ id: 14, kind: "pi.reset", head: 77 }, ids).head, undefined);
	assert.deepEqual(draftOf({ id: 15, kind: "pi.system" }, ids), { kind: "pi.system" });
});

it("finds the final answer by entry id or by timestamp without tool calls", () => {
	const answer: RawEntry = {
		id: 5,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				timestamp: 1234,
				content: [
					{ type: "thinking", thinking: "hmm" },
					{ type: "text", text: "Done." },
				],
			},
		],
	};
	assert.equal(isAnswer(answer, { timestamp: 1234 }), true);
	assert.equal(isAnswer(answer, { timestamp: 9999 }), false);
	assert.equal(isAnswer(answer, { timestamp: 1, entry: 5 }), true);
	const call: RawEntry = {
		id: 6,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				timestamp: 1234,
				content: [
					{ type: "text", text: "Let me check." },
					{ type: "toolCall", id: "t", name: "read" },
				],
			},
		],
	};
	assert.equal(isAnswer(call, { timestamp: 1234 }), false);
});
