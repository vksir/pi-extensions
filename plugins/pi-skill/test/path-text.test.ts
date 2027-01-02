// A skill's path as its row shows it: short enough for one line, the start and the end kept.
import assert from "node:assert/strict";
import { it } from "node:test";
import { shortPath } from "../../lib/text.ts";

it("keeps a path that fits as it is", () => {
	assert.equal(shortPath("C:/skills/a/SKILL.md", 60), "C:/skills/a/SKILL.md");
	assert.equal(shortPath("C:/skills/a/SKILL.md", 20), "C:/skills/a/SKILL.md");
});

it("shortens a long path, keeping its start and its end (the file's name whole)", () => {
	const path = "/home/me/projects/some-really-long-project-name/.pi/skills/engineering/code-review/SKILL.md";
	const short = shortPath(path, 40);
	assert.equal(short.length, 40);
	assert.ok(short.includes("…"));
	assert.ok(short.startsWith("/home/me/"));
	assert.ok(short.endsWith("code-review/SKILL.md"), "the end keeps the file's name whole");
});
