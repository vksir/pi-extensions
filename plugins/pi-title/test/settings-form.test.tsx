// roam-test: server test/settings-form.node.ts
//
// The plugin's page side in a real browser page on a real server (`componentPage`): the settings kind's Settings part
// (the automatic-titles switch saves `enabled` on the server; a Viewer sees it read-only; the title-model note is
// shown). Needs Chrome or Chromium (`CHROMIUM_BIN` names one it doesn't find). Run with `npm run test:page`.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { TitleSettingsKind } from "../contract.ts";
import { settingsInTeam } from "./settings-form.node.ts";

/** The settings thing `thing`'s fields as the server holds them now. */
async function serverSettings(
	page: Awaited<ReturnType<typeof componentPage>>,
	workspace: WorkspaceId,
	thing: ThingId,
): Promise<{ enabled: boolean; model: unknown }> {
	return page.host.root(async (ctx) => {
		const read = withTicks(await ctx.get(TitleSettingsKind.contract, { workspace, thing }), "read");
		assert.ok(read !== undefined, "the owner reads the settings");
		return { enabled: read.enabled.value, model: read.model.value };
	}, context);
}

it("saves the automatic-titles switch on the server, and a Viewer sees it read-only", async () => {
	const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
	const thing = (await settingsInTeam(page.team)) as ThingId;
	page.render(<ThingPart part="Settings" thing={thing} workspace={page.team} />);
	await page.loaded();
	const toggle = () => document.querySelector("[data-title-enabled]");
	assert.equal(toggle()?.getAttribute("aria-checked"), "true", "on by default");
	assert.match(
		document.querySelector("[data-title-settings]")?.textContent ?? "",
		/Name a new session with a short AI-generated title from its first message/,
	);
	assert.match(
		document.querySelector("[data-title-model-note]")?.textContent ?? "",
		/Leave the title model as “No model” to follow the session's own model/,
	);
	assert.equal((await serverSettings(page, page.team, thing)).model, null, "no title model: the session's own");
	// Flipped off: the server holds false (it would stay true if the write were refused).
	await page.user.click(toggle() as Element);
	await waitFor(async () => assert.equal((await serverSettings(page, page.team, thing)).enabled, false));
	await waitFor(() => assert.equal(toggle()?.getAttribute("aria-checked"), "false"));
	// Flipped on again.
	await page.user.click(toggle() as Element);
	await waitFor(async () => assert.equal((await serverSettings(page, page.team, thing)).enabled, true));
	// A Viewer (Read alone at Team) sees the switch disabled: a press changes nothing on the server.
	await page.setRole("viewer");
	await waitFor(() => assert.equal(toggle()?.getAttribute("aria-checked"), "true"));
	await page.user.click(await page.screen.findByText("Automatic session titles"));
	assert.equal((await serverSettings(page, page.team, thing)).enabled, true);
});
