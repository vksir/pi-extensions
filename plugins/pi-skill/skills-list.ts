// The skills list a Settings part shows: one remote object per location (`SkillsList`), found on the machine the
// session works on (or where new sessions here start). Plugin-internal, data only: the server object, the web facet
// and the tests import it.

import {
	arr,
	bool,
	int,
	KindName,
	lit,
	method,
	obj,
	oneOf,
	PLACED_PATH_PATTERN,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { skillPlugin } from "./plugin.ts";

/** The switch a skill comes by: the user's folders or the project's. */
export const SkillSource = oneOf("user", "project");

/** The switch a skill comes by (see `SkillSource`). */
export type SkillSource = Static<typeof SkillSource>;

/** A skill: its name and description (its file's frontmatter), its file's full path, its source, whether its file
 * says `disable-model-invocation: true` (offered only when mentioned), and its file's modification time in whole
 * milliseconds. */
export const Skill = obj({
	name: str(),
	description: str(),
	path: str(),
	source: SkillSource,
	disableModelInvocation: bool(),
	modified: int({ min: 0 }),
});

/** A skill (see `Skill`). */
export type Skill = Static<typeof Skill>;

/** A `SKILL.md` left out for having no description: its full path and its source. */
export const Skipped = obj({ path: str(), source: SkillSource });

/** A `SKILL.md` left out (see `Skipped`). */
export type Skipped = Static<typeof Skipped>;

/** The skills found at a location, in the order found (project ones first), and the files skipped, in theirs. */
export const FoundSkills = obj({ kind: lit("found"), skills: arr(Skill), skipped: arr(Skipped) });

/** The skills found at a location (see `FoundSkills`). */
export type FoundSkills = Static<typeof FoundSkills>;

/** How a location's look stands: before the first look, the machine can't be reached, or what it found. */
export type Looked = { readonly kind: "reading" } | { readonly kind: "failed" } | FoundSkills;

/** The schema of `Looked`. */
export function lookedOf() {
	return union([obj({ kind: lit("reading") }), obj({ kind: lit("failed") }), FoundSkills]);
}

/** A location's machine in params: its thing's id (the machine's own id schema). */
export const ListedMachine = MachineId;

/**
 * A location's folder in params: a stored location's, so placed (`PLACED_PATH_PATTERN`), or `""` for the machine's
 * home (where a new session starts there).
 */
export const ListedFolder = str({ max: 4096, pattern: `^$|${PLACED_PATH_PATTERN}` });

/** The machine's home as a `ListedFolder`. */
export const HOME_FOLDER = "";

/**
 * Where a location's list may look, by who holds it: anywhere its folder leads (Use, Work), or only at a placed folder
 * (`place`: a person with Read alone, its path its own, no link on the way).
 */
export const LookWithin = oneOf("machine", "place");

/** Where a location's list may look (see `LookWithin`). */
export type LookWithin = Static<typeof LookWithin>;

/**
 * The skills at `machine`'s `folder` (`""`: the machine's home) at `workspace`, for a person or a session's agents
 * the machine rule lets in (`placeAccess`: Use, Work, or Read). `refresh` looks again (the Refresh button).
 */
export const SkillsList = skillPlugin.remote("skills-list", {
	// 2: each skill carries its file's modification time (`modified`), for sorting the list by time.
	version: 2,
	params: { workspace: WorkspaceId, machine: ListedMachine, folder: ListedFolder },
	hostAddress: () => Server(),
	admission: obj({ kind: KindName, within: LookWithin }),
	state: { looked: lookedOf() },
	methods: {
		/** Looks at the location again, as the holder may look (a person with Read alone: the place's folders only). */
		refresh: method(),
	},
});
