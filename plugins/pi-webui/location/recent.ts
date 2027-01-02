// The sessions plugin's recent folders, read through a schema mirror, and the person's own list of removed rows.
// `pi.sessions`'s `RecentFolders` object lives in its private `own.ts` (no public read or remove interface), so this
// plugin mirrors the same schema (same plugin name, short name, version, params, hostAddress, admission and state) to
// hold the same server object: equal schemas share one fingerprint, so `useHeld` reads the sessions plugin's list.
// The removed rows stay in this plugin's own preference (`HiddenRecentFolders`, `contract.ts`), filtered here.

import { FolderPath, listOf, obj, plugin, Server } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { HiddenRecentFolder } from "../contract.ts";

/** The maker of the sessions plugin's names (`pi.sessions`). */
const sessionsMirror = plugin("pi.sessions");

/**
 * `pi.sessions`'s `recent-folders` object, mirrored with the public schema so the page can read the person's recent
 * folders on a machine (newest first, at most five). The server serves the sessions plugin's own object; the identical
 * schema gives the identical fingerprint.
 */
export const RecentFolders = sessionsMirror.remote("recent-folders", {
	version: 1,
	params: { machine: MachineId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { folders: listOf(FolderPath) },
});

/** Whether `hidden` already holds `folder` on `machine`. */
export function isHiddenRecent(hidden: readonly HiddenRecentFolder[], machine: string, folder: string): boolean {
	return hidden.some((entry) => entry.machine === machine && entry.folder === folder);
}

/** `hidden` with `folder` on `machine` added at the end (a new list; already listed: copied as it is). */
export function hideRecent(
	hidden: readonly HiddenRecentFolder[],
	machine: string,
	folder: string,
): HiddenRecentFolder[] {
	return isHiddenRecent(hidden, machine, folder) ? [...hidden] : [...hidden, { machine, folder }];
}
