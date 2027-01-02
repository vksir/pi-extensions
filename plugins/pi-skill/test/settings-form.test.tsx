// roam-test: server test/settings-form.node.ts
//
// The settings kind's Settings part in a real page (`componentPage`): a Project workspace on a temp folder (its fixed
// Session defaults put new sessions there), its Pi Skill settings thing drawn by `ThingPart` as an Editor: the skills
// found in the folder (`.pi/skills`, `.agents/skills`) are listed with their source, state, description and path; a
// switch flipped saves at once (the server's `hidden` holds the name), a mention-only skill's switch is off and
// disabled, Refresh looks again (a skill added meanwhile appears), a Viewer sees the switches disabled, and a folder
// with no skills says so. The list is searchable and has three orders: default (enabled, then hidden by a switch, then
// mention-only), name, and time (newest file modification first).
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { SkillSettingsKind } from "../contract.ts";
import { addSkill, newProject, place, removeProject, settingsInTeam } from "./settings-form.node.ts";

it("lists the skills found, flips a switch, marks mention-only skills, refreshes, and is read-only for a Viewer", async () => {
	const { dir, paths } = await newProject([
		{ folder: ".pi/skills/alpha", name: "alpha", description: "Alpha skill." },
		{ folder: ".pi/skills/group/gamma", name: "gamma", description: "Gamma skill." },
		{ folder: ".agents/skills/beta", name: "beta", description: "Beta skill.", mentionOnly: true },
		{ folder: ".pi/skills/broken", name: "broken" },
	]);
	try {
		const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
		const { workspace, thing } = (await place(page.team, page.person, dir)) as {
			workspace: WorkspaceId;
			thing: ThingId;
		};
		page.render(<ThingPart workspace={workspace} thing={thing} part="Settings" />);
		await page.loaded();

		// The skills found in the folder: project skills with their descriptions and paths; the mention-only one marked.
		await waitFor(() => assert.ok(switchOf("alpha"), "alpha listed"));
		assert.ok(switchOf("gamma"), "the grouped skill listed");
		const alpha = switchOf("alpha")!;
		assert.equal(alpha.getAttribute("data-skill-source"), "project");
		assert.equal(alpha.getAttribute("aria-checked"), "true", "shown to the model at first");
		assert.ok(alpha.hasAttribute("data-skill-visible"), "shown to the model at first");
		assert.match(rowOf("alpha")?.textContent ?? "", /Project · Model sees it · Alpha skill\./);
		assert.equal(
			rowOf("alpha")?.querySelector("[data-skill-path]")?.getAttribute("title"),
			paths[".pi/skills/alpha"],
		);
		const beta = switchOf("beta")!;
		assert.ok(beta.hasAttribute("data-skill-mention-only"), "mention-only marked");
		assert.equal(beta.getAttribute("aria-checked"), "false", "a mention-only skill's switch is off");
		assert.match(rowOf("beta")?.textContent ?? "", /Mention only/);
		assert.match(
			document.querySelector("[data-skill-skipped]")?.textContent ?? "",
			/1 skill file has no description/,
		);

		// Flip alpha off: the server's hidden holds its name; flip it on again: gone.
		await page.user.click(await page.screen.findByText("alpha"));
		await waitFor(async () => assert.deepEqual(await serverHidden(page, workspace, thing), ["alpha"]));
		await waitFor(() => assert.equal(switchOf("alpha")?.getAttribute("aria-checked"), "false"));
		assert.ok(!switchOf("alpha")!.hasAttribute("data-skill-visible"), "hidden from the model now");
		assert.match(rowOf("alpha")?.textContent ?? "", /Hidden from the model/);
		await page.user.click(await page.screen.findByText("alpha"));
		await waitFor(async () => assert.deepEqual(await serverHidden(page, workspace, thing), []));

		// A mention-only skill's switch is disabled: a press changes nothing.
		await page.user.click(await page.screen.findByText("beta"));
		assert.deepEqual(await serverHidden(page, workspace, thing), []);

		// Refresh looks again: a skill added meanwhile is listed.
		await addSkill(dir, { folder: ".pi/skills/delta", name: "delta", description: "Delta skill." });
		await page.user.click(await page.screen.findByRole("button", { name: "Refresh" }));
		await waitFor(() => assert.ok(switchOf("delta"), "the new skill listed"));

		// A Viewer (Read alone at the project) sees the switches disabled: a press changes nothing.
		await page.setRole("viewer");
		await waitFor(() => assert.ok(switchOf("alpha")));
		await page.user.click(await page.screen.findByText("alpha"));
		assert.deepEqual(await serverHidden(page, workspace, thing), []);
	} finally {
		await removeProject(dir);
	}
});

it("orders by state by default, by name and by time; searches name, description and path", async () => {
	const { dir } = await newProject([
		{ folder: ".pi/skills/a", name: "zulu", description: "Zebra striped.", modifiedAt: 3_000 },
		{ folder: ".pi/skills/b", name: "bravo", description: "Bravo skill.", modifiedAt: 1_000 },
		{ folder: ".pi/skills/c", name: "mike", description: "Mike skill.", modifiedAt: 2_000 },
		{
			folder: ".pi/skills/unique-folder",
			name: "alpha",
			description: "Alpha skill.",
			mentionOnly: true,
			modifiedAt: 4_000,
		},
	]);
	try {
		const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
		const { workspace, thing } = (await place(page.team, page.person, dir)) as {
			workspace: WorkspaceId;
			thing: ThingId;
		};
		page.render(<ThingPart workspace={workspace} thing={thing} part="Settings" />);
		await page.loaded();
		await waitFor(() => assert.deepEqual(skillNames(), ["zulu", "bravo", "mike", "alpha"]));

		// Hide bravo: the default order puts the enabled skills first, then hidden ones, then mention-only ones;
		// each group keeps the order found (here, folder order).
		await page.user.click(switchOf("bravo")!);
		await waitFor(async () => assert.deepEqual(await serverHidden(page, workspace, thing), ["bravo"]));
		await waitFor(() => assert.deepEqual(skillNames(), ["zulu", "mike", "bravo", "alpha"]));

		// Name order: folded A–Z across every state.
		await page.user.click(sortItem("name"));
		await waitFor(() => assert.deepEqual(skillNames(), ["alpha", "bravo", "mike", "zulu"]));

		// Time order: newest modification first (alpha 4000, zulu 3000, mike 2000, bravo 1000).
		await page.user.click(sortItem("time"));
		await waitFor(() => assert.deepEqual(skillNames(), ["alpha", "zulu", "mike", "bravo"]));

		// Search filters name, description and path, and says so when nothing matches; sort stays in effect.
		const search = document.querySelector("[data-skill-search]") as HTMLInputElement;
		await page.user.type(search, "mi");
		await waitFor(() => assert.deepEqual(skillNames(), ["mike"]));
		await page.user.clear(search);
		await page.user.type(search, "zebra");
		await waitFor(() => assert.deepEqual(skillNames(), ["zulu"]));
		await page.user.clear(search);
		await page.user.type(search, "unique-folder");
		await waitFor(() => assert.deepEqual(skillNames(), ["alpha"]));
		await page.user.clear(search);
		await page.user.type(search, "no-such-skill");
		await waitFor(() => {
			assert.deepEqual(skillNames(), []);
			assert.match(document.querySelector("[data-skill-no-matches]")?.textContent ?? "", /No matching skills\./);
		});
		await page.user.clear(search);
		await waitFor(() => assert.deepEqual(skillNames(), ["alpha", "zulu", "mike", "bravo"]));

		// Back to the default order: the saved hidden state still decides the groups.
		await page.user.click(sortItem("default"));
		await waitFor(() => assert.deepEqual(skillNames(), ["zulu", "mike", "bravo", "alpha"]));
	} finally {
		await removeProject(dir);
	}
});

it("says when the folder has no skills", async () => {
	const { dir } = await newProject([]);
	try {
		const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
		const { workspace, thing } = (await place(page.team, page.person, dir)) as {
			workspace: WorkspaceId;
			thing: ThingId;
		};
		page.render(<ThingPart workspace={workspace} thing={thing} part="Settings" />);
		await page.loaded();
		await waitFor(() =>
			assert.match(document.querySelector('[data-skill-state="none"]')?.textContent ?? "", /No skills found here\./),
		);
	} finally {
		await removeProject(dir);
	}
});

it("tells a Viewer at a place with no folder that the skills here can't be read (never its home's)", async () => {
	const page = await componentPage({ as: "viewer", builtIns: ["things", "translations"] });
	const thing = (await settingsInTeam(page.team)) as ThingId;
	page.render(<ThingPart workspace={page.team} thing={thing} part="Settings" />);
	await page.loaded();
	await waitFor(() =>
		assert.match(
			document.querySelector('[data-skill-state="failed"]')?.textContent ?? "",
			/The skills here couldn't be read\./,
		),
	);
	assert.equal(
		document.querySelector("[data-skill]"),
		null,
		"no skill listed to a Read-only viewer outside any place folder",
	);
});

/** The skills listed now, in their drawn order. */
function skillNames(): string[] {
	return [...document.querySelectorAll("[data-skill]")].map((element) => element.getAttribute("data-skill") ?? "");
}

/** The sort control's item for `mode`. */
function sortItem(mode: "default" | "name" | "time"): Element {
	const item = document.querySelector(`[data-skill-sort="${mode}"]`);
	assert.ok(item, `the ${mode} sort item`);
	return item;
}

/** Skill `name`'s switch element (the row's data hooks are on it: `data-skill` and the state attributes). */
function switchOf(name: string): Element | null {
	return document.querySelector(`[data-skill="${name}"]`);
}

/** Skill `name`'s row: the label holding its name, meta and path lines. */
function rowOf(name: string): Element | null {
	return switchOf(name)?.closest("label") ?? null;
}

/** The settings thing `thing`'s `hidden` as the server holds it now. */
async function serverHidden(
	page: Awaited<ReturnType<typeof componentPage>>,
	workspace: WorkspaceId,
	thing: ThingId,
): Promise<readonly string[]> {
	return page.host.root(async (ctx) => {
		const read = withTicks(await ctx.get(SkillSettingsKind.contract, { workspace, thing }), "read");
		assert.ok(read !== undefined, "the owner reads the settings");
		return [...read.hidden.value];
	}, context);
}
