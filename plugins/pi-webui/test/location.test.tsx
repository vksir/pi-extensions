// The location picker's two tweaks in a real browser page on a real Pi (`componentPage`): the location page's recent
// folder rows carry an x that removes one from the list (kept in the person's `vksir.webui.hidden-recent-folders`
// preference on the server, so it stays gone after unmounting and opening the page again), without picking the row;
// and the phrase look's truncating sentence pill has the folder's full path as its native title, on the trigger and
// on the start screen's outer `[data-coding-where]` control whose padding and chevron lie outside the inner span,
// restored when the pill unmounts. The start screen (`StartComposer` at Global) draws the same pill from Pi's Session
// defaults folder. Run with `npm run test:page` (CHROMIUM_BIN names a Chromium it doesn't find by itself).
//
// roam-test: own server (a case writes a personal preference row, which the kept-server take-back leaves)
// roam-test: server test/location.node.ts

import assert from "node:assert/strict";
import { it } from "node:test";
import type { FolderPath } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { createPortal } from "@earendil-works/pi-roam/v1/web";
import { StartComposer } from "@earendil-works/pi-roam/v1/web/coding";
import { LocationPicker } from "@earendil-works/pi-roam/v1/web/sessions";
import { waitFor } from "@testing-library/dom";
import { createHomeFolder, device, seedRecent, setDefaultsLocation } from "./location.node.ts";

/** The recent-folder rows drawn now, by the folder each holds (in drawn order). */
function recentRows(): readonly string[] {
	return [...document.querySelectorAll("[data-webui-recent-row]")].map(
		(row) => row.getAttribute("data-webui-recent-row") ?? "",
	);
}

/** The folder's last path segment (works with either separator). */
function folderName(folder: string): string {
	return (
		folder
			.split(/[\\/]/)
			.filter((part) => part !== "")
			.at(-1) ?? folder
	);
}

it("lists recent folders and removes one with its x, for good", async () => {
	const page = await componentPage({ as: "editor" });
	const { folders } = await seedRecent(page.person, page.team, ["recent-alpha", "recent-zeta"]);

	// Open our location picker's command menu (the phrase trigger is our replacement of LocationPicker).
	const openPicker = async (expected: number) => {
		page.render(
			<LocationPicker look="phrase" onChange={() => {}} takes="choice" value={null} workspace={page.team} />,
		);
		await page.loaded();
		const trigger = document.querySelector("[data-sessions-location]");
		assert.ok(trigger instanceof HTMLElement, "the location picker's phrase trigger is drawn");
		await page.user.click(trigger);
		await page.loaded();
		await waitFor(() => assert.equal(recentRows().length, expected));
	};

	await openPicker(2);
	// Newest first: zeta was recorded last (a same-millisecond tie also puts the later name first).
	assert.deepEqual(recentRows(), [folders[1], folders[0]]);
	// Each recent row carries a remove button named by our plugin's own message.
	for (const row of document.querySelectorAll("[data-webui-recent-row]")) {
		const remove = row.querySelector("[data-webui-remove-recent]");
		assert.ok(remove instanceof HTMLElement, "the recent row has a remove button");
		assert.equal(
			remove.getAttribute("aria-label"),
			`Remove ${row.getAttribute("data-webui-recent-row")} from recent folders`,
		);
	}

	// Hover the row (the remove button shows on hover), then press its x: the row goes and nothing is picked.
	const first = document.querySelector("[data-webui-recent-row]");
	assert.ok(first instanceof HTMLElement, "the first recent row");
	const command = first.querySelector("[data-command-row]");
	assert.ok(command instanceof HTMLElement, "the first recent row is a command item");
	await page.user.hover(command);
	const remove = first.querySelector("[data-webui-remove-recent]");
	assert.ok(remove instanceof HTMLElement, "the first recent row's remove button");
	assert.equal(getComputedStyle(remove).opacity, "1", "hovering the row shows its remove button");
	await page.user.click(remove);
	await waitFor(() => assert.deepEqual(recentRows().map(folderName), ["recent-alpha"]));
	assert.ok(
		page.calls.log.some((call) => call.contract === "pi.preferences.mine" && call.method === "set"),
		"the removed folder was saved in the person's preference on the server",
	);

	// Close the menu, unmount, and open the location page again: the removed folder stays gone.
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(document.querySelector("[data-webui-recent-row]"), null));
	page.render(null);
	await page.loaded();
	await openPicker(1);
	assert.deepEqual(recentRows().map(folderName), ["recent-alpha"]);
	assert.ok(!recentRows().some((row) => folderName(row) === "recent-zeta"), "the removed folder isn't listed again");
});

it("gives the phrase's full path as the trigger's and the [data-coding-where] container's native title", async () => {
	const page = await componentPage({ as: "editor" });
	const machine = (await device()) as MachineId;
	const first = await createHomeFolder("first-long-folder-name-for-the-phrase-pill");
	const second = await createHomeFolder("second-even-longer-folder-name-for-the-phrase-pill");

	// A container of the page's own (outside React) acts as coding's PlacePicker button: read-only phrase inside it.
	const where = document.createElement("div");
	where.setAttribute("data-coding-where", "read");
	where.append(document.createElement("span"));
	document.body.append(where);

	page.render(
		createPortal(
			<LocationPicker
				look="phrase"
				takes="choice"
				value={{ kind: "folder", location: { machine, folder: first as FolderPath } }}
				workspace={page.team}
			/>,
			where,
		),
	);
	await page.loaded();
	await waitFor(() => assert.equal(where.getAttribute("title"), first), { interval: 10 });
	let trigger = where.querySelector("[data-sessions-location-words]");
	assert.ok(trigger instanceof HTMLElement, "the read-only phrase draws its words span");
	assert.equal(trigger.getAttribute("title"), first, "the inner trigger carries the full path");
	const description = document.getElementById(trigger.getAttribute("aria-describedby") ?? "");
	assert.equal(description?.textContent, first, "the hidden description still names the full path");

	// A changed path updates both titles.
	page.render(
		createPortal(
			<LocationPicker
				look="phrase"
				takes="choice"
				value={{ kind: "folder", location: { machine, folder: second as FolderPath } }}
				workspace={page.team}
			/>,
			where,
		),
	);
	await page.loaded();
	await waitFor(() => assert.equal(where.getAttribute("title"), second), { interval: 10 });
	trigger = where.querySelector("[data-sessions-location-words]");
	assert.equal(trigger?.getAttribute("title"), second, "the inner trigger's title follows the path");

	// Unmounting removes the title it set on the outer control.
	page.render(null);
	await waitFor(() => assert.equal(where.hasAttribute("title"), false), { interval: 10 });

	// The interactive phrase: the trigger button has the path as its title; an existing outer title comes back on unmount.
	const outer = document.createElement("div");
	outer.setAttribute("data-coding-where", "interactive");
	outer.title = "keep me";
	outer.append(document.createElement("span"));
	document.body.append(outer);
	page.render(
		createPortal(
			<LocationPicker
				look="phrase"
				onChange={() => {}}
				takes="choice"
				value={{ kind: "folder", location: { machine, folder: first as FolderPath } }}
				workspace={page.team}
			/>,
			outer,
		),
	);
	await page.loaded();
	await waitFor(() => assert.equal(outer.getAttribute("title"), first), { interval: 10 });
	const button = outer.querySelector("[data-sessions-location]");
	assert.ok(button instanceof HTMLElement, "the interactive phrase draws its trigger button");
	assert.equal(button.getAttribute("title"), first, "the interactive trigger carries the full path");
	page.render(null);
	await waitFor(() => assert.equal(outer.getAttribute("title"), "keep me"), { interval: 10 });
});

it("shows the full path as the native title of the start screen's folder pill", async () => {
	const page = await componentPage({ as: "owner" });
	const machine = (await device()) as MachineId;
	const folder = await createHomeFolder("a-very-long-folder-name-for-the-start-screen", "nested-project");
	// Pi's seeded Session defaults work in that folder, so Global's start screen shows the folder pill (no project).
	const places = await page.things.placesIn(page.pi);
	const defaults = places.find((place) => place.kind === SessionDefaultsKind.name);
	assert.ok(defaults, "Pi has its Session defaults thing");
	const saved = await setDefaultsLocation(defaults.thing, page.pi, machine, folder);

	page.render(<StartComposer place={page.pi} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-coding-where]"), "the start screen draws Where"));
	await waitFor(() => {
		const where = document.querySelector("[data-coding-where]");
		assert.equal(where?.getAttribute("title"), saved);
	});
	const where = document.querySelector("[data-coding-where]");
	const words = where?.querySelector("[data-sessions-location-words]");
	assert.ok(words instanceof HTMLElement, "the Where pill draws the read-only location phrase");
	assert.equal(words.getAttribute("title"), saved);
});
