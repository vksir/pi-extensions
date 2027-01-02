// The plugin on the page: the settings kind under "VK Title" (configuration: a place's Settings shows it) with its
// Settings part (the automatic-titles switch and the title model) and the texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { TitleIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { TitleSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { SETTINGS_READ, TitleSettings } from "./settings-form.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, TitleSettingsKind, {
		title: messages.message("kindTitle"),
		icon: TitleIcon,
		views: [],
		configuration: true,
		settings: { component: TitleSettings, read: SETTINGS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	self.contribute(Translations, messages.translations);
});
