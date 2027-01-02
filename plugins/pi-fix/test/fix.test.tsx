// The Pi Fix page in a real browser on a real server (`componentPage` at the coding app):
// - an answer's fork button (right of Quote) makes a new session beside the source and copies the source conversation's
//   raw entries up to that answer into the new session's main conversation, then opens it;
// - ArrowUp / ArrowDown in the composer recall the person's sent messages (Elanor's recall), returning to the draft.
// Run with `npm run test:page`.
//
// roam-test: server test/fix.node.ts

import assert from "node:assert/strict";
import { it } from "node:test";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { homePath, PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import {
	conversationEntries,
	machineOfCase,
	makeFolders,
	makeSession,
	removeFolders,
	seedEntries,
	workspaceInfo,
} from "./fix.node.ts";

/** The page the address shows, drawn as the app frame draws it. */
function Shown() {
	return <PageView current page={usePageView()} />;
}

/** A sent message entry as the harness stores it: sender block first, then what the person wrote. */
function userEntry(id: number, person: PersonId, name: string, text: string, timestamp: number) {
	return {
		id,
		kind: "pi.harness.input",
		model: [
			{
				role: "user",
				content: [
					{ type: "text", text: `<sender kind="person">${name}</sender>` },
					{ type: "text", text },
				],
				timestamp,
			},
		],
		data: { author: { kind: "person", person, name } },
	};
}

/** A final assistant answer entry (no tool calls, so the answer row has its foot with the actions). */
function assistantEntry(id: number, text: string, timestamp: number) {
	return {
		id,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "text", text }],
				api: "openai-completions",
				provider: "openai",
				model: "gpt-test",
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp,
			},
		],
	};
}

/** The rail row of workspace `id`. */
function railRow(id: string): HTMLElement | undefined {
	for (const row of document.querySelectorAll<HTMLElement>("[data-coding-row]")) {
		if (row.getAttribute("data-coding-row") === id) return row;
	}
	return undefined;
}

/** Opens session `session` from the coding rail and waits for its transcript and composer. */
async function openSession(page: ComponentPage, session: string): Promise<void> {
	await page.loaded();
	await waitFor(() => assert.ok(railRow(session), "the session row is drawn"));
	await page.user.click(railRow(session)!);
	await waitFor(() => assert.equal(sessionInDom(), session), { interval: 10 });
	await waitFor(() => assert.ok(document.querySelector("[data-message]"), "the composer is drawn"));
}

/** The session the session frame draws now. */
function sessionInDom(): string | null {
	return (
		document.querySelector("[data-coding-session]")?.getAttribute("data-coding-session") ??
		document.querySelector("[data-transcript-session]")?.getAttribute("data-transcript-session") ??
		null
	);
}

it("forks a session from an answer's fork button into a new session with the entries up to that answer", async () => {
	const { root, folders } = await makeFolders("fork", ["work"]);
	const page = await componentPage({ as: "owner", address: homePath([], CodingApp) });
	try {
		const machine = await machineOfCase();
		const source = await makeSession(page.pi, "Source talk", machine, folders.work!, page.person);
		const t1 = 1_700_000_000_100;
		const t2 = 1_700_000_000_200;
		assert.equal(
			await seedEntries(source, [
				userEntry(10, page.person, "Owner", "Hello first", t1 - 1),
				assistantEntry(11, "First answer", t1),
				userEntry(12, page.person, "Owner", "Hello second", t2 - 1),
				assistantEntry(13, "Second answer", t2),
			]),
			4,
		);

		page.render(<Shown />);
		await openSession(page, source);
		await waitFor(() => assert.equal(document.querySelectorAll("[data-transcript-answer='final']").length, 2));
		const articles = [...document.querySelectorAll<HTMLElement>("[data-transcript-answer='final']")];
		const first = articles.find((article) => article.textContent?.includes("First answer"));
		assert.ok(first, "the first answer is drawn");
		const fork = first.querySelector<HTMLElement>("[data-transcript-fork]");
		assert.ok(fork, "the first answer has a fork button");
		// The fork button sits right of Quote in the foot's actions.
		const quote = first.querySelector("[data-transcript-quote]");
		assert.ok(quote, "the first answer has its quote button too");
		assert.ok(
			quote.compareDocumentPosition(fork) & Node.DOCUMENT_POSITION_FOLLOWING,
			"the fork button follows the quote button",
		);

		await page.user.click(fork);
		await waitFor(() => {
			const now = sessionInDom();
			assert.ok(now !== null && now !== source, "the forked session opens");
		});
		const target = sessionInDom()!;

		// The new session is beside the source, named for it, and holds only the entries through the first answer.
		const info = (await workspaceInfo(target)) as {
			readonly kind: string;
			readonly name: string;
			readonly parent: string | null;
		};
		assert.equal(info.kind, "pi.sessions.session");
		assert.equal(info.name, "Source talk (fork)");
		assert.equal(info.parent, page.pi);

		await waitFor(() => assert.equal(document.querySelectorAll("[data-transcript-answer='final']").length, 1));
		const text = document.body.textContent ?? "";
		assert.ok(text.includes("First answer"), "the forked transcript has the first answer");
		assert.ok(text.includes("Hello first"), "the forked transcript has the first prompt");
		assert.ok(!text.includes("Second answer"), "entries after the clicked answer are not copied");
		assert.ok(!text.includes("Hello second"), "inputs after the clicked answer are not copied");

		const copied = (await conversationEntries(target)) as readonly {
			readonly kind: string;
			readonly model?: readonly { readonly content?: unknown; readonly timestamp?: number }[];
		}[];
		assert.deepEqual(
			copied.map((entry) => entry.kind),
			["pi.harness.input", "pi.assistant"],
		);
		assert.equal(copied[1]?.model?.[0]?.timestamp, t1);
		assert.deepEqual(page.errors, []);
	} finally {
		page.render(null);
		await removeFolders(root);
	}
});

it("recalls sent messages with ArrowUp and ArrowDown in the composer", async () => {
	const { root, folders } = await makeFolders("history", ["work"]);
	const page = await componentPage({ as: "owner", address: homePath([], CodingApp) });
	try {
		const machine = await machineOfCase();
		const session = await makeSession(page.pi, "History talk", machine, folders.work!, page.person);
		await seedEntries(session, [
			userEntry(20, page.person, "Owner", "older prompt", 1_700_000_000_300),
			assistantEntry(21, "older answer", 1_700_000_000_350),
			userEntry(22, page.person, "Owner", "newer prompt", 1_700_000_000_400),
			assistantEntry(23, "newer answer", 1_700_000_000_450),
		]);

		page.render(<Shown />);
		await openSession(page, session);
		await waitFor(
			() => {
				const marker = document.querySelector("[data-pi-fix-history]");
				assert.ok(marker, "the history part is in the composer");
				assert.ok(marker.hasAttribute("data-history-ready"), "the history loaded");
				assert.equal(marker.getAttribute("data-history-count"), "2");
			},
			{ interval: 10 },
		);
		const prompt = document.querySelector<HTMLElement>("[data-message]");
		assert.ok(prompt, "the composer prompt");
		await page.user.click(prompt);
		const text = () => (prompt.textContent ?? "").replaceAll("\u200B", "").trim();

		await page.user.keyboard("{ArrowUp}");
		await waitFor(() => assert.equal(text(), "newer prompt"), { interval: 10 });
		await page.user.keyboard("{ArrowUp}");
		await waitFor(() => assert.equal(text(), "older prompt"), { interval: 10 });
		await page.user.keyboard("{ArrowUp}");
		await waitFor(() => assert.equal(text(), "older prompt"), { interval: 10 });
		await page.user.keyboard("{ArrowDown}");
		await waitFor(() => assert.equal(text(), "newer prompt"), { interval: 10 });
		await page.user.keyboard("{ArrowDown}");
		await waitFor(() => assert.equal(text(), ""), { interval: 10 });

		// What was typed is the draft ArrowDown returns to.
		await page.user.type(prompt, "my draft");
		await waitFor(() => assert.equal(text(), "my draft"), { interval: 10 });
		await page.user.keyboard("{ArrowUp}");
		await waitFor(() => assert.equal(text(), "newer prompt"), { interval: 10 });
		await page.user.keyboard("{ArrowDown}");
		await waitFor(() => assert.equal(text(), "my draft"), { interval: 10 });
		assert.deepEqual(page.errors, []);
		page.render(null);
	} finally {
		page.render(null);
		await removeFolders(root);
	}
});
