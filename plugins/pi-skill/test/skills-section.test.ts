// Reading the prompt's `skills` section text: the blocks of the hidden skills come out whole, the others keep
// their order and text; no skill left gives `undefined` (the section is left out); a text of another shape comes back
// unchanged; the form's markup is unescaped for the predicate and the block kept as written.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hideSkillsInText, nameOfBlock } from "../skills-section.ts";

/** The preamble the prompt plugin writes before the list (pi's formatter's lines). */
const PREAMBLE = [
	"The following skills provide specialized instructions for specific tasks.",
	"Use the read tool to load a skill's file when the task matches its description.",
	"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
	"",
].join("\n");

/** A skills section as the prompt plugin renders it, one block per skill (name, description, location). */
function list(skills: readonly { name: string; description?: string; location?: string }[]): string {
	return [
		PREAMBLE,
		"<available_skills>",
		...skills.flatMap(
			({ name, description = `${name} description`, location = `/home/me/.config/pi/skills/${name}/SKILL.md` }) => [
				"  <skill>",
				`    <name>${name}</name>`,
				`    <description>${description}</description>`,
				`    <location>${location}</location>`,
				"  </skill>",
			],
		),
		"</available_skills>",
	].join("\n");
}

describe("hiding skills in the list", () => {
	it("drops the hidden skills' blocks and keeps the others in order", () => {
		const text = list([{ name: "herdr" }, { name: "research" }, { name: "grilling" }]);
		const kept = hideSkillsInText(text, (name) => name === "research");
		assert.equal(kept, list([{ name: "herdr" }, { name: "grilling" }]));
	});

	it("returns undefined when every skill is hidden", () => {
		const text = list([{ name: "herdr" }, { name: "research" }]);
		assert.equal(
			hideSkillsInText(text, () => true),
			undefined,
		);
	});

	it("passes each skill's name to the predicate, its XML markup unescaped", () => {
		const text = list([{ name: "a&amp;b" }]);
		const seen: string[] = [];
		hideSkillsInText(text, (name) => {
			seen.push(name);
			return false;
		});
		assert.deepEqual(seen, ["a&b"]);
	});

	it("keeps a block whose description has markup and several lines", () => {
		const text = list([
			{ name: "herdr", description: "uses &lt;tags&gt; and\n  more &lt;text&gt;" },
			{ name: "research" },
		]);
		const kept = hideSkillsInText(text, (name) => name === "research");
		assert.equal(kept, list([{ name: "herdr", description: "uses &lt;tags&gt; and\n  more &lt;text&gt;" }]));
	});

	it("keeps a block it cannot read (no name), never dropping a skill by accident", () => {
		const text = [
			"<available_skills>",
			"  <skill>",
			"    <location>/x/SKILL.md</location>",
			"  </skill>",
			"</available_skills>",
		].join("\n");
		assert.equal(
			hideSkillsInText(text, () => true),
			text,
		);
	});

	it("leaves a text that is no skills list unchanged", () => {
		const prose = "The skills list moved somewhere else.";
		assert.equal(
			hideSkillsInText(prose, () => true),
			prose,
		);
		const other = ["<available_skills>", "  a line that is no block", "</available_skills>"].join("\n");
		assert.equal(
			hideSkillsInText(other, () => true),
			other,
		);
		const unclosed = ["<available_skills>", "  <skill>", "    <name>a</name>", "</available_skills>"].join("\n");
		assert.equal(
			hideSkillsInText(unclosed, () => true),
			unclosed,
		);
	});
});

describe("nameOfBlock", () => {
	it("reads the name of a block, its entities unescaped", () => {
		assert.equal(nameOfBlock("<skill>\n<name>a&amp;b</name>\n<location>/x/SKILL.md</location>\n</skill>"), "a&b");
	});

	it("is undefined without a name", () => {
		assert.equal(nameOfBlock("<skill><location>/x</location></skill>"), undefined);
	});
});
