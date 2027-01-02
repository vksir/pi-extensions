// The pure rules of automatic session titles (`naming.ts`): the built-in first-message naming rule it mirrors, input
// truncation, title cleanup, width truncation, the raw-name settlement rule, and the retry loop's behaviour when a
// person renames the session or the model fails.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	AUTO_NAME_DELAYS_MS,
	FIRST_MESSAGE_NAME_MAX,
	fitTitle,
	nameFrom,
	runAutoTitle,
	sanitizeTitle,
	settleRawName,
	TITLE_MAX_COLUMNS,
	truncateInput,
} from "../naming.ts";

describe("nameFrom", () => {
	it("keeps a short first message as the built-in naming does, whitespace folded", () => {
		assert.equal(nameFrom("Fix the login bug on Safari please."), "Fix the login bug on Safari please.");
		assert.equal(nameFrom("  hello \n\t world  "), "hello world");
		assert.equal(nameFrom("a\u0000b"), "a b", "control characters become one space");
	});

	it("cuts at the first-message bound, never inside a surrogate pair", () => {
		assert.equal(nameFrom("a".repeat(FIRST_MESSAGE_NAME_MAX)), "a".repeat(FIRST_MESSAGE_NAME_MAX));
		assert.equal(nameFrom("a".repeat(150)), "a".repeat(FIRST_MESSAGE_NAME_MAX));
		// A high surrogate at the cut: one character short, not half an emoji.
		const emoji = "😀";
		assert.equal(
			nameFrom(`${"a".repeat(FIRST_MESSAGE_NAME_MAX - 1)}${emoji}`),
			"a".repeat(FIRST_MESSAGE_NAME_MAX - 1),
		);
	});

	it("gives an empty name for an empty or blank message", () => {
		assert.equal(nameFrom(""), "");
		assert.equal(nameFrom(" \n\t "), "");
	});
});

describe("truncateInput", () => {
	it("folds whitespace to one line and cuts with an ellipsis", () => {
		assert.equal(truncateInput("  a \n b  "), "a b");
		assert.equal(truncateInput("abcdef", 6), "abcdef");
		assert.equal(truncateInput("abcdefg", 6), "abcde…");
	});
});

describe("sanitizeTitle", () => {
	it("takes the title field of a JSON answer, fenced or plain", () => {
		assert.equal(sanitizeTitle('{"title": "Fix mobile login"}'), "Fix mobile login");
		assert.equal(sanitizeTitle('```json\n{"title": "Fix mobile login"}\n```'), "Fix mobile login");
	});

	it("falls back to the text itself and strips wrapping quotes and line breaks", () => {
		assert.equal(sanitizeTitle("  Fix   mobile\nlogin  "), "Fix mobile login");
		assert.equal(sanitizeTitle('"Fix mobile login"'), "Fix mobile login");
		assert.equal(sanitizeTitle("“修复登录”"), "修复登录");
	});

	it("answers undefined for an empty answer", () => {
		assert.equal(sanitizeTitle("   "), undefined);
		assert.equal(sanitizeTitle('{"title": ""}'), undefined);
		assert.equal(sanitizeTitle("```\n```"), undefined);
	});
});

describe("fitTitle", () => {
	it("leaves a title that fits alone", () => {
		assert.equal(fitTitle("Fix mobile login"), "Fix mobile login");
		assert.equal(fitTitle("修复移动端登录", TITLE_MAX_COLUMNS), "修复移动端登录");
	});

	it("cuts English at a word boundary within the column budget", () => {
		const cut = fitTitle("Investigate and fix the mobile login button");
		assert.ok(cut.length <= TITLE_MAX_COLUMNS, cut);
		assert.equal(cut, "Investigate and fix the mobile");
	});

	it("counts CJK and full-width characters as two columns", () => {
		const cut = fitTitle("修复移动端登录页面的按钮显示错误");
		// 16 wide characters fit 32 columns, then cut on a boundary (or hard at 16).
		assert.ok([...cut].length <= 16, cut);
		assert.ok(cut.length > 0);
		const hard = fitTitle("修复移动端登录页面的按钮显示错误", 10);
		assert.equal(hard, "修复移动端");
	});
});

describe("settleRawName", () => {
	const base = {
		startName: "Session",
		rawName: "Fix the login bug",
	};
	it("accepts a name that is the first-message name already, without waiting", async () => {
		let waited = 0;
		const ok = await settleRawName({
			...base,
			currentName: () => base.rawName,
			waitForNameChange: async () => {
				waited++;
				return undefined;
			},
		});
		assert.equal(ok, true);
		assert.equal(waited, 0);
	});

	it("waits while the name is still the start name, and accepts the built-in naming landing on the raw name", async () => {
		const ok = await settleRawName({
			...base,
			currentName: () => base.startName,
			waitForNameChange: async (ms) => {
				assert.ok(ms > 0);
				return base.rawName;
			},
		});
		assert.equal(ok, true);
	});

	it("refuses when the name settles on something else or never changes", async () => {
		assert.equal(
			await settleRawName({ ...base, currentName: () => base.startName, waitForNameChange: async () => "My notes" }),
			false,
		);
		assert.equal(
			await settleRawName({ ...base, currentName: () => base.startName, waitForNameChange: async () => undefined }),
			false,
		);
	});

	it("refuses a name chosen at once (neither the raw name nor the start name)", async () => {
		let waited = 0;
		const ok = await settleRawName({
			...base,
			currentName: () => "My notes",
			waitForNameChange: async () => {
				waited++;
				return undefined;
			},
		});
		assert.equal(ok, false);
		assert.equal(waited, 0);
	});
});

describe("runAutoTitle", () => {
	const RAW = "Fix the login bug";
	/** The options with an in-memory name, recording apply calls and slept delays. */
	function setup(
		attempt: () => Promise<string | undefined>,
		options: { name?: () => string; delaysMs?: readonly number[]; apply?: (title: string) => Promise<void> } = {},
	) {
		let name = options.name?.() ?? RAW;
		const applied: string[] = [];
		const slept: number[] = [];
		const optionsUsed: Parameters<typeof runAutoTitle>[0] = {
			attempt,
			currentName: () => name,
			rawName: RAW,
			apply: async (title) => {
				applied.push(title);
				await options.apply?.(title);
				name = title;
			},
			delaysMs: options.delaysMs ?? [0],
			sleep: async (ms) => {
				slept.push(ms);
			},
		};
		return {
			options: optionsUsed,
			applied,
			slept,
			rename: (next: string) => {
				name = next;
			},
		};
	}

	it("applies the first good title once and stops", async () => {
		let calls = 0;
		const run = setup(async () => {
			calls++;
			return "Fix mobile login";
		});
		await runAutoTitle(run.options);
		assert.equal(calls, 1);
		assert.deepEqual(run.applied, ["Fix mobile login"]);
	});

	it("retries failed and empty attempts with the configured delays", async () => {
		let calls = 0;
		const run = setup(
			async () => {
				calls++;
				if (calls === 1) throw new Error("network");
				if (calls === 2) return undefined;
				return "Fix mobile login";
			},
			{ delaysMs: AUTO_NAME_DELAYS_MS },
		);
		await runAutoTitle(run.options);
		assert.equal(calls, 3);
		assert.deepEqual(run.slept, [1000, 3000]);
		assert.deepEqual(run.applied, ["Fix mobile login"]);
	});

	it("gives up after the last attempt, applying nothing", async () => {
		let calls = 0;
		const run = setup(
			async () => {
				calls++;
				throw new Error("down");
			},
			{ delaysMs: [0, 1, 3] },
		);
		await runAutoTitle(run.options);
		assert.equal(calls, 3);
		assert.deepEqual(run.applied, []);
	});

	it("abandons the run when a person renamed the session before an attempt", async () => {
		let calls = 0;
		const run = setup(
			async () => {
				calls++;
				return undefined;
			},
			{ delaysMs: [0, 1000] },
		);
		// First attempt fails, the person renames meanwhile, the second attempt never runs.
		run.options.attempt = async () => {
			calls++;
			run.rename("My notes");
			return undefined;
		};
		await runAutoTitle(run.options);
		assert.equal(calls, 1);
		assert.deepEqual(run.applied, []);
	});

	it("drops a title that came back after the session was renamed", async () => {
		const run = setup(async () => {
			run.rename("My notes");
			return "Fix mobile login";
		}, {});
		await runAutoTitle(run.options);
		assert.deepEqual(run.applied, []);
	});

	it("does not write a title equal to the current name", async () => {
		const run = setup(async () => RAW, {});
		await runAutoTitle(run.options);
		assert.deepEqual(run.applied, []);
	});

	it("swallows a failed rename write", async () => {
		const run = setup(async () => "Fix mobile login", {
			apply: async () => {
				throw new Error("refused");
			},
		});
		await runAutoTitle(run.options);
		assert.deepEqual(run.applied, ["Fix mobile login"]);
	});
});
