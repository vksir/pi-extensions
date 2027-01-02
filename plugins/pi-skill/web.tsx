// The Pi Skill plugin on the page: the settings kind under "Pi Skill" (configuration: a place's Settings shows it),
// its Settings part (the skills where the session works, each a switch) and its make step (Override here, or a setup
// agent's make).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AutoAwesomeIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { SkillSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { SETTINGS_READ, SkillSettings, SkillSettingsMake } from "./settings-form.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, SkillSettingsKind, {
		title: messages.message("kindTitle"),
		icon: AutoAwesomeIcon,
		views: [],
		configuration: true,
		make: { component: SkillSettingsMake },
		settings: { component: SkillSettings, read: SETTINGS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	self.contribute(Translations, messages.translations);
});
