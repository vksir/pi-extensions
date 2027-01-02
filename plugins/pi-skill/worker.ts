// The Pi Skill plugin on a session's worker: the settings kind's part (empty: the kind is registered on the worker so
// the agents hold its things, as pi.prompt registers its own kinds) and the always-installed extension that wraps
// pi.prompt's `skills` section.
//
// Where the skills come from: Pi Roam's prompt plugin (`pi.prompt`) renders the prompt's untagged `skills` section
// (`plugins/prompt/skills-section.ts`) from the skills found on the machine where the conversation works, less those
// whose file says `disable-model-invocation: true`. Durable lets an extension wrap a prompt section by its key
// (`wrapSection`, `Extension.wraps`), and the harness installs an always-installed extension in every conversation from
// `HarnessPlugins`. So this plugin wraps the `skills` section: its text is read (`skills-section.ts`) and the skills
// whose name the settings in effect hide (`visibility.ts`) come out of the list. Nothing else changes: an `@` mention
// of a hidden skill and reading its file still work, as pi's `disable-model-invocation` leaves them.
//
// The settings in effect are the nearest settings thing the agents hold (`HeldThings`: nearest last), read live through
// its `read` tick at each render, so a change reaches the next request. None held, or no name hidden: the section is
// left exactly as the prompt plugin rendered it.

import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { defineExtension, type PromptSection, wrapSection } from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type HeldThing,
	HeldThings,
	type Holding,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SkillSettingsKind } from "./contract.ts";
import { skillPlugin } from "./plugin.ts";
import { hideSkillsInText } from "./skills-section.ts";
import { hiddenNames, isHidden } from "./visibility.ts";

/** The key of pi.prompt's prompt section listing the skills (`plugins/prompt/skills-section.ts`). */
const SKILLS_SECTION = "skills";

export default defineFacet((host, self) => {
	// The agents hold settings things: an empty part registers the kind on this worker (the holding gives a kind's
	// things to its own part).
	thingHarness(self, SkillSettingsKind, () => ({}));
	// The always-installed extension: in every conversation, pi.prompt's `skills` section with the hidden skills out.
	contribute(host, skillPlugin.id("skills-visibility"), (part) => {
		const held = part.registry(HeldThings);
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: skillPlugin.id("agent"),
				wraps: [wrapSection(SKILLS_SECTION, (section) => hiddenSkillsSection(section, held))],
			}),
		]);
	});
});

/** What a section reads of the holding: the live `HeldThings` registry's value (`part.registry(HeldThings)`). */
type HeldSettings = { readonly value: Holding | undefined | null };

/**
 * `section` (the prompt's `skills` list) with the skills hidden by the settings in effect left out of its text
 * (`skills-section.ts`). A render that throws drops the whole section (Durable's rule for a wrapper), so a text it
 * cannot read, and any error in hiding, leaves the list as the prompt plugin rendered it.
 */
export function hiddenSkillsSection(section: PromptSection, held: HeldSettings): PromptSection {
	return {
		...section,
		render: async (input, context) => {
			const text = await section.render(input, context);
			if (text === undefined) return undefined;
			const hidden = hiddenInEffect(held.value);
			if (hidden === undefined) return text;
			try {
				return hideSkillsInText(text, (name) => isHidden(name, hidden));
			} catch {
				return text;
			}
		},
	};
}

/**
 * The hidden skill names of the settings in effect: the nearest settings thing `holding` lists, read through its
 * `read` tick. `undefined` when no settings thing is held, its `read` tick is not granted, or no name is hidden.
 */
export function hiddenInEffect(holding: Holding | undefined | null): ReadonlySet<string> | undefined {
	const nearest = holding?.things.get(SkillSettingsKind.name)?.at(-1) as
		| HeldThing<typeof SkillSettingsKind>
		| undefined;
	if (nearest === undefined) return undefined;
	const read = withTicks(nearest.ref, "read");
	if (read === undefined) return undefined;
	const hidden = hiddenNames(read.hidden.value);
	return hidden.size === 0 ? undefined : hidden;
}
