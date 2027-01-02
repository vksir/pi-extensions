// The hidden-skill names: a skill is hidden by its exact name, in any case (no patterns); `withVisibility` flips one
// name in the list, keeping the others as they are.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hiddenNames, isHidden, withVisibility } from "../visibility.ts";

describe("hidden names", () => {
	it("match a skill by its exact name, in any case", () => {
		const hidden = hiddenNames(["herdr", "code-review"]);
		assert.equal(isHidden("herdr", hidden), true);
		assert.equal(isHidden("Herdr", hidden), true);
		assert.equal(isHidden("CODE-REVIEW", hidden), true);
		assert.equal(isHidden("research", hidden), false);
		assert.equal(isHidden("code", hidden), false, "a prefix is no name");
		assert.equal(isHidden("code-reviews", hidden), false);
	});

	it("ignore blank entries and surrounding blanks", () => {
		const hidden = hiddenNames(["", "  ", " herdr "]);
		assert.equal(hidden.size, 1);
		assert.equal(isHidden("herdr", hidden), true);
		assert.equal(isHidden(" ", hidden), false);
	});

	it("are empty for no entries", () => {
		assert.equal(hiddenNames([]).size, 0);
	});
});

describe("withVisibility", () => {
	it("hides a name: adds it once, the others kept in their order", () => {
		assert.deepEqual(withVisibility(["herdr"], "grilling", false), ["herdr", "grilling"]);
		assert.deepEqual(withVisibility(["herdr", "grilling"], "grilling", false), ["herdr", "grilling"]);
		assert.deepEqual(
			withVisibility(["Herdr"], "herdr", false),
			["Herdr"],
			"a name it holds in another case stays one",
		);
	});

	it("shows a name: every entry naming it, in any case, removed", () => {
		assert.deepEqual(withVisibility(["herdr", "grilling"], "herdr", true), ["grilling"]);
		assert.deepEqual(withVisibility(["Herdr", "grilling", "HERDR"], "herdr", true), ["grilling"]);
		assert.deepEqual(withVisibility(["herdr"], "research", true), ["herdr"]);
		assert.deepEqual(withVisibility([], "herdr", true), []);
	});

	it("does not change the list it is given", () => {
		const entries = ["herdr"];
		withVisibility(entries, "grilling", false);
		withVisibility(entries, "herdr", true);
		assert.deepEqual(entries, ["herdr"]);
	});
});
