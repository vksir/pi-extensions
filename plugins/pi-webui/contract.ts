// The VK WebUI plugin's shared names: the person's own list of recent folders removed from the location picker
// (`vksir.webui.hidden-recent-folders`), declared here and registered on the server (`server.ts`).

import { arr, obj, str } from "@earendil-works/pi-roam/v1";
import { webuiPlugin } from "./plugin.ts";

/** One recent folder the person removed from the location picker: its machine and its path. */
export type HiddenRecentFolder = { readonly machine: string; readonly folder: string };

/**
 * The recent folders the person removed from the location picker, by machine and path. The sessions plugin still keeps
 * its own recent list (it has no public way to remove a row); the location page hides the entries listed here.
 */
export const HiddenRecentFolders = webuiPlugin.preference<HiddenRecentFolder[]>("hidden-recent-folders", {
	version: 1,
	schema: arr(obj({ machine: str(), folder: str() }), { max: 500 }),
	default: [],
});
