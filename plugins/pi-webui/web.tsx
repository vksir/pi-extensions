// The VK WebUI plugin on the page: the coding app's rail with its sessions grouped by folder (`RailView` replaced,
// `vksir.webui.places` section), the location picker and location page (recent folders with a remove button and the
// full path on hover), and the plugin's own texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections, RailView } from "@earendil-works/pi-roam/v1/web/coding";
import { LocationPage, LocationPicker } from "@earendil-works/pi-roam/v1/web/sessions";
import { LocationPageView } from "./location/location-page.tsx";
import { LocationPickerView } from "./location/location-picker.tsx";
import { messages } from "./messages.ts";
import { GroupedPlacesSection } from "./rail/places-section.tsx";
import { WebuiRailView } from "./rail/rail-view.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Components, [
		componentOf(LocationPage, LocationPageView, { replaces: true }),
		componentOf(LocationPicker, LocationPickerView, { replaces: true }),
		componentOf(RailView, WebuiRailView, { replaces: true }),
	]);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: "vksir.webui.places", order: 50, component: GroupedPlacesSection },
	]);
	self.contribute(Translations, messages.translations);
});
