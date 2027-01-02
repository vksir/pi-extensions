// The cron plugin end to end on a real server with a session's worker forked as a real process and a scripted model:
// the agent's `cron` tool makes, lists and deletes this session's jobs; a due job fires once into the session's agent
// as an input authored by the plugin, who answers; a one-shot deletes itself; the panel's SessionCron object lets a
// person at Editor of the session make and delete jobs while a Viewer only reads them, the schedule left empty meaning
// 15m, and a repeating job runs its first iteration at once; a fire due while the agent works waits as a pending
// catch-up (`missed`) delivered on becoming idle, and a hand's Stop drops it (D51); the scheduler fires on its own
// clock at the next minute boundary (slow); a restart keeps the jobs; forgetting a session takes its jobs. The tool's
// own words (the pi extension's) are proven in tool.test.ts, in the in-process worker.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CronToolsKind, MAX_JOBS } from "../contract.ts";
import { CronStore, type Passed } from "../own.server.ts";
import { SessionCron } from "../own.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

let t: TestServer;
let owner: PagePerson;

beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
});
afterEach(async () => {
	await t?.close(context);
});

/** A session in Pi whose agent answers with `script` in turn (its last answer repeating); its id. */
async function sessionWith(script: readonly string[]): Promise<SessionId> {
	const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(t, { workspace: pi, by: owner, script }, context);
	// The cron tool's kind is seeded in Pi: the session's agent holds it once it is there.
	const seed = await t.host.get(OneThing, { kind: CronToolsKind.name }, context);
	try {
		await until(seed.thing, (thing) => thing !== "", context);
	} finally {
		seed.release();
	}
	const workspace = await t.host.root(
		async (ctx) =>
			(
				await makeWorkspace(
					await ctx.get(Things, {}),
					SessionWorkspace,
					{
						workspace: pi,
						name: "Cron",
						input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
						by: { kind: "person", person: owner.person },
					},
					ctx,
				)
			).workspace,
		context,
	);
	return sessionOf(workspace);
}

/** Sends `text` to session `session`'s agent as the machine's owner, a person's input. */
async function say(session: SessionId, text: string): Promise<void> {
	await t.host.root(async (root) => {
		await (await root.get(SessionControl, { session })).send(
			{
				text,
				author: { kind: "person", person: owner.person, name: owner.name },
				requestId: uuidv7(),
				whenBusy: "followUp",
			},
			root,
		);
	}, context);
}

/** Session `session`'s newest final answers, as SessionControl reads them. */
async function answersOf(session: SessionId) {
	return t.host.root(
		async (root) => (await root.get(SessionControl, { session })).answer({ entries: 100 }, root),
		context,
	);
}

/** Waits until `session`'s answers hold one whose text is `text` (up to `withinMs`); answers that one. */
async function answeredWith(session: SessionId, text: string, withinMs = 60_000) {
	const started = Date.now();
	for (;;) {
		const { answers } = await answersOf(session);
		const found = answers.find((answer) => answer.text === text);
		if (found !== undefined) return found;
		if (Date.now() - started > withinMs) throw new Error(`timed out waiting for the answer "${text}"`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Session `session`'s cron jobs, as its store reads them. */
async function jobsOf(session: SessionId) {
	return t.host.root(async (ctx) => (await ctx.get(CronStore, {})).list({ session }, ctx), context);
}

/** One scheduler pass at `now` (what the scheduler's routine runs; time driven by the test). */
async function runDue(now: number): Promise<Passed[]> {
	return t.host.root(async (root) => (await root.get(CronStore, {})).run({ now: now as never }, root), context);
}

/** The panel's create, as the machine's owner (Editor of the session). */
async function panelCreate(session: SessionId, args: { schedule: string; prompt: string; recurring: boolean }) {
	return t.host.root(
		async (ctx) => {
			const held = withTicks(await ctx.get(SessionCron, { session }), "edit");
			assert.ok(held, "the owner may edit the session's cron jobs");
			return held.create(args, ctx);
		},
		context,
		{ principal: owner },
	);
}

/** A store create, as the server (no agent turn, no immediate fire). */
async function storeCreate(session: SessionId, cron: string, prompt: string, recurring = true) {
	return t.host.root(
		async (ctx) => (await ctx.get(CronStore, {})).create({ session, cron, prompt, recurring, immediate: false }, ctx),
		context,
	);
}

/** The cron tool, as a codemode script's object. */
const CRON = "tools.vksir__cron__tools__cron";

/** A cron expression matching the given moment (local time). */
function cronAt(at: Date): string {
	return `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`;
}

it("makes, lists, fires into the session and deletes a repeating job through the agent's cron tool", async () => {
	const session = await sessionWith([
		callAnswer("codemode", {
			code: `return await ${CRON}({ action: "create", cron: "*/5 * * * *", prompt: "Check the build." });`,
		}),
		callAnswer("codemode", { code: `return await ${CRON}({ action: "list" });` }),
		"Done.",
		// The fired run's answer (a request of its own, in the same conversation).
		"Cron fired: checked.",
		callAnswer("codemode", {
			code:
				`const text = await ${CRON}({ action: "list" }); ` +
				`const id = /^([0-9a-f-]+) —/m.exec(text)[1]; ` +
				`return await ${CRON}({ action: "delete", id });`,
		}),
		"Deleted.",
	]);

	// The agent makes a cron job for its session, lists it, and answers.
	await say(session, "Schedule a build check every 5 minutes.");
	await answeredWith(session, "Done.");
	const [job] = (await jobsOf(session)).jobs;
	assert.ok(job, "the agent's create made a job in its session");
	assert.equal(job.cron, "*/5 * * * *");
	assert.equal(job.human, "Every 5 minutes");
	assert.equal(job.prompt, "Check the build.");
	assert.equal(job.recurring, true);
	assert.equal(
		job.fireCount,
		0,
		"the agent's create does not fire now (its answer tells the agent to run the prompt itself)",
	);
	assert.equal(job.missed, 0);

	// Its time comes: the fire places the framed prompt in the session's main conversation as an input authored by the
	// plugin, the agent answers, and the schedule moves past the fire.
	const fired = await runDue(job.nextFireAt);
	assert.deepEqual(fired, [{ id: job.id, fireCount: 1, catchUp: false }]);
	const answer = await answeredWith(session, "Cron fired: checked.");
	assert.deepEqual(answer.author, { kind: "plugin", plugin: "vksir.cron", name: "Cron" });
	const afterFire = (await jobsOf(session)).jobs[0]!;
	assert.equal(afterFire.fireCount, 1);
	assert.ok(afterFire.nextFireAt > job.nextFireAt);

	// The agent lists and deletes it by its id.
	await say(session, "Cancel the job.");
	await answeredWith(session, "Deleted.");
	assert.deepEqual((await jobsOf(session)).jobs, []);
});

it("fires a one-shot once then deletes it", async () => {
	const at = new Date(Date.now() + 2 * 60_000);
	at.setSeconds(0, 0);
	const session = await sessionWith([
		callAnswer("codemode", {
			code: `return await ${CRON}({ action: "create", cron: "${cronAt(at)}", prompt: "Ping once.", recurring: false });`,
		}),
		"Done.",
		"Pinged.",
	]);
	await say(session, "Ping me once.");
	await answeredWith(session, "Done.");
	const [job] = (await jobsOf(session)).jobs;
	assert.ok(job);
	assert.equal(job.recurring, false);
	assert.equal(job.cron, cronAt(at));

	assert.deepEqual(await runDue(job.nextFireAt), [{ id: job.id, fireCount: 1, catchUp: false }]);
	await answeredWith(session, "Pinged.");
	assert.deepEqual((await jobsOf(session)).jobs, []);
	assert.deepEqual(await runDue(job.nextFireAt), []);
});

it("the panel: an empty schedule is 15m, a repeating job runs its first iteration at once, rounding and refusals as before", async () => {
	const session = await sessionWith(["Default done.", "Once done."]);
	// Empty schedule + repeat: every 15 minutes, and its first iteration (fire 1) is placed now, queued if busy.
	const made = await panelCreate(session, { schedule: "", prompt: "Default.", recurring: true });
	assert.equal(made.job.cron, "*/15 * * * *");
	assert.equal(made.job.recurring, true);
	assert.equal(made.defaulted, true);
	assert.equal(made.note, undefined);
	assert.equal(made.job.fireCount, 1, "its first iteration was claimed now");
	const first = await answeredWith(session, "Default done.");
	assert.deepEqual(first.author, { kind: "plugin", plugin: "vksir.cron", name: "Cron" });
	const [stored] = (await jobsOf(session)).jobs;
	assert.equal(stored?.fireCount, 1);
	assert.ok(
		stored !== undefined && stored.nextFireAt > made.job.createdAt,
		"its next fire is still the next quarter hour",
	);

	// Empty schedule, one-shot: 15m from now, no immediate fire.
	const once = await panelCreate(session, { schedule: "", prompt: "Once.", recurring: false });
	assert.equal(once.job.recurring, false);
	assert.equal(once.defaulted, true);
	assert.equal(once.job.fireCount, 0, "a one-shot waits for its one moment");
	assert.equal(once.job.cron.split(" ").length, 5);
	await runDue(once.job.nextFireAt);
	await answeredWith(session, "Once done.");

	// An interval with rounding reports it; a cron expression is taken as written.
	const rounded = await panelCreate(session, { schedule: "90m", prompt: "Rounded.", recurring: true });
	assert.equal(rounded.job.cron, "0 */2 * * *");
	assert.deepEqual(rounded.note, { kind: "rounded-hours", hours: 2 });
	assert.equal(rounded.defaulted, false);
	const written = await panelCreate(session, { schedule: "0 9 * * 1-5", prompt: "Weekdays.", recurring: false });
	assert.equal(written.job.cron, "0 9 * * 1-5");
	assert.equal(written.defaulted, false);

	// Refusals.
	await assert.rejects(
		() => panelCreate(session, { schedule: "every day", prompt: "x", recurring: true }),
		/invalid schedule/,
	);
	await assert.rejects(
		() => panelCreate(session, { schedule: "0 0 31 2 *", prompt: "x", recurring: true }),
		/does not match any calendar date/,
	);
	await assert.rejects(
		() => panelCreate(session, { schedule: "5m", prompt: "   ", recurring: true }),
		/the prompt is empty/,
	);
});

it("the cap: MAX_JOBS jobs in all, the next refused; forgetting a session clears its jobs", async () => {
	const session = await sessionWith(["ok"]);
	for (let n = 0; n < MAX_JOBS; n++) await storeCreate(session, "0 0 1 1 *", `Job ${n}.`);
	assert.equal((await jobsOf(session)).jobs.length, MAX_JOBS);
	await assert.rejects(
		() => panelCreate(session, { schedule: "15m", prompt: "One too many.", recurring: true }),
		/too many cron jobs/,
	);
	await t.host.root(async (ctx) => (await ctx.get(CronStore, {})).forget({ session }, ctx), context);
	assert.deepEqual((await jobsOf(session)).jobs, []);
});

it("a fire due while the agent works waits as a pending catch-up, delivered once idle (D5)", async () => {
	const at = new Date(Date.now() + 2 * 60_000);
	at.setSeconds(0, 0);
	const session = await sessionWith(["Alpha done.", "Beta done."]);
	const a = await storeCreate(session, cronAt(at), "Alpha");
	const b = await storeCreate(session, cronAt(at), "Beta");
	assert.equal(a.nextFireAt, b.nextFireAt, "both due at the same moment");

	// One pass at that moment: the session gets one fire (A); B becomes a pending catch-up (serialized).
	const first = await runDue(at.getTime());
	assert.deepEqual(first, [{ id: a.id, fireCount: 1, catchUp: false }]);
	assert.deepEqual(
		(await jobsOf(session)).jobs.map((job) => [job.id, job.fireCount, job.missed]),
		[
			[a.id, 1, 0],
			[b.id, 0, 1],
		],
	);
	await answeredWith(session, "Alpha done.");

	// Idle again: the pending catch-up is delivered at once (not waiting for the next cron time), its fire counted and
	// its pending count cleared.
	const caught = await runDue(at.getTime());
	assert.deepEqual(caught, [{ id: b.id, fireCount: 1, catchUp: true }]);
	assert.deepEqual(
		(await jobsOf(session)).jobs.map((job) => [job.id, job.fireCount, job.missed]),
		[
			[a.id, 1, 0],
			[b.id, 1, 0],
		],
	);
	await answeredWith(session, "Beta done.");
});

it("a hand's Stop of the session drops the pending catch-ups (D51)", async () => {
	const at = new Date(Date.now() + 2 * 60_000);
	at.setSeconds(0, 0);
	const session = await sessionWith(["Alpha done.", "Beta done."]);
	const a = await storeCreate(session, cronAt(at), "Alpha");
	const b = await storeCreate(session, cronAt(at), "Beta");
	await runDue(at.getTime());
	await answeredWith(session, "Alpha done.");
	assert.equal((await jobsOf(session)).jobs.find((job) => job.id === b.id)?.missed, 1);

	// The session's last run as stopped by hand (its facts' summary): the pending catch-up is dropped, nothing delivered.
	const store = await thingsStore(t.host, context);
	await store.setFacts(
		{
			row: session,
			kind: SessionWorkspace.name,
			attention: "none",
			summary: { run: "stopped", busy: 0, answeredAt: 0, main: "1" },
		},
		context,
	);
	assert.deepEqual(await runDue(at.getTime()), []);
	const jobs = (await jobsOf(session)).jobs;
	assert.equal(jobs.find((job) => job.id === b.id)?.missed, 0, "the pending catch-up was dropped");
	assert.equal(jobs.find((job) => job.id === b.id)?.fireCount, 0, "and never fired");
	assert.ok(!(await answersOf(session)).answers.some((each) => each.text === "Beta done."));
	void a;
});

it("fires on the scheduler's own clock at the next minute boundary (slow: waits out a real minute)", async () => {
	// `*` `*` `*` `*` `*`: every minute, so its first fire is the next minute boundary, under 61 s away.
	const session = await sessionWith([
		callAnswer("codemode", {
			code: `return await ${CRON}({ action: "create", cron: "* * * * *", prompt: "Tick once." });`,
		}),
		"Done.",
		"Tick.",
	]);
	await say(session, "Tick every minute.");
	await answeredWith(session, "Done.");
	const [job] = (await jobsOf(session)).jobs;
	assert.ok(job);
	assert.equal(job.fireCount, 0, "the agent's create does not fire now");
	const wait = job.nextFireAt - Date.now();
	assert.ok(wait > 0 && wait <= 61_000, `the next minute boundary is under 61 s away (${wait} ms)`);
	// The scheduler routine (CronStore's onLive) wakes by itself at that deadline: the input arrives and the agent answers.
	const answer = await answeredWith(session, "Tick.", 90_000);
	assert.deepEqual(answer.author, { kind: "plugin", plugin: "vksir.cron", name: "Cron" });
	const [after] = (await jobsOf(session)).jobs;
	assert.ok(after);
	assert.ok(after.fireCount >= 1, "fired at least once");
	assert.ok(after.nextFireAt > job.nextFireAt, "its schedule moved past that fire");
});

it("keeps a session's jobs across a restart of the server", async () => {
	const session = await sessionWith(["ok"]);
	const created = await panelCreate(session, { schedule: "1h", prompt: "Hourly report.", recurring: false });
	// A new server on the same data directory: the jobs' table is the server's store.
	t = await t.restart(context);
	const [job] = (await jobsOf(session)).jobs;
	assert.ok(job, "the job survived the restart");
	assert.equal(job.id, created.job.id);
	assert.equal(job.cron, created.job.cron);
	assert.equal(job.prompt, created.job.prompt);
	assert.equal(job.nextFireAt, created.job.nextFireAt);
});

it("lets a person at Editor of the session make and delete jobs through SessionCron, a Viewer only read them", async () => {
	const session = await sessionWith(["ok"]);
	const ann = await person(t, { name: "Ann", in: [session], role: "editor" }, context);
	const bob = await person(t, { name: "Bob", in: [session], role: "viewer" }, context);

	const created = await t.host.root(
		async (ctx) => {
			const held = withTicks(await ctx.get(SessionCron, { session }), "edit");
			return held?.create({ schedule: "1h", prompt: "Hourly report.", recurring: false }, ctx);
		},
		context,
		{ principal: ann },
	);
	assert.ok(created);
	assert.equal(created.job.recurring, false);
	assert.match(created.job.cron, /^\d+ \d+ \d+ \d+ \*$/);

	// A Viewer reads the session's jobs and is given no edit.
	const seen = await t.host.root(
		async (ctx) => {
			const held = await ctx.get(SessionCron, { session });
			return {
				canEdit: held.remove !== undefined,
				jobs: await until(held.jobs, (jobs) => jobs.length === 1, within("Ann's job", ctx)),
			};
		},
		context,
		{ principal: bob },
	);
	assert.equal(seen.canEdit, false);
	assert.equal(seen.jobs[0]!.id, created.job.id);

	// Someone with no role at the session gets nothing of it (denied as an unknown session is).
	const outsider = await person(t, { name: "Ola" }, context);
	await refused(
		t.host.root(
			async (ctx) => {
				const held = await ctx.get(SessionCron, { session });
				return held.jobs;
			},
			context,
			{ principal: outsider },
		),
		"forbidden",
	);

	// Ann deletes it.
	const removed = await t.host.root(
		async (ctx) => {
			const held = withTicks(await ctx.get(SessionCron, { session }), "edit");
			return held?.remove({ id: created.job.id }, ctx);
		},
		context,
		{ principal: ann },
	);
	assert.deepEqual(removed, { deleted: true });
	assert.deepEqual((await jobsOf(session)).jobs, []);
});
