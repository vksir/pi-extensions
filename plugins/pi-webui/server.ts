// The VK WebUI plugin on the server: registers the person's preference that lists the recent folders removed from the
// location picker. It keeps no state of its own.
// roam-test: keeps no state

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { HiddenRecentFolders } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [HiddenRecentFolders]);
});
