// Node-side helpers for the component test (`// roam-test: server test/settings-form.node.ts`): the `server()` hook
// leaves the ssh built-in out (its `pi.ssh.access` fails to activate on Windows without the pi-env daemon, ERNDL-1059,
// and this plugin never uses it); the async functions the page calls make the temp folder, write skill files, set up
// the case's project and settings thing, and clean up (they run in the test process, with `caseServer()`).

import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { caseServer, owner } from "@earendil-works/pi-roam/v1/testing";
import { SkillSettingsKind } from "../contract.ts";

/** A skill file to write: `folder` below the project (e.g. `.pi/skills/alpha`), and its frontmatter. */
type SkillSpec = {
	readonly folder: string;
	readonly name: string;
	readonly description?: string;
	readonly mentionOnly?: boolean;
	/** The skill file's modification time in milliseconds, when a case tests the time order. */
	readonly modifiedAt?: number;
};

export function server() {
	return {
		// The SSH hosts' `pi.ssh.access` fails to activate without the pi-env daemon (Windows); this plugin never uses it.
		options: { leaveOut: ["ssh"] },
	};
}

/** A temp project folder (a git root) with the skill files given; answers the folder and each skill file's path. */
export async function newProject(
	skills: readonly SkillSpec[],
): Promise<{ readonly dir: string; readonly paths: Readonly<Record<string, string>> }> {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-skill-page-")));
	await mkdir(join(dir, ".git"), { recursive: true });
	const paths: Record<string, string> = {};
	for (const spec of skills) paths[spec.folder] = await writeSkill(dir, spec);
	return { dir, paths };
}

/** Writes skill `spec` into project `dir`; answers its `SKILL.md`'s path. */
export async function addSkill(dir: string, spec: SkillSpec): Promise<string> {
	return writeSkill(dir, spec);
}

/** Removes the temp project folder `dir`. */
export async function removeProject(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true });
}

/** A Project workspace below Team on `dir` (its fixed Session defaults put new sessions there) and its settings thing. */
export async function place(
	team: string,
	person: string,
	dir: string,
): Promise<{ readonly workspace: string; readonly thing: string }> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: person as never } as const;
		const { workspace } = await makeWorkspace(
			things,
			Project,
			{ workspace: team as never, name: "Proj", input: { folder: dir }, by },
			ctx,
		);
		const made = await makeThing(things, SkillSettingsKind, { workspace, name: "Pi Skill", input: {}, by }, ctx);
		return { workspace, thing: made.thing };
	}, context);
}

/** A Pi Skill settings thing in Team (made by the machine's owner); its id. */
export async function settingsInTeam(team: string): Promise<string> {
	const server = caseServer();
	const who = await owner(server, context);
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeThing(
			things,
			SkillSettingsKind,
			{
				workspace: team as never,
				name: "Pi Skill",
				input: {},
				by: { kind: "person", person: who.person },
			},
			ctx,
		);
		return made.thing;
	}, context);
}

/** Writes skill `spec`'s `SKILL.md` in project `dir`; answers its path. */
async function writeSkill(dir: string, spec: SkillSpec): Promise<string> {
	const folder = join(dir, ...spec.folder.split("/"));
	await mkdir(folder, { recursive: true });
	const lines = [
		`name: ${spec.name}`,
		...(spec.description === undefined ? [] : [`description: ${spec.description}`]),
		...(spec.mentionOnly === true ? ["disable-model-invocation: true"] : []),
	];
	const path = join(folder, "SKILL.md");
	await writeFile(path, `---\n${lines.join("\n")}\n---\nbody\n`);
	if (spec.modifiedAt !== undefined) {
		const when = new Date(spec.modifiedAt);
		await utimes(path, when, when);
	}
	return path;
}
