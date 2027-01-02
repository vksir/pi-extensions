// The VK Title plugin end to end on a real server with a session's worker forked as a real process and a scripted
// model (`testServer`, `SessionControl`, `testModelProvider`): a session made with `nameFromFirstMessage` is renamed
// from its first-message name to the model's title; a name someone chose is never replaced; `enabled` off makes no
// call; a configured title model wins over the session's, and an unoffered configured model falls back to the
// session's own. `testServer` links the plugins under test into its folder (`fs.symlink`), which Windows refuses
// without Developer Mode or an elevated shell: the cases are skipped there, saying so, and run everywhere symlinks
// are allowed.
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	sessionOf,
	type ThingId,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { TitleSettingsKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Whether a folder symlink can be made here: Windows without Developer Mode or an elevated shell can't. */
async function symlinksAllowed(): Promise<boolean> {
	const dir = await mkdtemp(join(tmpdir(), "pi-title-link-"));
	try {
		await symlink(dir, join(dir, "link"), "dir");
		return true;
	} catch {
		return false;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const ONLY_WITH_SYMLINKS = (await symlinksAllowed())
	? {}
	: { skip: "this machine refuses folder symlinks (Windows without Developer Mode or an elevated shell)" };

let t: TestServer;
let owner: PagePerson;
let pi: WorkspaceId;

beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
});
afterEach(async () => {
	await t?.close(context);
});

/** A faux model provider in Pi whose scripted answers are `script`; its thing id. */
async function providerWith(script: readonly string[]): Promise<ProviderId> {
	return testModelProvider(t, { workspace: pi, by: owner, script }, context);
}

/** Builds the model choice `{ provider, model: faux-1, thinking: off }` for `provider`. */
function fauxChoice(provider: ProviderId): ModelChoice {
	return { provider, model: ids.model("faux-1"), thinking: "off" };
}

/** Makes a session in Pi by the owner; its id. */
async function makeSession(
	name: string,
	model: ModelChoice,
	options: { readonly fromFirstMessage?: boolean } = {},
): Promise<SessionId> {
	const workspace = await t.host.root(
		async (ctx) =>
			(
				await makeWorkspace(
					await ctx.get(Things, {}),
					SessionWorkspace,
					{
						workspace: pi,
						name,
						input: {
							model,
							...(options.fromFirstMessage === true ? { nameFromFirstMessage: true } : {}),
						},
						by: { kind: "person", person: owner.person },
					},
					ctx,
				)
			).workspace,
		context,
	);
	return sessionOf(workspace);
}

/** Sends `text` to session `session`'s main conversation as the machine's owner. */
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

/** Session `session`'s name now. */
async function nameOf(session: SessionId): Promise<string> {
	return t.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: session });
		try {
			return ref.info.value.name;
		} finally {
			ref.release();
		}
	}, context);
}

/** Waits until session `session`'s name is `expected` (up to `withinMs`). */
async function namedAs(session: SessionId, expected: string, withinMs = 60_000): Promise<void> {
	const started = Date.now();
	for (;;) {
		const name = await nameOf(session);
		if (name === expected) return;
		if (Date.now() - started > withinMs)
			throw new Error(`timed out waiting for the name "${expected}" (was "${name}")`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Session `session`'s newest final answers, as SessionControl reads them. */
async function answersOf(session: SessionId) {
	return t.host.root(
		async (root) => (await root.get(SessionControl, { session })).answer({ entries: 100 }, root),
		context,
	);
}

/** Waits until `session` has an answer whose text is `text` (up to `withinMs`). */
async function answeredWith(session: SessionId, text: string, withinMs = 60_000): Promise<void> {
	const started = Date.now();
	for (;;) {
		const { answers } = await answersOf(session);
		if (answers.some((answer) => answer.text === text)) return;
		if (Date.now() - started > withinMs) throw new Error(`timed out waiting for the answer "${text}"`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** The title settings thing seeded in Pi; its id. */
async function seededSettings(): Promise<ThingId> {
	const one = await t.host.get(OneThing, { kind: TitleSettingsKind.name }, context);
	try {
		return (await until(one.thing, (thing) => thing !== "", context)) as ThingId;
	} finally {
		one.release();
	}
}

/** Writes `patch` into the title settings thing seeded in Pi, as the machine's owner. */
async function setTitleSettings(patch: { enabled?: boolean; model?: ModelChoice | null }): Promise<void> {
	const thing = await seededSettings();
	await t.host.root(
		async (ctx) => {
			const edit = withTicks(await ctx.get(TitleSettingsKind.contract, { workspace: pi, thing }), "edit");
			assert.ok(edit, "the owner edits the title settings");
			await edit.set(patch, ctx);
		},
		context,
		{ principal: owner },
	);
}

const MESSAGE = "Fix the login bug on Safari, the button does nothing when tapped.";

it("renames a session still named from its first message to the model's title", ONLY_WITH_SYMLINKS, async () => {
	const provider = await providerWith(['{"title": "Fix mobile login"}']);
	const session = await makeSession("Session", fauxChoice(provider), { fromFirstMessage: true });
	await say(session, MESSAGE);
	await namedAs(session, "Fix mobile login");
});

it("leaves a chosen session name alone and makes no title call to replace it", ONLY_WITH_SYMLINKS, async () => {
	const provider = await providerWith(["Done."]);
	const session = await makeSession("My notes", fauxChoice(provider));
	await say(session, "Please review my notes.");
	await answeredWith(session, "Done.");
	// The built-in naming would have used the raw first message had this been a nameFromFirstMessage session; the
	// title model would have answered "Done." — neither may replace the chosen name.
	await new Promise((resolve) => setTimeout(resolve, 1000));
	assert.equal(await nameOf(session), "My notes");
});

it("names nothing while the switch is off", ONLY_WITH_SYMLINKS, async () => {
	await setTitleSettings({ enabled: false });
	const provider = await providerWith(['{"title": "Should not appear"}']);
	const session = await makeSession("Session", fauxChoice(provider), { fromFirstMessage: true });
	await say(session, MESSAGE);
	await answeredWith(session, '{"title": "Should not appear"}');
	await namedAs(session, MESSAGE);
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal(await nameOf(session), MESSAGE, "the built-in first-message name stays");
});

it("uses the configured title model when it is offered", ONLY_WITH_SYMLINKS, async () => {
	const sessionProvider = await providerWith(["Done."]);
	const titleProvider = await providerWith(['{"title": "Configured title"}']);
	await setTitleSettings({ model: fauxChoice(titleProvider) });
	const session = await makeSession("Session", fauxChoice(sessionProvider), { fromFirstMessage: true });
	await say(session, MESSAGE);
	await namedAs(session, "Configured title");
});

it("falls back to the session's model when the configured one is not offered", ONLY_WITH_SYMLINKS, async () => {
	const sessionProvider = await providerWith(['{"title": "Fallback title"}']);
	await setTitleSettings({
		model: { provider: "missing-provider" as ProviderId, model: ids.model("missing-model"), thinking: "off" },
	});
	const session = await makeSession("Session", fauxChoice(sessionProvider), { fromFirstMessage: true });
	await say(session, MESSAGE);
	await namedAs(session, "Fallback title");
});
