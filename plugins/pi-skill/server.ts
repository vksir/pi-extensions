// The Pi Skill plugin on the server: the settings kind (`vksir.skill.settings`, version 3) over its store
// (`store.ts`: one document per settings thing), the skills list its Settings part shows (`skills-object.ts`), and
// the fields' values from `pi.json`'s `kinds["vksir.skill.settings"].value` (`policy.value`, target §4 "Device
// policy"): an owner's lock withholds Edit (`lock`), and a write that diverges from it is refused in the store's commit
// (`checkLocks`). The plugin makes no thing itself: its seed in Pi is the one created, a nearer one is made by a person
// (Override here) or a setup agent.
//
// Version 3 (`contract.ts`) dropped `enabled` and added `switchSkill`; `accepts` serves holders built against
// versions 1 and 2 (their `enabled` reads as true; their `set` keeps the `hidden` it gives).

import { type Ctx, defineFacet, type PiRoamPrincipal, type Static } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { SKILL_SETTINGS_FIELDS, SkillSettingsKind, type SomeSkillSettings, type SwitchSkillArgs } from "./contract.ts";
import { serveSkillsList } from "./skills-object.ts";
import { FIRST, SettingsStore, serveSettingsStore, WRITTEN } from "./store.ts";

export default defineFacet((host) => {
	serveSettingsStore(host);
	serveSkillsList(host);
	thingServer(host, SkillSettingsKind, {
		implement: ({ thing, self }) => {
			const store = self.get(SettingsStore, {});
			// Pinned for this object: loaded before it goes live, kept while it lives.
			const value = store.settings.at(thing);
			return {
				hidden: () => self.derive([value], ([settings]) => settings.hidden),
				set: (given: Static<typeof SomeSkillSettings>, ctx: Ctx<PiRoamPrincipal>) =>
					store.set({ thing, settings: given }, ctx),
				switchSkill: ({ name, visible }: SwitchSkillArgs, ctx: Ctx<PiRoamPrincipal>) =>
					store.switchSkill({ thing, name, visible }, ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			if (input.hidden === undefined) return;
			await (await ctx.get(SettingsStore, {})).set({ thing, settings: input }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(SettingsStore, {})).clear({ thing }, ctx);
		},
		// Versions 1 and 2's holders: the state members changed since then map back (`hidden` as it is; the removed
		// `enabled` reads as on), and old `set` arguments keep the `hidden` they give (`enabled` has no meaning now).
		accepts: {
			1: {
				state: { hidden: (current) => current, enabled: () => true },
				methods: { set: { args: (old) => ({ hidden: old.hidden }) } },
			},
			2: {
				state: { enabled: () => true },
				methods: { set: { args: (old) => ({ hidden: old.hidden }) } },
			},
		},
		policy: {
			value: {
				fields: SKILL_SETTINGS_FIELDS,
				// The file's form is the stored one (a list of names): nothing is converted.
				read: async (thing, ctx) => (await (await ctx.get(SettingsStore, {})).settings.get(thing, ctx)) ?? FIRST,
				apply: async (thing, given, ctx) => {
					if (given.hidden !== undefined) {
						await (await ctx.get(SettingsStore, {})).set({ thing, settings: { hidden: given.hidden } }, ctx);
					}
					return given.hidden === undefined ? {} : { hidden: WRITTEN };
				},
			},
			lock: { withholds: ["edit"] },
		},
	});
});
