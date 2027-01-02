// The skills discovery on a real folder (`foundSkills`, `NodeExecutionEnv`): project skills first (the working
// folder's `.pi/skills` and `.agents/skills` up to the git root), then the user's (`~/.config/pi/skills`,
// `~/.agents/skills`); names, descriptions, sources, paths, `disable-model-invocation` and file modification time as
// the files say; a `SKILL.md` without a description skipped; loose `.md` files where pi counts them; one skill per
// name keeps the project's.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { foundSkills, uniqueByName } from "../skills-found.ts";

let root: string;
let home: string;
let project: string;

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "pi-skill-found-")));
	home = join(root, "home");
	project = join(root, "project");
	// The temp root is a git root, and the project is one too: the `.agents/skills` walk stops at them, never reaching a
	// real home folder above the temp folder.
	await mkdir(join(root, ".git"), { recursive: true });
	await mkdir(join(project, ".git"), { recursive: true });
	await skill(join(home, ".config", "pi", "skills", "user-skill"), {
		name: "user-skill",
		description: "A user skill.",
	});
	await skill(join(home, ".agents", "skills", "agents-skill"), { description: "A user agents skill." });
	await skill(join(home, ".config", "pi", "skills", "proj-skill"), {
		name: "proj-skill",
		description: "The user copy.",
	});
	await skill(join(project, ".pi", "skills", "proj-skill"), { name: "proj-skill", description: "The project copy." });
	await skill(join(project, ".pi", "skills", "group", "group-skill"), {
		name: "group-skill",
		description: "A grouped project skill.",
	});
	await skill(join(project, ".pi", "skills", "mention-only"), {
		name: "mention-only",
		description: "Only when mentioned.",
		disable: true,
	});
	await skill(join(project, ".agents", "skills", "proj-agents"), { description: "A project agents skill." });
	await writeFile(
		join(project, ".pi", "skills", "loose.md"),
		"---\nname: loose\ndescription: A loose file.\n---\nbody\n",
	);
	await mkdir(join(project, ".pi", "skills", "no-desc"), { recursive: true });
	await writeFile(join(project, ".pi", "skills", "no-desc", "SKILL.md"), "---\nname: no-desc\n---\nbody\n");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

it("finds project skills first and user skills after, with their fields from the files", async () => {
	const found = await foundSkills(where(), context);
	assert.equal(found.kind, "found");
	const byName = new Map(found.skills.map((skill) => [`${skill.name}|${skill.source}`, skill]));
	const withoutModified = ({ modified, ...rest }: NonNullable<ReturnType<typeof byName.get>>) => {
		assert.equal(typeof modified, "number", "carries its modification time");
		assert.ok(modified > 0, "a real modification time");
		return rest;
	};
	assert.deepEqual(withoutModified(byName.get("proj-skill|project")!), {
		name: "proj-skill",
		description: "The project copy.",
		path: join(project, ".pi", "skills", "proj-skill", "SKILL.md"),
		source: "project",
		disableModelInvocation: false,
	});
	assert.deepEqual(withoutModified(byName.get("group-skill|project")!), {
		name: "group-skill",
		description: "A grouped project skill.",
		path: join(project, ".pi", "skills", "group", "group-skill", "SKILL.md"),
		source: "project",
		disableModelInvocation: false,
	});
	assert.deepEqual(withoutModified(byName.get("loose|project")!), {
		name: "loose",
		description: "A loose file.",
		path: join(project, ".pi", "skills", "loose.md"),
		source: "project",
		disableModelInvocation: false,
	});
	assert.equal(
		byName.get("proj-agents|project")?.description,
		"A project agents skill.",
		"a folder's name without frontmatter name",
	);
	assert.deepEqual(byName.get("mention-only|project")?.disableModelInvocation, true);
	assert.deepEqual(
		byName.get("user-skill|user")?.path,
		join(home, ".config", "pi", "skills", "user-skill", "SKILL.md"),
	);
	assert.deepEqual(byName.get("agents-skill|user")?.path, join(home, ".agents", "skills", "agents-skill", "SKILL.md"));
	assert.ok(byName.has("proj-skill|user"), "the user's copy of a name is found too");
	// Project skills come before user ones; the git root stops the walk (nothing above the project is looked at).
	const names = found.skills.map((skill) => skill.name);
	assert.ok(names.indexOf("proj-skill") < names.lastIndexOf("proj-skill"));
	assert.equal(names.filter((name) => name === "no-desc").length, 0, "a SKILL.md without a description is no skill");
	assert.deepEqual(found.skipped, [
		{ path: join(project, ".pi", "skills", "no-desc", "SKILL.md"), source: "project" },
	]);
});

it("reads each skill file's modification time in whole milliseconds", async () => {
	const path = join(project, ".pi", "skills", "proj-skill", "SKILL.md");
	const when = new Date(1_700_000_000_123);
	await utimes(path, when, when);
	const found = await foundSkills(where(), context);
	const skill = found.kind === "found" ? found.skills.find((each) => each.name === "proj-skill") : undefined;
	assert.equal(skill?.modified, when.getTime());
});

it("keeps one skill per name: the first found (the project's)", async () => {
	const found = await foundSkills(where(), context);
	const unique = uniqueByName(found.skills);
	const copies = unique.filter((skill) => skill.name === "proj-skill");
	assert.equal(copies.length, 1);
	assert.equal(copies[0]!.source, "project");
	assert.equal(copies[0]!.description, "The project copy.");
});

it("finds only the user's skills when the working folder doesn't exist", async () => {
	const found = await foundSkills({ ...where(), folder: join(root, "missing") }, context);
	assert.deepEqual(found.skills.map((skill) => skill.name).sort(), ["agents-skill", "proj-skill", "user-skill"]);
	assert.equal(found.skipped.length, 0);
});

/** The environment to read with: the machine's own files, no working folder of its own. */
function where() {
	return { env: new NodeExecutionEnv({ cwd: "/" }), home, folder: project };
}

/** Writes `dir`'s `SKILL.md` with the frontmatter given (name and description left out when not given). */
async function skill(
	dir: string,
	fields: { readonly name?: string; readonly description?: string; readonly disable?: boolean },
): Promise<void> {
	const lines = [
		...(fields.name === undefined ? [] : [`name: ${fields.name}`]),
		...(fields.description === undefined ? [] : [`description: ${fields.description}`]),
		...(fields.disable === true ? ["disable-model-invocation: true"] : []),
	];
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "SKILL.md"), `---\n${lines.join("\n")}\n---\nbody\n`);
}
