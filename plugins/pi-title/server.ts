// The plugin on the server: the settings kind (`vksir.title.settings`, whose field is a value per thing: `enabled` on
// until switched off). Naming runs on a session's worker (`worker.ts`).

import { bool, type Ctx, defineFacet, type PiRoamPrincipal, type Static } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { type SomeTitleSettings, TitleSettingsKind } from "./contract.ts";
import { titlePlugin } from "./plugin.ts";

/** The settings' `enabled` value per settings thing: on until switched off. */
const Enabled = titlePlugin.thingValue(TitleSettingsKind, "enabled", {
	version: 1,
	schema: bool(),
	empty: true,
});

export default defineFacet((host) => {
	thingServer(host, TitleSettingsKind, {
		values: [Enabled],
		implement: ({ thing, self }) => {
			const enabled = Enabled.at(self, thing);
			return {
				enabled: () => enabled.value,
				set: async (given: Static<typeof SomeTitleSettings>, ctx: Ctx<PiRoamPrincipal>) => {
					if (given.enabled !== undefined) {
						const next = given.enabled;
						await enabled.update(() => next, ctx);
					}
					return null;
				},
			};
		},
	});
});
