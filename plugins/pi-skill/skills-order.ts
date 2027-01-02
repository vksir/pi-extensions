// The Settings list's ordering and search: the default order outlines the skills' state (shown to the model, hidden
// by a switch, mention-only by the file), the name order A–Z, and the time order newest modification first; search
// filters by the words of a skill's name, description, source and path. Pure functions over the skills list.

import { foldName, matchesWords } from "@earendil-works/pi-roam/v1";
import type { Skill } from "./skills-list.ts";
import { isHidden } from "./visibility.ts";

/** How the Settings list orders its skills: the state first (default), by name, or by file modification time. */
export type SkillsSort = "default" | "name" | "time";

/** Every `SkillsSort`, in the order the sort control shows them. */
export const SKILLS_SORTS: readonly SkillsSort[] = ["default", "name", "time"];

/** A skill's place in the default order: shown to the model, hidden by a switch, mention-only by its file. */
export type SkillStanding = "enabled" | "hidden" | "mentionOnly";

/** Every `SkillStanding`, in the default order. */
const STANDINGS: readonly SkillStanding[] = ["enabled", "hidden", "mentionOnly"];

/** Where `skill` stands, given the hidden skill names: shown to the model, hidden by a switch, or mention-only. */
export function standingOf(
	skill: Pick<Skill, "name" | "disableModelInvocation">,
	hidden: ReadonlySet<string>,
): SkillStanding {
	if (skill.disableModelInvocation) return "mentionOnly";
	return isHidden(skill.name, hidden) ? "hidden" : "enabled";
}

/** `skills` in `sort`'s order: ties keep the order found (the original order of `skills`). */
export function orderSkills(skills: readonly Skill[], hidden: ReadonlySet<string>, sort: SkillsSort): Skill[] {
	const indexed = skills.map((skill, index) => ({ skill, index }));
	const compare = (a: (typeof indexed)[number], b: (typeof indexed)[number]): number => {
		let order = 0;
		if (sort === "default") {
			order = STANDINGS.indexOf(standingOf(a.skill, hidden)) - STANDINGS.indexOf(standingOf(b.skill, hidden));
		} else if (sort === "name") {
			const x = foldName(a.skill.name);
			const y = foldName(b.skill.name);
			order = x < y ? -1 : x > y ? 1 : 0;
		} else {
			order = b.skill.modified - a.skill.modified;
		}
		return order === 0 ? a.index - b.index : order;
	};
	return indexed.toSorted(compare).map(({ skill }) => skill);
}

/**
 * The skills matching `query`: every folded word of the query starts a word in the skill's name, description, source
 * or path; a blank query keeps every skill.
 */
export function filterSkills(skills: readonly Skill[], query: string): Skill[] {
	if (query.trim() === "") return [...skills];
	return skills.filter((skill) =>
		matchesWords([skill.name, skill.description, skill.source, skill.path].join(" "), query),
	);
}
