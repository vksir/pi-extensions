// The plugin on the page: the settings kind under "VK Notify" (configuration: a place's Settings shows it) with its
// Settings part (the task-notification switch and the browser's permission), the notifier held for a page's life
// (`pageHold`) and the texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold, TaskAltIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { NotifySettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { Notifier } from "./notifier.tsx";
import { NotifySettings, SETTINGS_READ } from "./settings-form.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, NotifySettingsKind, {
		title: messages.message("kindTitle"),
		icon: TaskAltIcon,
		views: [],
		configuration: true,
		settings: { component: NotifySettings, read: SETTINGS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	pageHold(self, Notifier);
	self.contribute(Translations, messages.translations);
});
