// The Pi Skill settings store on the server: one document per settings thing (keyed by the thing's id), version 3 of
// the shape: `hidden`, the names of skills left out of the agents' prompt list.
//
// Versions 1 and 2 stored `{ enabled, hidden }` (`hidden` could hold glob patterns; version 1 bounded each entry to 500
// characters). `migrate` brings them to version 3: `enabled: false` (hiding off) leaves nothing hidden, and of
// `hidden` only plain names stay (an entry with a glob character `* ? [ {` was a pattern, meaningless without glob
// matching, and is dropped).
//
// The local store `vksir.skill.settings-store` is version 3 as well (its `settings` member, `set`'s arguments and the
// new `switchSkill` method). `set` and `switchSkill` write in one transaction, after the lock check (`checkLocks`).

import {
	type FacetHost,
	invalid,
	type JsonObject,
	keyed,
	method,
	obj,
	type PiRoamPrincipal,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { type Applied, checkLocks, policySnapshot } from "@earendil-works/pi-roam/v1/server";
import {
	HIDDEN_MAX,
	SkillSettingsId,
	SkillSettingsKind,
	SkillSettingsValues,
	SomeSkillSettings,
	SWITCH_SKILL_FIELDS,
} from "./contract.ts";
import { skillPlugin } from "./plugin.ts";
import { withVisibility } from "./visibility.ts";

/** The settings of a thing never written: no skill hidden. */
export const FIRST: SkillSettingsValues = { hidden: [] };

/** A settings thing's fields: one document keyed by the thing's id, version 3 of the shape (see the file's head). */
export const SettingsDoc = skillPlugin.document("settings", {
	schema: SkillSettingsValues,
	version: 3,
	keyed: true,
	persist: true,
	initial: () => ({ hidden: [] }),
	// One field written whole each time: only the latest is kept and a load replays nothing.
	checkpointWhen: () => true,
	/** Versions 1 and 2's `{ enabled, hidden }` to version 3's `{ hidden }` (see the file's head). */
	migrate: (old) => ({ hidden: old.enabled === false ? [] : plainNames(old.hidden) }),
});

/** The settings' store: each thing's fields, written a field at a time (`set`, `switchSkill`), cleared with the thing. */
export const SettingsStore = skillPlugin.local("settings-store", {
	version: 3,
	params: {},
	members: {
		settings: keyed(SkillSettingsValues),
		/** Sets the fields given of thing `thing`; the others stay. */
		set: method(obj({ thing: SkillSettingsId, settings: SomeSkillSettings })),
		/** Shows skill `name` to the model (`visible`) or hides it, in the thing's own transaction. */
		switchSkill: method(obj({ thing: SkillSettingsId, ...SWITCH_SKILL_FIELDS })),
		/** Removes thing `thing`'s fields. Safe to repeat. */
		clear: method(obj({ thing: SkillSettingsId })),
	},
});

/** That a policy `apply` wrote a field. */
export const WRITTEN: Applied = { kind: "written" };

/** Serves the settings store on `host`: `set` and `switchSkill` write in one transaction, after the lock check. */
export function serveSettingsStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SettingsStore, (_params, self) => {
		const settings = self.document(SettingsDoc);
		const policy = policySnapshot(self);
		return {
			settings,
			set: ({ thing, settings: given }, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(settings, thing);
					const changes = setValues(draft, given);
					tx.check(() => checkLocks(policy, SkillSettingsKind.name, thing, changes, ctx));
					return null;
				}, ctx),
			switchSkill: ({ thing, name, visible }, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(settings, thing);
					const before = [...draft.hidden];
					const after = withVisibility(before, name, visible);
					// The list's bound, as `set`'s schema holds it: a name more is refused before it is written.
					if (after.length > HIDDEN_MAX) {
						throw invalid("args", `vksir.skill.settings: at most ${HIDDEN_MAX} hidden skill names`);
					}
					const changes = sameStrings(before, after) ? [] : [{ field: "hidden", from: before, to: after }];
					if (changes.length > 0) draft.hidden = after;
					tx.check(() => checkLocks(policy, SkillSettingsKind.name, thing, changes, ctx));
					return null;
				}, ctx),
			clear: async ({ thing }, ctx) => {
				await settings.retire(thing, ctx);
				return null;
			},
		};
	});
}

/** One field a write changes: what it held and what it is set to (`checkLocks`' change). */
type FieldChange = { readonly field: string; readonly from: string[]; readonly to: string[] };

/**
 * Sets on `draft` (a store write's draft of a settings thing) the field `given` sets; answers the field when it
 * changes. A field given its current value is no change and no write.
 */
export function setValues(draft: { hidden: string[] }, given: Static<typeof SomeSkillSettings>): FieldChange[] {
	const changes: FieldChange[] = [];
	if (given.hidden !== undefined && !sameStrings(given.hidden, draft.hidden)) {
		changes.push({ field: "hidden", from: [...draft.hidden], to: [...given.hidden] });
		draft.hidden = [...given.hidden];
	}
	return changes;
}

/** Whether two lists hold the same strings, in the same order, each once. */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** The plain skill names among a version 1 or 2 `hidden` value: strings with no glob character (`* ? [ {`). */
function plainNames(value: JsonObject["hidden"]): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(entry): entry is string => typeof entry === "string" && entry.trim() !== "" && !/[*?[{]/.test(entry),
	);
}
