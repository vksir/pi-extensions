// The plugin on the server: the sessions Selection the page notifier reads, the settings kind
// (`vksir.notify.settings`, whose fields are values per thing: `enabled` and `notifyWhenFocused`, both on until
// switched off). Notifications are sent by the page (`notifier.tsx`) on the reader's own machine; the server sends
// none.

import { bool, type Ctx, defineFacet, type PiRoamPrincipal, type Static } from "@earendil-works/pi-roam/v1";
import { serveSelections, thingServer } from "@earendil-works/pi-roam/v1/server";
import { NotifySettingsKind, type SomeNotifySettings } from "./contract.ts";
import { notifyPlugin } from "./plugin.ts";
import { Sessions } from "./selection.ts";

/** The settings' `enabled` value per settings thing: on until switched off. */
const Enabled = notifyPlugin.thingValue(NotifySettingsKind, "enabled", {
	version: 1,
	schema: bool(),
	empty: true,
});

/** The settings' `notifyWhenFocused` value per settings thing: on until switched off. */
const NotifyWhenFocused = notifyPlugin.thingValue(NotifySettingsKind, "notify-when-focused", {
	version: 1,
	schema: bool(),
	empty: true,
});

export default defineFacet((host) => {
	serveSelections(host, [Sessions]);
	thingServer(host, NotifySettingsKind, {
		values: [Enabled, NotifyWhenFocused],
		implement: ({ thing, self }) => {
			const enabled = Enabled.at(self, thing);
			const notifyWhenFocused = NotifyWhenFocused.at(self, thing);
			return {
				enabled: () => enabled.value,
				notifyWhenFocused: () => notifyWhenFocused.value,
				set: async (given: Static<typeof SomeNotifySettings>, ctx: Ctx<PiRoamPrincipal>) => {
					if (given.enabled !== undefined) {
						const next = given.enabled;
						await enabled.update(() => next, ctx);
					}
					if (given.notifyWhenFocused !== undefined) {
						const next = given.notifyWhenFocused;
						await notifyWhenFocused.update(() => next, ctx);
					}
					return null;
				},
			};
		},
	});
});
