// The agent's cron tool's own words and interface, in a session's worker in this process (testHarness, a scripted
// model): one tool, `vksir__cron__tools__cron` (action: create | list | delete), answering the pi extension's English
// results and refusals (piCronPrompt), with Pi Roam's facts (the job belongs to this session and outlives a restart).
// The delivery of fires is proven in plugin.test.ts, on a real server with a forked worker.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	type ToolResultText,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CRON = "tools.vksir__cron__tools__cron";

let t: TestServer;
let h: TestHarness;
beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
	}
});

/** The value a codemode tool result carried: its script's answer (a string as it is; an array or object as JSON). */
function outputOf(result: ToolResultText | undefined): unknown {
	const text = result?.text ?? "";
	const at = text.indexOf("\nOutput:\n");
	assert.ok(at >= 0, `no script output in the tool result: ${text}`);
	const raw = text.slice(at + "\nOutput:\n".length);
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

/** Runs one codemode script as the session's agent and waits for its run to settle. */
async function script(code: string): Promise<void> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const record = await h.ask("Go.", context);
	assert.equal(record.status, "done");
}

it("is one tool, and answers create, list and delete in the pi extension's words", async () => {
	await script(`return await ${CRON}({ action: "create", cron: "*/5 * * * *", prompt: "Check the build." });`);
	const created = outputOf(h.results()[0]) as string;
	const id = /^cron job ([0-9a-f-]+) created /.exec(created)?.[1];
	assert.ok(id !== undefined, created);
	assert.ok(created.startsWith(`cron job ${id} created (Every 5 minutes, recurring). It fires next at `), created);
	assert.ok(created.endsWith("; run its prompt now as the first iteration instead of waiting for it."), created);
	assert.match(created, /fires next at \d+[/-]\d+[/-]\d+,? \d+:\d+/, "the next fire reads as a local date and time");

	await script(`return await ${CRON}({ action: "list" });`);
	const listed = outputOf(h.results().at(-1)) as string;
	assert.ok(listed.startsWith(`${id} — Every 5 minutes (*/5 * * * *) · next in `), listed);
	assert.ok(listed.endsWith(": Check the build."), listed);

	await script(`return await ${CRON}({ action: "delete", id: "${id}" });`);
	assert.equal(outputOf(h.results().at(-1)), `cron job ${id} deleted.`);
	await script(`return await ${CRON}({ action: "list" });`);
	assert.equal(outputOf(h.results().at(-1)), "cron list: no jobs.");
});

it("says a one-shot's words and lists it as one-shot", async () => {
	await script(
		`return await ${CRON}({ action: "create", cron: "0 * * * *", prompt: "Hourly ping.", recurring: false });`,
	);
	assert.match(
		outputOf(h.results()[0]) as string,
		/^cron job [0-9a-f-]+ created \(Every hour, one-shot\)\. It fires once at .+, then deletes itself\.$/,
	);
	await script(`return await ${CRON}({ action: "list" });`);
	const listed = outputOf(h.results().at(-1)) as string;
	assert.ok(listed.startsWith("cron job") === false);
	assert.match(
		listed,
		/^[0-9a-f-]+ — Every hour \(0 \* \* \* \*\) · next in \d+\w*( · fired \d+x)? · one-shot: Hourly ping\.$/,
	);
});

it("refuses in the pi extension's words: missing fields, bad expressions, unknown ids", async () => {
	await script(
		`const c = ${CRON}; return [ ` +
			`await c({ action: "create", cron: "*/5 * * * *" }), ` +
			`await c({ action: "create", cron: "every day", prompt: "x" }), ` +
			`await c({ action: "create", cron: "15m", prompt: "x" }), ` +
			`await c({ action: "create", cron: "0 0 31 2 *", prompt: "x" }), ` +
			`await c({ action: "delete" }), ` +
			`await c({ action: "delete", id: "nope" }), ` +
			`await c({ action: "list" }) ]; `,
	);
	assert.deepEqual(outputOf(h.results()[0]), [
		"Error: create requires both cron and prompt.",
		"Error: invalid cron expression 'every day'. Expected 5 fields: minute hour day-of-month month day-of-week.",
		// The agents' create takes a 5-field expression only: intervals belong to the panel (the pi extension's /cron).
		"Error: invalid cron expression '15m'. Expected 5 fields: minute hour day-of-month month day-of-week.",
		"Error: cron expression '0 0 31 2 *' does not match any calendar date in the next year.",
		"Error: id is required for delete.",
		"Error: no cron job with id 'nope'.",
		"cron list: no jobs.",
	]);
});
