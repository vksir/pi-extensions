// The worker's section wrap (`worker.ts`) on its own: pi.prompt's `skills` section rendered through
// `hiddenSkillsSection` with a holding of one fake settings reference (what `HeldThings` gives the wrap). The hidden
// skills leave the text; no name hidden, no settings thing or no `read` tick leaves the section as the prompt plugin
// rendered it; every skill hidden gives `undefined` (the section left out); the wrap keeps the section's key and tag.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PromptSection } from "@earendil-works/pi-roam/v1/worker";
import type { Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import { SkillSettingsKind } from "../contract.ts";
import { hiddenInEffect, hiddenSkillsSection } from "../worker.ts";

/** A skills section text in pi's formatter's shape: `herdr` and `code-review`. */
const LIST = [
	"The following skills provide specialized instructions for specific tasks.",
	"Use the read tool to load a skill's file when the task matches its description.",
	"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
	"",
	"<available_skills>",
	"  <skill>",
	"    <name>herdr</name>",
	"    <description>Drives a terminal.</description>",
	"    <location>/home/me/.config/pi/skills/herdr/SKILL.md</location>",
	"  </skill>",
	"  <skill>",
	"    <name>code-review</name>",
	"    <description>Reviews a branch.</description>",
	"    <location>/repo/.pi/skills/engineering/code-review/SKILL.md</location>",
	"  </skill>",
	"</available_skills>",
].join("\n");

/** The prompt's `skills` section as the prompt plugin makes it (untagged, key `skills`), rendering `text`. */
function skillsSection(text: string = LIST): PromptSection {
	return { key: "skills", tag: false, render: async () => text };
}

/** The section as it renders while the prompt plugin has no skills (its render answers `undefined`). */
function noSection(): PromptSection {
	return { key: "skills", tag: false, render: async () => undefined };
}

/** A holding with one settings thing: its `read` tick granted unless `read: false`. */
function holdingOf(settings: { hidden: readonly string[]; read?: boolean }): Holding {
	const ref = {
		granted: new Set(settings.read === false ? [] : ["read"]),
		hidden: { value: settings.hidden },
	};
	return { things: new Map([[SkillSettingsKind.name, [{ ref }]]]) } as unknown as Holding;
}

/** Renders `section` through the wrap with `holding`. */
async function rendered(section: PromptSection, holding: Holding | undefined | null): Promise<string | undefined> {
	const wrapped = hiddenSkillsSection(section, { value: holding });
	return wrapped.render({} as never, {} as never);
}

describe("the wrapped skills section", () => {
	it("keeps the section's key and tag", () => {
		const wrapped = hiddenSkillsSection(skillsSection(), { value: null });
		assert.equal(wrapped.key, "skills");
		assert.equal(wrapped.tag, false);
	});

	it("drops a skill whose exact name is hidden (in any case) and keeps the rest", async () => {
		const out = await rendered(skillsSection(), holdingOf({ hidden: ["Herdr"] }));
		assert.ok(out !== undefined);
		assert.ok(!out.includes("herdr"));
		assert.ok(out.includes("code-review"));
		assert.ok(out.startsWith("The following skills provide specialized instructions"));
	});

	it("hides by exact name only: no pattern matches", async () => {
		const out = await rendered(skillsSection(), holdingOf({ hidden: ["her*", "code-*", "skills/**"] }));
		assert.equal(out, LIST);
	});

	it("returns undefined when every skill is hidden", async () => {
		assert.equal(await rendered(skillsSection(), holdingOf({ hidden: ["herdr", "code-review"] })), undefined);
	});

	it("leaves the text as it was with no name hidden, no readable settings thing or no read tick", async () => {
		assert.equal(await rendered(skillsSection(), holdingOf({ hidden: [] })), LIST);
		assert.equal(await rendered(skillsSection(), holdingOf({ hidden: ["herdr"], read: false })), LIST);
		assert.equal(await rendered(skillsSection(), undefined), LIST);
		assert.equal(await rendered(skillsSection(), { things: new Map() } as unknown as Holding), LIST);
	});

	it("keeps an undefined section undefined", async () => {
		assert.equal(await rendered(noSection(), holdingOf({ hidden: ["herdr"] })), undefined);
	});
});

describe("hiddenInEffect", () => {
	it("is undefined without a settings thing, without its read tick, or with no name hidden", () => {
		assert.equal(hiddenInEffect(undefined), undefined);
		assert.equal(hiddenInEffect({ things: new Map() } as unknown as Holding), undefined);
		assert.equal(hiddenInEffect(holdingOf({ hidden: ["herdr"], read: false })), undefined);
		assert.equal(hiddenInEffect(holdingOf({ hidden: [] })), undefined);
	});

	it("reads the nearest settings thing's hidden names", () => {
		const hidden = hiddenInEffect(holdingOf({ hidden: ["Herdr"] }));
		assert.ok(hidden !== undefined);
		assert.equal(hidden.has("herdr"), true);
	});
});
