// The maker of the VK Windows Fix plugin's names: each is `vksir.windows-fix.<short>`; the folder is
// `pi-windows-fix` and `pi.` is Pi Roam's own. A module of its own that imports nothing of the plugin's, so every file
// declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the VK Windows Fix plugin's names. */
export const windowsFixPlugin = plugin("vksir.windows-fix");
