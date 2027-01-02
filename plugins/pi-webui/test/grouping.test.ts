// Pure tests of the rail's session grouping (`rail/grouping.ts`): a group's title from its folder path (both
// separators, a trailing slash, a root's fallback), grouping rows by machine and folder, groups ordered by path with
// each group's rows in their original order, and rows with no resolved folder left loose and never dropped.

import assert from "node:assert/strict";
import { it } from "node:test";
import { groupSessionsByFolder, type SessionFolder, titleOfFolder } from "../rail/grouping.ts";

/** A test row: only its identity. */
type Row = { readonly id: string };

const row = (id: string): Row => ({ id });
const at = (machine: string, folder: string): SessionFolder => ({ machine, folder });

it("titles a group by its folder's last name, for either separator and a trailing slash", () => {
	assert.equal(titleOfFolder("D:/Code/A/B"), "B");
	assert.equal(titleOfFolder("D:\\Code\\A\\B"), "B");
	assert.equal(titleOfFolder("D:/Code/A/B/"), "B");
	assert.equal(titleOfFolder("D:\\Code\\A\\B\\"), "B");
	assert.equal(titleOfFolder("/home/me/project"), "project");
});

it("falls back to the folder itself for a root path", () => {
	assert.equal(titleOfFolder("/"), "/");
	assert.equal(titleOfFolder("D:/"), "D:/");
	assert.equal(titleOfFolder("C:\\"), "C:\\");
});

it("groups by folder, orders groups by path, and keeps each group's rows in their original order", () => {
	const rows = [row("b1"), row("a1"), row("loose"), row("a2"), row("b2"), row("c1")];
	const folders = new Map<string, SessionFolder | undefined>([
		["b1", at("m1", "D:/Code/B")],
		["a1", at("m1", "D:/Code/A")],
		["a2", at("m1", "D:/Code/A")],
		["b2", at("m1", "D:/Code/B")],
		["c1", at("m1", "D:/Code/C")],
	]);
	const { groups, loose } = groupSessionsByFolder(rows, (r) => folders.get(r.id));
	assert.deepEqual(
		groups.map((g) => [g.title, g.folder, g.machine, g.rows.map((r) => r.id)]),
		[
			["A", "D:/Code/A", "m1", ["a1", "a2"]],
			["B", "D:/Code/B", "m1", ["b1", "b2"]],
			["C", "D:/Code/C", "m1", ["c1"]],
		],
	);
	assert.deepEqual(
		loose.map((r) => r.id),
		["loose"],
	);
});

it("keeps the same folder on two machines in separate groups", () => {
	const rows = [row("x1"), row("y1"), row("x2")];
	const folders = new Map<string, SessionFolder>([
		["x1", at("machine-b", "D:/Code/X")],
		["y1", at("machine-a", "D:/Code/X")],
		["x2", at("machine-b", "D:/Code/X")],
	]);
	const { groups, loose } = groupSessionsByFolder(rows, (r) => folders.get(r.id));
	assert.equal(loose.length, 0);
	assert.deepEqual(
		groups.map((g) => [g.machine, g.folder, g.title, g.rows.map((r) => r.id)]),
		[
			["machine-a", "D:/Code/X", "X", ["y1"]],
			["machine-b", "D:/Code/X", "X", ["x1", "x2"]],
		],
	);
});

it("keeps rows with no resolved folder loose in their original order", () => {
	const rows = [row("n1"), row("n2"), row("a"), row("n3")];
	const folders = new Map<string, SessionFolder | null | undefined>([
		["n1", undefined],
		["n2", null],
		["a", at("m1", "D:/Code/A")],
		["n3", null],
	]);
	const { groups, loose } = groupSessionsByFolder(rows, (r) => folders.get(r.id));
	assert.deepEqual(
		groups.map((g) => g.rows.map((r) => r.id)),
		[["a"]],
	);
	assert.deepEqual(
		loose.map((r) => r.id),
		["n1", "n2", "n3"],
	);
	assert.deepEqual(
		groupSessionsByFolder([], () => undefined),
		{ groups: [], loose: [] },
	);
});
