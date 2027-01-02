// The plugin on the page: the token stats app, its Home tile, the composer footer rate, the coding rail
// shortcut and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, MonitoringIcon } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { TokenStatsApp } from "./contract.ts";
import { TokenStatsTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { tokenStatsPlugin } from "./plugin.ts";
import { TokenStatsRailButton } from "./rail-button.tsx";
import { TokenRateFooter } from "./rate-footer.tsx";
import { TokenStatsAppView } from "./stats-view.tsx";

export default defineFacet((_host, self) => {
	appView(self, {
		id: TokenStatsApp,
		title: messages.message("appTitle"),
		icon: MonitoringIcon,
		component: TokenStatsAppView,
	});
	homePart(self, { slot: "tile", part: tokenStatsPlugin.id("tile"), component: TokenStatsTile });
	composerPart(self, { slot: "footer", part: tokenStatsPlugin.id("rate"), component: TokenRateFooter });
	self.contribute(CodingRailSections, [
		{ slot: "header", part: tokenStatsPlugin.id("rail"), order: 3, component: TokenStatsRailButton },
	]);
	self.contribute(Translations, messages.translations);
});
