// The Settings list's sort and search (`orderSkills`, `filterSkills`, `standingOf`): default puts enabled first, then
// hidden by a switch, then mention-only by its file, keeping the found order inside each group; name is A–Z folded;
// time is newest modification first; search matches every word of name, description, source or path.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Skill } from "../skills-list.ts";
import { filterSkills, orderSkills, standingOf } from "../skills-order.ts";
import { hiddenNames } from "../visibility.ts";

/** A skill with the fields the ordering and search read. */
function skill(name: string, fields: Partial<Skill> = {}): Skill {
	return {
		name,
		description: `${name} description.`,
		path: `/skills/${name}/SKILL.md`,
		source: "project",
		disableModelInvocation: false,
		modified: 1_000,
		...fields,
	};
}

const hidden = hiddenNames(["hidden"]);

describe("standingOf", () => {
	it("puts mention-only before a hidden name: the file fixes it even if its name is in hidden", () => {
		assert.equal(standingOf(skill("shown"), hidden), "enabled");
		assert.equal(standingOf(skill("hidden"), hidden), "hidden");
		assert.equal(standingOf(skill("mentioned", { disableModelInvocation: true }), hidden), "mentionOnly");
		assert.equal(standingOf(skill("hidden", { disableModelInvocation: true }), hidden), "mentionOnly");
	});

	it("matches hidden names in any case", () => {
		assert.equal(standingOf(skill("HIDDEN"), hidden), "hidden");
	});
});

describe("orderSkills", () => {
	const skills = [
		skill("mention-a", { disableModelInvocation: true }),
		skill("hidden-b", { modified: 300 }),
		skill("shown-c", { modified: 200 }),
		skill("mention-d", { disableModelInvocation: true }),
		skill("shown-e", { modified: 400 }),
		skill("hidden-f", { modified: 100 }),
	];
	const hiddenNow = hiddenNames(["hidden-b", "hidden-f"]);

	it("default puts enabled first, hidden by a switch in the middle, mention-only last; keeps found order inside", () => {
		assert.deepEqual(
			orderSkills(skills, hiddenNow, "default").map((each) => each.name),
			["shown-c", "shown-e", "hidden-b", "hidden-f", "mention-a", "mention-d"],
		);
	});

	it("name orders A–Z folded, regardless of state", () => {
		const named = [skill("zeta"), skill("Alpha"), skill("éclair"), skill("beta"), skill("Alice")];
		assert.deepEqual(
			orderSkills(named, hidden, "name").map((each) => each.name),
			["Alice", "Alpha", "beta", "éclair", "zeta"],
		);
	});

	it("name keeps the found order for equal names", () => {
		const same = [skill("same", { path: "/a" }), skill("same", { path: "/b" })];
		assert.deepEqual(
			orderSkills(same, hidden, "name").map((each) => each.path),
			["/a", "/b"],
		);
	});

	it("time orders newest modification first, regardless of state, ties keeping found order", () => {
		assert.deepEqual(
			orderSkills(skills, hiddenNow, "time").map((each) => each.name),
			["mention-a", "mention-d", "shown-e", "hidden-b", "shown-c", "hidden-f"],
		);
	});

	it("does not change the list it is given", () => {
		const given = [...skills];
		orderSkills(given, hiddenNow, "name");
		orderSkills(given, hiddenNow, "time");
		orderSkills(given, hiddenNow, "default");
		assert.deepEqual(given, skills);
	});
});

describe("filterSkills", () => {
	const skills = [
		skill("alpha", { description: "Does the thing." }),
		skill("beta", { description: "Another skill." }),
		skill("zulu", { description: "Zebra striped.", source: "user", path: "/home/me/.agents/skills/zulu/SKILL.md" }),
	];

	it("keeps every skill for a blank query, without changing the list", () => {
		const given = [...skills];
		assert.deepEqual(filterSkills(given, ""), skills);
		assert.deepEqual(filterSkills(given, "   "), skills);
		assert.notEqual(filterSkills(given, ""), given);
	});

	it("matches name words by prefix, in any case and accents folded", () => {
		assert.deepEqual(
			filterSkills(skills, "alp").map((each) => each.name),
			["alpha"],
		);
		assert.deepEqual(
			filterSkills(skills, "ZUL").map((each) => each.name),
			["zulu"],
		);
		const accented = [skill("éclair")];
		assert.deepEqual(
			filterSkills(accented, "ecl").map((each) => each.name),
			["éclair"],
		);
	});

	it("matches description, source and path words too, every word of the query needing a match", () => {
		assert.deepEqual(
			filterSkills(skills, "zebra").map((each) => each.name),
			["zulu"],
		);
		assert.deepEqual(
			filterSkills(skills, "user").map((each) => each.name),
			["zulu"],
		);
		assert.deepEqual(
			filterSkills(skills, "agents").map((each) => each.name),
			["zulu"],
		);
		assert.deepEqual(
			filterSkills(skills, "another skill").map((each) => each.name),
			["beta"],
		);
		assert.deepEqual(filterSkills(skills, "zulu missing"), []);
	});

	it("answers nothing when no skill matches", () => {
		assert.deepEqual(filterSkills(skills, "nothing"), []);
	});
});
