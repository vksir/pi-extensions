// The hidden skills in the model's prompt with a real server, a real session worker and a faux model (`testServer`,
// `testHarness`): the prompt's `skills` section lists the skills found in a project folder; a settings thing nearer
// (made in the session) hides a skill from that list by its exact name (in any case), and switching it back lists it
// again; no pattern hides anything. The section the model receives is `h.sections().get("skills")`.
//
// `testServer` links the plugins under test into its folder (`fs.symlink`), which Windows refuses without Developer
// Mode or an elevated shell: the cases are skipped there, saying so, and run everywhere symlinks are allowed.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type ThingId,
	until,
	type Watchable,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { SkillSettingsKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Whether a folder symlink can be made here: Windows without Developer Mode or an elevated shell can't. */
async function symlinksAllowed(): Promise<boolean> {
	const dir = await mkdtemp(join(tmpdir(), "pi-skill-link-"));
	try {
		await symlink(dir, join(dir, "link"), "dir");
		return true;
	} catch {
		return false;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The cases' options: skipped where symlinks are refused (`testServer` links its plugins). */
const ONLY_WITH_SYMLINKS = (await symlinksAllowed())
	? {}
	: { skip: "this machine refuses folder symlinks (Windows without Developer Mode or an elevated shell)" };

/** The skill folders the case's project holds: one at the skills folder's top, one in a group, one of `.agents`. */
const SKILLS = [
	".pi/skills/skill-test-alpha",
	".pi/skills/group/skill-test-beta",
	".agents/skills/skill-test-gamma",
] as const;

let t: TestServer;
let h: TestHarness;
let project: string;

beforeEach(async () => {
	project = await realpath(await mkdtemp(join(tmpdir(), "pi-skill-agent-")));
	// A git root at the project: the `.agents/skills` walk stops here, never reaching a home folder's.
	await mkdir(join(project, ".git"), { recursive: true });
	for (const folder of SKILLS) {
		const name = folder.split("/").at(-1)!;
		await mkdir(join(project, folder), { recursive: true });
		await writeFile(
			join(project, folder, "SKILL.md"),
			`---\nname: ${name}\ndescription: The ${name} skill of the pi-skill test.\n---\n${name} body.\n`,
		);
	}
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const location = await locationOf();
	// The worker loads the plugins under test and `pi.prompt`'s worker facet, which renders the prompt's skills section.
	h = await testHarness(t, { plugins: [ROOT, builtInPlugin("prompt")], location }, context);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		await rm(project, { recursive: true, force: true });
	}
});

/** This device and the project folder, as the session's location. */
function locationOf() {
	return t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		const machine = (await until(one.thing, (thing) => thing !== "", within("This device", ctx))) as MachineId;
		return { machine, folder: ids.folder(project) as FolderPath };
	}, context);
}

/** Asks the agent one thing on the faux model; answers the prompt's `skills` section as the model got it. */
async function skillsListed(): Promise<string> {
	h.respond([fauxAssistantMessage([fauxText("Done.")])]);
	await h.ask("Hello.", context);
	return h.sections().get("skills") ?? "";
}

/** Makes a settings thing in the session (a nearer one than Pi's seed) as the machine's owner; its id. */
async function settingsInSession(input: { hidden?: string[] }): Promise<ThingId> {
	const who = await owner(t, context);
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeThing(
			things,
			SkillSettingsKind,
			{ workspace: h.workspace, name: "Pi Skill", input, by: { kind: "person", person: who.person } },
			ctx,
		);
		return made.thing;
	}, context);
}

/** Switches skill `name` shown or hidden in settings thing `thing` in the session, as the machine's owner. */
async function switchSkill(thing: ThingId, name: string, visible: boolean): Promise<void> {
	await t.host.root(async (ctx) => {
		const edit = withTicks(await ctx.get(SkillSettingsKind.contract, { workspace: h.workspace, thing }), "edit");
		assert.ok(edit !== undefined, "the owner edits the settings");
		await edit.switchSkill({ name, visible }, ctx);
	}, context);
}

/** The session worker's held settings `thing`, its `read` member as the worker follows it. */
async function heldRead(thing: ThingId) {
	const held = await h.held(thing, (entry) => entry.kind === SkillSettingsKind.name, context);
	const read = withTicks(held.ref, "read");
	assert.ok(read !== undefined, "the session's agents read the settings");
	return { hidden: read.hidden as unknown as Watchable<readonly string[]> };
}

it(
	"lists the project's skills, hides the one its name entry matches, and lists it again when switched on",
	ONLY_WITH_SYMLINKS,
	async () => {
		const listed = await skillsListed();
		for (const folder of SKILLS) assert.ok(listed.includes(folder.split("/").at(-1)!), `${folder} listed at first`);

		const settings = await settingsInSession({ hidden: ["skill-test-beta"] });
		const read = await heldRead(settings);
		await until(
			read.hidden,
			(hidden) => hidden.includes("skill-test-beta"),
			within("the worker's hidden names", context),
		);

		const hidden = await skillsListed();
		assert.ok(!hidden.includes("skill-test-beta"), "beta hidden by its name");
		assert.ok(hidden.includes("skill-test-alpha"), "alpha still listed");
		assert.ok(hidden.includes("skill-test-gamma"), "gamma still listed");

		await switchSkill(settings, "skill-test-beta", true);
		await until(read.hidden, (hidden) => hidden.length === 0, within("the name switched on the worker", context));
		const back = await skillsListed();
		assert.ok(back.includes("skill-test-beta"), "beta listed again once switched on");
	},
);

it(
	"hides by exact name only: a pattern entry hides nothing, and a name in another case hides its skill",
	ONLY_WITH_SYMLINKS,
	async () => {
		const settings = await settingsInSession({ hidden: ["skills/group/*", "skill-test-alpha"] });
		const read = await heldRead(settings);
		await until(
			read.hidden,
			(hidden) => hidden.includes("skill-test-alpha"),
			within("the worker's hidden names", context),
		);
		const listed = await skillsListed();
		assert.ok(!listed.includes("skill-test-alpha"), "alpha hidden by its name");
		assert.ok(listed.includes("skill-test-beta"), "the pattern hides nothing");
		assert.ok(listed.includes("skill-test-gamma"), "gamma still listed");

		await switchSkill(settings, "SKILL-TEST-ALPHA", true);
		await until(
			read.hidden,
			(hidden) => !hidden.some((name) => name.toLowerCase() === "skill-test-alpha"),
			within("the name switched on in another case", context),
		);
		assert.ok((await skillsListed()).includes("skill-test-alpha"), "alpha listed again");
	},
);
