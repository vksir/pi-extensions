// The maker of the Pi Skill plugin's names (target §2, "Names"): each is `vksir.skill.<short>`; the folder is
// `pi-skill` and `pi.` is Pi Roam's own. A module of its own that imports nothing of the plugin's, so every file
// declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the Pi Skill plugin's names. */
export const skillPlugin = plugin("vksir.skill");
