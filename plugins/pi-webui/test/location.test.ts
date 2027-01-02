// Pure tests for the location tweaks' helpers: the removed-recent-folders list (`location/recent.ts`) and the location
// query's path rules (`location/location-query.ts`), without a server or a page.

import assert from "node:assert/strict";
import { it } from "node:test";
import { locationAsk } from "../location/location-query.ts";
import { hideRecent, isHiddenRecent } from "../location/recent.ts";

it("remembers a removed recent folder once per machine and keeps other machines apart", () => {
	const empty: readonly { readonly machine: string; readonly folder: string }[] = [];
	const hidden = hideRecent(empty, "machine-a", "C:\\work\\one");
	assert.deepEqual(hidden, [{ machine: "machine-a", folder: "C:\\work\\one" }]);
	assert.equal(isHiddenRecent(hidden, "machine-a", "C:\\work\\one"), true);
	assert.equal(isHiddenRecent(hidden, "machine-a", "C:\\work\\two"), false);
	assert.equal(isHiddenRecent(hidden, "machine-b", "C:\\work\\one"), false);
	// Adding it again keeps one entry, as a new list (the preference's value is replaced, never mutated).
	const again = hideRecent(hidden, "machine-a", "C:\\work\\one");
	assert.deepEqual(again, hidden);
	assert.notEqual(again, hidden);
	const both = hideRecent(again, "machine-b", "C:\\work\\one");
	assert.deepEqual(both, [
		{ machine: "machine-a", folder: "C:\\work\\one" },
		{ machine: "machine-b", folder: "C:\\work\\one" },
	]);
});

it("reads a path query as a folder to list, a home path, or words to search", () => {
	assert.deepEqual(locationAsk("", "/home/me", "/home/me"), { kind: "empty" });
	assert.deepEqual(locationAsk("notes", "/home/me", "/home/me"), { kind: "search", words: "notes" });
	assert.deepEqual(locationAsk("~/work/", "/home/me", "/home/me"), {
		kind: "path",
		folder: "/home/me/work",
		prefix: "",
		path: "/home/me/work",
		relative: false,
	});
	assert.deepEqual(locationAsk("/tmp/", "/home/me", "/home/me"), {
		kind: "path",
		folder: "/tmp",
		prefix: "",
		path: "/tmp",
		relative: false,
	});
});
