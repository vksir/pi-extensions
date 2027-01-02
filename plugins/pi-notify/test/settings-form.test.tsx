// roam-test: server test/settings-form.node.ts
//
// The plugin's page side in a real browser page on a real server (`componentPage`): the settings kind's Settings part
// (the task-notification switch saves `enabled` on the server; a Viewer sees it read-only; the browser notification
// permission row is shown on every page), the browser permission row's states and button, and the notifier mounted
// without drawing anything or reporting a problem. Needs Chrome or Chromium (`CHROMIUM_BIN` names one it doesn't find).
// Run with `npm run test:page`.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { NotifySettingsKind } from "../contract.ts";
import { Notifier } from "../notifier.tsx";
import type { Permission } from "../notify.ts";
import { BrowserPermissionRow } from "../settings-form.tsx";
import { settingsInTeam } from "./settings-form.node.ts";

/** The settings thing `thing`'s fields as the server holds them now. */
async function serverSettings(
	page: Awaited<ReturnType<typeof componentPage>>,
	workspace: WorkspaceId,
	thing: ThingId,
): Promise<{ enabled: boolean; notifyWhenFocused: boolean }> {
	return page.host.root(async (ctx) => {
		const read = withTicks(await ctx.get(NotifySettingsKind.contract, { workspace, thing }), "read");
		assert.ok(read !== undefined, "the owner reads the settings");
		return { enabled: read.enabled.value, notifyWhenFocused: read.notifyWhenFocused.value };
	}, context);
}

/** The permission row's state, as the row marks it. */
function permissionRow(): string | null | undefined {
	return document.querySelector("[data-notify-permission]")?.getAttribute("data-notify-permission");
}

it("saves the task-notification switches on the server, and a Viewer sees them read-only", async () => {
	const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
	const thing = (await settingsInTeam(page.team)) as ThingId;
	page.render(<ThingPart part="Settings" thing={thing} workspace={page.team} />);
	await page.loaded();
	const toggle = () => document.querySelector("[data-notify-enabled]");
	const focused = () => document.querySelector("[data-notify-when-focused]");
	assert.equal(toggle()?.getAttribute("aria-checked"), "true", "on by default");
	assert.equal(focused()?.getAttribute("aria-checked"), "true", "notifies while Pi is focused by default");
	assert.match(
		document.querySelector("[data-notify-settings]")?.textContent ?? "",
		/Show a browser notification when a session's agent finishes its task/,
	);
	assert.ok(permissionRow() !== undefined, "the browser permission row is shown on every page");
	assert.match(document.querySelector("[data-notify-permission]")?.textContent ?? "", /Browser notifications/);
	// Flipped off: the server holds false (it would stay true if the write were refused).
	await page.user.click(toggle() as Element);
	await waitFor(async () => assert.equal((await serverSettings(page, page.team, thing)).enabled, false));
	await waitFor(() => assert.equal(toggle()?.getAttribute("aria-checked"), "false"));
	// Flipped on again.
	await page.user.click(toggle() as Element);
	await waitFor(async () => assert.equal((await serverSettings(page, page.team, thing)).enabled, true));
	// The "while Pi is focused" switch saves its own field alone.
	await page.user.click(focused() as Element);
	await waitFor(async () => {
		const held = await serverSettings(page, page.team, thing);
		assert.equal(held.notifyWhenFocused, false);
		assert.equal(held.enabled, true, "the other switch stays");
	});
	await waitFor(() => assert.equal(focused()?.getAttribute("aria-checked"), "false"));
	await page.user.click(focused() as Element);
	await waitFor(async () => assert.equal((await serverSettings(page, page.team, thing)).notifyWhenFocused, true));
	// A Viewer (Read alone at Team) sees the switches disabled: a press changes nothing on the server.
	await page.setRole("viewer");
	await waitFor(() => assert.equal(toggle()?.getAttribute("aria-checked"), "true"));
	await page.user.click(await page.screen.findByText("Task notifications"));
	assert.equal((await serverSettings(page, page.team, thing)).enabled, true);
});

it("shows the browser permission row and asks only on the button's press", async () => {
	const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
	let asked = 0;
	function Harness() {
		const [permission, setPermission] = useState<Permission>("default");
		return (
			<BrowserPermissionRow
				permission={permission}
				onAllow={() => {
					asked++;
					setPermission("granted");
				}}
			/>
		);
	}
	page.render(<Harness />);
	await page.loaded();
	assert.equal(permissionRow(), "default", "not asked yet");
	assert.equal(asked, 0);
	await page.user.click(await page.screen.findByRole("button", { name: "Enable browser notifications" }));
	await waitFor(() => assert.equal(permissionRow(), "granted"));
	assert.equal(asked, 1, "the press asked once");
	await page.screen.findByText("Allowed");
	assert.equal(page.screen.queryByRole("button", { name: "Enable browser notifications" }), null);
});

it("says the browser permission is blocked or unsupported, with no button to ask again", async () => {
	const page = await componentPage({ as: "editor", builtIns: ["things", "translations"] });
	page.render(
		<>
			<BrowserPermissionRow permission="denied" onAllow={() => {}} />
			<BrowserPermissionRow permission="unsupported" onAllow={() => {}} />
		</>,
	);
	await page.loaded();
	assert.match(
		document.querySelector('[data-notify-permission="denied"]')?.textContent ?? "",
		/Blocked in this browser's site settings/,
	);
	assert.match(
		document.querySelector('[data-notify-permission="unsupported"]')?.textContent ?? "",
		/Not available in this browser/,
	);
	assert.equal(page.screen.queryByRole("button", { name: "Enable browser notifications" }), null);
});

it("mounts the notifier with the permission granted and reports no error", async () => {
	const page = await componentPage({ as: "owner" });
	Object.defineProperty(globalThis, "Notification", {
		configurable: true,
		writable: true,
		value: { permission: "granted" },
	});
	page.render(<Notifier />);
	await page.loaded();
	await waitFor(() => assert.equal(page.errors.length, 0));
});

it("keeps the notifier mounted on the page without drawing anything or reporting a problem", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(<Notifier />);
	await page.loaded();
	assert.equal(page.errors.length, 0);
});
