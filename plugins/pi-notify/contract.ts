// The Pi Notify plugin's contract: its settings kind (`vksir.notify.settings`, a configuration) and the schema of its
// fields; data only, every facet imports it.
//
// One settings thing is seeded in Pi (`seed`); a nearer one overrides it for its subtree (`override`), as the other
// configuration kinds do. The fields are the kind's state: `enabled`, whether task notifications (browser
// notifications on the reader's own machine) are on, and `notifyWhenFocused`, whether a notification also shows while
// a Pi page has focus (on by default).

import { admin, bool, editor, type IdOf, method, obj, opt, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { notifyPlugin } from "./plugin.ts";

/** The settings' fields as they are stored (version 2). */
export const NOTIFY_SETTINGS_FIELDS = { enabled: bool(), notifyWhenFocused: bool() };

/** A settings thing's values: whether task notifications are on, and whether they show while Pi has focus. */
export const NotifySettingsValues = obj(NOTIFY_SETTINGS_FIELDS);

/** A settings thing's values (see `NotifySettingsValues`). */
export type NotifySettingsValues = Static<typeof NotifySettingsValues>;

/** Some of a settings thing's fields: a field given replaces it, left out keeps it. */
export const SomeNotifySettings = obj({ enabled: opt(bool()), notifyWhenFocused: opt(bool()) });

/** Some of a settings thing's fields (see `SomeNotifySettings`). */
export type SomeNotifySettings = Static<typeof SomeNotifySettings>;

/** Version 1's fields: `enabled` alone. */
const SomeNotifySettingsV1 = obj({ enabled: opt(bool()) });

/** The Pi Notify settings (`vksir.notify.settings`) as version 1 declared it. */
const NotifySettingsKindV1 = notifyPlugin.thing("settings", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: { enabled: bool() },
	methods: {
		/** Sets the fields given; the others stay. */
		set: method(SomeNotifySettingsV1),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["enabled"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), gives: ["read", "set"], atLeast: { people: editor, agents: admin } },
	},
	input: SomeNotifySettingsV1,
	seed: { name: "VK Notify", input: {} },
});

/**
 * The Pi Notify settings (`vksir.notify.settings`), **version 2**: `enabled` and `notifyWhenFocused` (on by
 * default). One thing seeded in Pi, overridable at a place.
 */
export const NotifySettingsKind = NotifySettingsKindV1.evolve(
	(e) =>
		e
			.addState("notifyWhenFocused", bool())
			.args("set", SomeNotifySettings)
			.changeTick("read", { gives: ["enabled", "notifyWhenFocused"] }),
	{ input: SomeNotifySettings },
);

/** A settings thing's id. */
export type NotifySettingsId = IdOf<typeof NotifySettingsKind>;

/** A settings thing's id as a schema (see `NotifySettingsKind`). */
export const NotifySettingsId = str<NotifySettingsId>();
