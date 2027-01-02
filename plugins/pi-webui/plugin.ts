// The maker of the VK WebUI plugin's names: each is `vksir.webui.<short>`; the folder is `pi-webui` and
// `pi.` is Pi Roam's own. A module of its own that imports nothing of the plugin's, so every file declaring a name
// imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the VK WebUI plugin's names. */
export const webuiPlugin = plugin("vksir.webui");
