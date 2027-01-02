// Pure helpers grouping a level's rail sessions by the folder their main conversation works in (Feature 2). No React
// or DOM here: node tests import this module directly.

import { lastName } from "@earendil-works/pi-roam/v1";

/** Where a session works: its machine and its folder path (as the server placed it). */
export type SessionFolder = { readonly machine: string; readonly folder: string };

/** One folder's sessions in a level, in the level's original order (the newest activity first). */
export type SessionFolderGroup<Row> = {
	/** The group's identity: its machine and folder (see `folderGroupKey`). */
	readonly key: string;
	readonly machine: string;
	readonly folder: string;
	/** The heading shown for the group: the folder's last name, or the folder itself for a root path. */
	readonly title: string;
	readonly rows: readonly Row[];
};

/** A level's sessions split into folder groups and loose rows (rows whose folder is not resolved or is nowhere). */
export type GroupedSessionRows<Row> = {
	/** Groups sorted by their folder path (`localeCompare`), then by machine. */
	readonly groups: readonly SessionFolderGroup<Row>[];
	/** Rows without a resolved folder, in their original order; never dropped. */
	readonly loose: readonly Row[];
};

/**
 * The title of a folder group: the folder's last name (`D:/Code/A/B` and `D:\Code\A\B` are both `B`, a trailing slash
 * is ignored), or the folder itself for a root path whose last name is empty.
 */
export function titleOfFolder(folder: string): string {
	return lastName(folder) || folder;
}

/** The identity of a folder group: the same folder on two machines is two groups. */
export function folderGroupKey(folder: SessionFolder): string {
	return `${folder.machine}\n${folder.folder}`;
}

/**
 * Splits `rows` into groups by the folder `folderOf` gives each row: rows answering `null` or `undefined` (loading,
 * chosen nowhere, unavailable, failed) are loose and stay in their original order. Groups are keyed by machine and
 * folder, sorted by folder path (`localeCompare`) then machine, and keep their rows in the original order.
 */
export function groupSessionsByFolder<Row>(
	rows: readonly Row[],
	folderOf: (row: Row) => SessionFolder | null | undefined,
): GroupedSessionRows<Row> {
	const loose: Row[] = [];
	const found = new Map<string, { machine: string; folder: string; rows: Row[] }>();
	for (const row of rows) {
		const where = folderOf(row);
		if (where === null || where === undefined) {
			loose.push(row);
			continue;
		}
		const key = folderGroupKey(where);
		const group = found.get(key);
		if (group === undefined) found.set(key, { machine: where.machine, folder: where.folder, rows: [row] });
		else group.rows.push(row);
	}
	const groups = [...found.entries()]
		.map(([key, group]) => ({
			key,
			machine: group.machine,
			folder: group.folder,
			title: titleOfFolder(group.folder),
			rows: group.rows,
		}))
		.sort((a, b) => a.folder.localeCompare(b.folder) || a.machine.localeCompare(b.machine));
	return { groups, loose };
}
