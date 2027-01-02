// The skills found on a machine at a location: the same discovery as pi.prompt's (`plugins/prompt/skills-found.ts`),
// kept here so this plugin is self-contained. Project skills first (the working folder's `.pi/skills`, and
// `.agents/skills` in it and each folder above it up to the git root), then the user's (`~/.config/pi/skills`,
// `~/.agents/skills`). In each folder, as pi discovers: a folder holding a `SKILL.md` is a skill (nothing below it
// looked at); others are looked into, entries starting with `.` and `node_modules` skipped, links followed; a loose
// `.md` file counts right in a `.pi` skills folder and below the top of a `.agents` one. A `SKILL.md` without a
// description is left out and listed among the skipped files. Each skill also carries its file's modification time
// (`modified`), so the Settings list can sort by time.

import type { Context } from "@earendil-works/pi-roam/v1";
import { appendedPath, lastName, parentPath, pathBelow } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { answered, entriesOf, fromRoot, present, type Where } from "./machine-paths.ts";
import { skillFile } from "./skill-file.ts";
import type { FoundSkills, Skill, SkillSource, Skipped } from "./skills-list.ts";

/** The skills at `at`, in pi's order, and the skill files without a description. */
export async function foundSkills(at: Where, context: Context): Promise<FoundSkills> {
	const roots = await rootsOf(at, context);
	const walked = await Promise.all(
		roots.map(async (root) => {
			const real = present(await at.env.canonicalPath(root.path, context));
			return real === undefined ? [] : filesIn(at.env, root.path, real, root, true, context);
		}),
	);
	const files = walked.flatMap((paths, i) => paths.map((path) => ({ path, source: roots[i]!.source })));
	const texts = await Promise.all(files.map(({ path }) => at.env.readTextFile(path, context)));
	const modified = await Promise.all(files.map(({ path }) => modifiedOf(at.env, path, context)));
	const skills: Skill[] = [];
	const skipped: Skipped[] = [];
	for (const [i, { path, source }] of files.entries()) {
		const text = present(texts[i]!);
		const mtime = await modified[i]!;
		// Gone since the folder was listed: the next look sees it gone.
		if (text === undefined || mtime === undefined) continue;
		const { name, description, disableModelInvocation } = skillFile(text);
		if (description === undefined) {
			if (isSkillFile(path)) skipped.push({ path, source });
			continue;
		}
		skills.push({
			name: name ?? folderName(path),
			description,
			path,
			source,
			disableModelInvocation,
			modified: Math.max(0, Math.floor(mtime)),
		});
	}
	return { kind: "found", skills, skipped };
}

/** The skills with one per name: the first found (project ones come before user ones). */
export function uniqueByName(skills: readonly Skill[]): Skill[] {
	const seen = new Set<string>();
	return skills.filter((skill) => {
		if (seen.has(skill.name)) return false;
		seen.add(skill.name);
		return true;
	});
}

/** A skills folder: its full path, its switch, and which loose `.md` files count in it: pi's own folders count those
 * right in it (`top`), the `.agents` convention's those below its top (`below`). */
type Root = { readonly path: string; readonly source: SkillSource; readonly loose: "top" | "below" };

/** The skills folders at `at`, in pi's order (project ones first). */
async function rootsOf({ env, home, folder }: Where, context: Context): Promise<readonly Root[]> {
	const join = async (parts: string[]) => answered(await env.joinPath(parts, context));
	const userAgents = await join([home, ".agents", "skills"]);
	const walked = await Promise.all(
		(await upToGitRoot(env, folder, context)).map((above) => join([above, ".agents", "skills"])),
	);
	return [
		{ path: await join([folder, ".pi", "skills"]), source: "project", loose: "top" },
		...walked
			.filter((path) => path !== userAgents)
			.map((path) => ({ path, source: "project", loose: "below" }) as const),
		{ path: await join([home, ".config", "pi", "skills"]), source: "user", loose: "top" },
		{ path: userAgents, source: "user", loose: "below" },
	];
}

/** `folder` and the folders above it, nearest first, up to the first holding a `.git` (else up to `/`). */
async function upToGitRoot(env: ExecutionEnv, folder: string, context: Context): Promise<readonly string[]> {
	const folders = (await fromRoot(env, folder, context)).toReversed();
	const git = await Promise.all(
		folders.map(async (above) => {
			const path = answered(await env.joinPath([above, ".git"], context));
			return present(await env.fileInfo(path, context)) !== undefined;
		}),
	);
	const root = git.indexOf(true);
	return root === -1 ? folders : folders.slice(0, root + 1);
}

/**
 * The skill files in `dir` of skills folder `root` (`top`: `dir` is its top; `real`: `dir`'s real path): its
 * `SKILL.md` when it has one, else those of each folder in it and its loose `.md` files that count (see the file's
 * head), in name order. A link to the folder or one above it is not followed (it would list itself without end), one
 * to anywhere else is.
 */
async function filesIn(
	env: ExecutionEnv,
	dir: string,
	real: string,
	root: Root,
	top: boolean,
	context: Context,
): Promise<readonly string[]> {
	const entries = await entriesOf(env, dir, context);
	if (entries === undefined) return [];
	const skill = entries.findIndex((entry) => entry.name === SKILL_FILE && entry.kind === "file");
	if (skill !== -1) return [entries[skill]!.path];
	const loose = root.loose === (top ? "top" : "below");
	const found = await Promise.all(
		entries.map(async (entry) => {
			if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
			if (entry.kind === "directory") {
				// A name appended to a real path by its machine's rules: a path again.
				const into = entry.real ?? appendedPath(real, entry.name)!;
				if (entry.real !== undefined && pathBelow(entry.real, real) !== undefined) return [];
				return filesIn(env, entry.path, into, root, false, context);
			}
			if (!(loose && entry.kind === "file" && entry.name.endsWith(".md"))) return [];
			return [entry.path];
		}),
	);
	return found.flat();
}

/** A skill file's modification time in milliseconds: through a link when the file itself is one; absent when gone. */
async function modifiedOf(env: ExecutionEnv, path: string, context: Context): Promise<number | undefined> {
	const info = present(await env.fileInfo(path, context));
	if (info === undefined) return undefined;
	if (info.kind !== "symlink") return info.mtimeMs;
	const real = present(await env.canonicalPath(path, context));
	if (real === undefined) return undefined;
	return present(await env.fileInfo(real, context))?.mtimeMs;
}

/** A folder's skill file. */
const SKILL_FILE = "SKILL.md";

/** Whether `path` is a `SKILL.md` (not a loose `.md` file). */
function isSkillFile(path: string): boolean {
	return lastName(path) === SKILL_FILE;
}

/** The name of the folder holding the file at `path`: a skill's name when its frontmatter gives none. */
function folderName(path: string): string {
	// An entry's path is full on its machine: it has a folder.
	return lastName(parentPath(path)!)!;
}
