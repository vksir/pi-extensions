// The plugin on the server: the settings kind (`vksir.title.settings`, whose fields are values per thing: `enabled`
// on until switched off, `model` null — the session's own model — until chosen). Naming runs on a session's worker
// (`worker.ts`).

import { bool, type Ctx, defineFacet, nul, type PiRoamPrincipal, type Static, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { type SomeTitleSettings, TitleSettingsKind } from "./contract.ts";
import { titlePlugin } from "./plugin.ts";

/** The settings' `enabled` value per settings thing: on until switched off. */
const Enabled = titlePlugin.thingValue(TitleSettingsKind, "enabled", {
	version: 1,
	schema: bool(),
	empty: true,
});

/** The settings' `model` value per settings thing: none (the session's model) until chosen. */
const Model = titlePlugin.thingValue(TitleSettingsKind, "model", {
	version: 1,
	schema: union([ModelChoice, nul()]),
	empty: null,
});

export default defineFacet((host) => {
	thingServer(host, TitleSettingsKind, {
		values: [Enabled, Model],
		implement: ({ thing, self }) => {
			const enabled = Enabled.at(self, thing);
			const model = Model.at(self, thing);
			return {
				enabled: () => enabled.value,
				model: () => model.value,
				set: async (given: Static<typeof SomeTitleSettings>, ctx: Ctx<PiRoamPrincipal>) => {
					if (given.enabled !== undefined) {
						const next = given.enabled;
						await enabled.update(() => next, ctx);
					}
					if (given.model !== undefined) {
						const next = given.model;
						await model.update(() => next, ctx);
					}
					return null;
				},
			};
		},
	});
});
