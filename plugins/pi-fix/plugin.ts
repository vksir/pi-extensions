// The maker of Pi Fix's names: each is `vksir.fix.<short>`. A module of its own that imports nothing of the plugin's,
// so every file declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of Pi Fix's names. */
export const fixPlugin = plugin("vksir.fix");
