// The Pi Skill plugin's contract: its settings kind (`vksir.skill.settings`, a configuration) and the schemas of its
// fields; data only, every facet imports it.
//
// The field is the kind's state: `hidden`, the names of the skills left out of the agents' prompt list (exact names,
// matched case-insensitively; `visibility.ts`). One settings thing is seeded in Pi; a nearer one overrides it for its
// subtree (`override`), as `pi.prompt.skills` does for its switches, and hiding it at a place switches the plugin off
// there and below. A field a later version adds grows the state (a higher `version` with `migrate`, `pi:data`).

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	method,
	nul,
	obj,
	opt,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { skillPlugin } from "./plugin.ts";

/** A skill's name as the settings store it (version 2 and 3): no length bound, as long as a name needs. */
export const SkillName = str();

/** The most names one settings thing holds: a storage bound, far above any list a person writes. */
export const HIDDEN_MAX = 1000;

/** The settings' fields as they are stored (version 3). */
export const SKILL_SETTINGS_FIELDS = { hidden: arr(SkillName, { max: HIDDEN_MAX }) };

/** A settings thing's values: the skill names hidden from the agents' prompt list. */
export const SkillSettingsValues = obj(SKILL_SETTINGS_FIELDS);

/** A settings thing's values (see `SkillSettingsValues`). */
export type SkillSettingsValues = Static<typeof SkillSettingsValues>;

/** Some of a settings thing's fields: `hidden` given replaces the list, left out keeps it. */
export const SomeSkillSettings = obj({ hidden: opt(arr(SkillName, { max: HIDDEN_MAX })) });

/** Some of a settings thing's fields (see `SomeSkillSettings`). */
export type SomeSkillSettings = Static<typeof SomeSkillSettings>;

/** The fields `switchSkill` takes: a skill's name, and whether the model's list shows it (`visible`) or hides it. */
export const SWITCH_SKILL_FIELDS = { name: SkillName, visible: bool() };

/** What `switchSkill` takes (see `SWITCH_SKILL_FIELDS`). */
export const SwitchSkillArgs = obj(SWITCH_SKILL_FIELDS);

/** What `switchSkill` takes (see `SwitchSkillArgs`). */
export type SwitchSkillArgs = Static<typeof SwitchSkillArgs>;

// Version 1 (the first release): `enabled` (the plugin's switch) and `hidden` (names or glob patterns, each entry at
// most 500 characters, no bound on the list). Version 2 lifted the entry's bound and bounded the list. Kept for the
// kind's history (`evolve` serves them to their holders, `server.ts`'s `accepts`) and for the migration test.
const HiddenEntryV1 = str({ max: 500 });
const SomeSkillSettingsV1 = obj({ enabled: opt(bool()), hidden: opt(arr(HiddenEntryV1)) });

/** Version 1's settings kind. */
const SkillSettingsKindV1 = skillPlugin.thing("settings", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: { enabled: bool(), hidden: arr(HiddenEntryV1) },
	methods: {
		/** Sets the fields given; the others stay. */
		set: method(SomeSkillSettingsV1),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["enabled", "hidden"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), gives: ["read", "set"], atLeast: { people: editor, agents: admin } },
	},
	input: SomeSkillSettingsV1,
	seed: { name: "VK Skill", input: {} },
});

/** Version 2: `hidden`'s entries have no length bound and the list holds at most `HIDDEN_MAX` entries. */
const SomeSkillSettingsV2 = obj({ enabled: opt(bool()), hidden: opt(arr(SkillName, { max: HIDDEN_MAX })) });
const SkillSettingsKindV2 = SkillSettingsKindV1.evolve(
	(e) => e.state("hidden", arr(SkillName, { max: HIDDEN_MAX })).args("set", SomeSkillSettingsV2),
	{ input: SomeSkillSettingsV2 },
);

/**
 * Version 3: the switch is per skill (`switchSkill`) and `enabled` is gone: `hidden` alone says which skills the
 * model's list leaves out. `set` takes `hidden` alone. Version 1's and 2's holders bind through `accepts`
 * (`server.ts`); their data migrates with the settings document (`store.ts`).
 */
export const SkillSettingsKind = SkillSettingsKindV2.evolve(
	(e) =>
		e
			.removeState("enabled")
			.args("set", SomeSkillSettings)
			.addMethod("switchSkill", SwitchSkillArgs, nul())
			.changeTick("edit", { gives: ["read", "set", "switchSkill"] }),
	{ input: SomeSkillSettings },
);

/** A settings thing's id. */
export type SkillSettingsId = IdOf<typeof SkillSettingsKind>;

/** A settings thing's id as a schema (see `SkillSettingsKind`). */
export const SkillSettingsId = str<SkillSettingsId>();
