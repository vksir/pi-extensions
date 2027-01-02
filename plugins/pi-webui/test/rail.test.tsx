// roam-test: server test/rail.node.ts
//
// The VK WebUI rail view in a real page (`componentPage` at the coding app's home, as its owner): the sessions of a
// level (Global at the root, and a project's own level) are grouped by the folder their main conversation works in.
// A folder group's heading shows the folder's last name, the folder icon, the chevron and the full path as its
// tooltip, on its level's own indent; its sessions sit in a nested list one `--rail-depth` deeper and keep their
// built-in row look (`data-coding-row`, name). Groups sort by folder path, a click on a heading folds and unfolds its
// sessions, and the built-in pieces stay drawn: "+ New" and Search (header actions), Pinned, Archive, and our Places
// section in place of the coding plugin's built-in one. Both cases read a real server and draw the real coding app
// (the page's own `vksir.webui` facet replaces `RailView` and contributes `vksir.webui.places`).

import assert from "node:assert/strict";
import { it } from "node:test";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { homePath, PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { machineOfCase, makeFolders, makeProject, makeSession, removeFolders } from "./rail.node.ts";

/** The page the address shows, drawn as the app frame draws it. */
function Shown() {
	return <PageView current page={usePageView()} />;
}

/** The first element carrying `attribute` with exactly `value`. */
function elementWith(attribute: string, value: string): HTMLElement | null {
	for (const element of document.querySelectorAll<HTMLElement>(`[${attribute}]`))
		if (element.getAttribute(attribute) === value) return element;
	return null;
}

/** All folder-group headings currently drawn, in DOM order. */
function groupHeaders(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>("[data-webui-group-header]")];
}

/** The folder-group heading of the group rooted at `folder`. */
function headerOf(folder: string): HTMLElement | null {
	return elementWith("data-webui-group-header", folder);
}

it("groups the root level's sessions by folder, sorted by path, collapsible, keeping the built-in rail's parts", async () => {
	const folders = await makeFolders("root", ["beta", "alpha"]);
	try {
		const page = await componentPage({ as: "owner", address: homePath([], CodingApp) });
		const machine = await machineOfCase();
		// Made beta first: the groups sort by folder path, not by creation or row order.
		const beta = await makeSession(page.pi, "Beta talk", machine, folders.folders.beta!, page.person);
		const alpha = await makeSession(page.pi, "Alpha talk", machine, folders.folders.alpha!, page.person);
		const project = await makeProject(page.pi, "Root project", folders.root, page.person);
		page.render(<Shown />);
		await page.loaded();
		await waitFor(() => assert.ok(document.querySelector("[data-coding-rail]"), "the rail is drawn"));
		await waitFor(() => assert.equal(groupHeaders().length, 2, "both folders form groups"));
		const alphaFolder = folders.folders.alpha!;
		const betaFolder = folders.folders.beta!;
		assert.deepEqual(
			groupHeaders().map((header) => header.getAttribute("data-webui-group-header")),
			[alphaFolder, betaFolder],
			"groups sorted by folder path",
		);
		for (const [folder, title] of [
			[alphaFolder, "alpha"],
			[betaFolder, "beta"],
		] as const) {
			const header = headerOf(folder);
			assert.ok(header, `${title}'s heading`);
			assert.equal(header.querySelector("[data-webui-group-title]")?.textContent, title);
			assert.equal(header.getAttribute("title"), folder, "the full path is the heading's tooltip");
			assert.equal(header.getAttribute("aria-expanded"), "true", "open by default");
			assert.equal(header.getAttribute("aria-label"), `Hide what is in ${title}`);
			assert.equal(header.closest("[data-webui-group-level]"), null, "the heading sits on the level's own indent");
			assert.ok(header.querySelector("svg"), "the folder icon");
		}
		// Each session row is inside its own folder's nested list, one --rail-depth deeper than the level.
		const alphaRow = elementWith("data-coding-row", alpha);
		assert.ok(alphaRow, "the alpha session's row");
		assert.equal(alphaRow.querySelector("[data-coding-row-name]")?.textContent, "Alpha talk");
		const alphaLevel = alphaRow.closest("[data-webui-group-level]");
		assert.equal(alphaLevel?.getAttribute("data-webui-group-level"), alphaFolder);
		assert.equal(
			alphaLevel?.parentElement?.style.getPropertyValue("--rail-depth"),
			"1",
			"the folder's sessions indent one level deeper",
		);
		const betaRow = elementWith("data-coding-row", beta);
		assert.ok(betaRow, "the beta session's row");
		assert.equal(betaRow.closest("[data-webui-group-level]")?.getAttribute("data-webui-group-level"), betaFolder);

		// A quiet divider separates the level's session folder groups from its places (Global's projects).
		const divider = document.querySelector("[data-webui-divider]");
		assert.ok(divider, "a divider between the folder groups and the places");
		const projectRow = elementWith("data-coding-row", project);
		assert.ok(projectRow, "the project's row");
		assert.ok(
			headerOf(betaFolder)!.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING,
			"the divider follows the folder groups",
		);
		assert.ok(
			divider.compareDocumentPosition(projectRow) & Node.DOCUMENT_POSITION_FOLLOWING,
			"the divider precedes the project row",
		);

		// The built-in pieces stay: + New, Search (header), Pinned, Archive; our Places section replaces the built-in one.
		const fresh = document.querySelector("[data-coding-new]");
		assert.ok(fresh, "+ New");
		assert.equal(fresh.textContent, "New");
		const actions = document.querySelector("[data-coding-rail-actions]");
		assert.ok(actions, "header actions hold New and Search");
		assert.ok(
			[...actions.querySelectorAll("button")].some((button) => button.textContent?.includes("Search")),
			"the Search action is drawn",
		);
		assert.ok(document.querySelector('[data-coding-section="pi.coding.pinned-section"]'), "Pinned section");
		assert.ok(document.querySelector('[data-coding-section="pi.coding.archive-section"]'), "Archive section");
		assert.ok(document.querySelector("[data-coding-archive-fold]"), "Archive fold");
		assert.ok(document.querySelector('[data-coding-section="vksir.webui.places"]'), "our places section");
		assert.equal(document.querySelector('[data-coding-section="pi.coding.places"]'), null, "built-in places gone");
		assert.deepEqual(page.errors, []);

		// Clicking a folder heading folds its sessions; clicking again brings them back.
		await page.user.click(headerOf(alphaFolder)!);
		await waitFor(() => assert.equal(headerOf(alphaFolder)?.getAttribute("aria-expanded"), "false"));
		assert.equal(headerOf(alphaFolder)?.getAttribute("aria-label"), "Show what is in alpha");
		assert.equal(elementWith("data-webui-group-level", alphaFolder), null, "the folded group's list is gone");
		assert.equal(elementWith("data-coding-row", alpha), null, "its sessions are hidden");
		assert.ok(elementWith("data-coding-row", beta), "the other group stays");
		await page.user.click(headerOf(alphaFolder)!);
		await waitFor(() => assert.equal(headerOf(alphaFolder)?.getAttribute("aria-expanded"), "true"));
		await waitFor(() => assert.ok(elementWith("data-coding-row", alpha), "its sessions are back"));
		assert.equal(
			elementWith("data-coding-row", alpha)
				?.closest("[data-webui-group-level]")
				?.getAttribute("data-webui-group-level"),
			alphaFolder,
		);

		// Every session row carries an archive button left of its ⋯ menu; places carry none.
		const alphaItem = elementWith("data-coding-row", alpha)!.closest('[data-coding-item-of="session"]');
		assert.ok(alphaItem, "the alpha session's item");
		const archiveButton = alphaItem.querySelector<HTMLElement>("[data-webui-archive-session]");
		assert.ok(archiveButton, "the session row's archive button");
		assert.equal(archiveButton.getAttribute("data-webui-archive-session"), alpha);
		assert.equal(archiveButton.getAttribute("aria-label"), "Archive Alpha talk");
		const moreButton = alphaItem.querySelector<HTMLElement>("[data-coding-more]");
		assert.ok(moreButton, "the session row's ⋯ menu");
		assert.equal(archiveButton.parentElement, moreButton.parentElement, "the archive button lives in ⋯'s cell");
		assert.ok(
			archiveButton.getBoundingClientRect().right <= moreButton.getBoundingClientRect().left + 1,
			"the archive button sits to the left of ⋯",
		);
		assert.equal(
			elementWith("data-coding-row", project)
				?.closest('[data-coding-item-of="place"]')
				?.querySelector("[data-webui-archive-session]") ?? null,
			null,
			"a place row carries no archive button",
		);

		// Pressing it archives the session: the row leaves the tree, without a page error.
		await page.user.click(archiveButton);
		await waitFor(() =>
			assert.equal(elementWith("data-coding-row", alpha), null, "the archived session's row is gone"),
		);
		assert.equal(headerOf(alphaFolder), null, "the empty folder group is gone too");
		assert.ok(elementWith("data-coding-row", beta), "the other session stays");
		assert.deepEqual(page.errors, []);

		// "+ New" opens the coding app's start screen at the rail's root, as the built-in opener did.
		await page.user.click(document.querySelector("[data-coding-new]")!);
		await waitFor(() =>
			assert.ok(
				page.moves.some((move) => move.kind === "push" && move.to === homePath(["~new", page.pi], CodingApp)),
				"+ New opens the start screen at the root",
			),
		);
		await page.loaded();
		assert.deepEqual(page.errors, []);
	} finally {
		await removeFolders(folders.root);
	}
});

it("groups a project level's sessions by folder too, nested under the project's depth", async () => {
	const folders = await makeFolders("project", ["beta", "alpha"]);
	try {
		const page = await componentPage({ as: "owner", address: homePath([], CodingApp) });
		const machine = await machineOfCase();
		const project = await makeProject(page.pi, "Work", folders.root, page.person);
		const alpha = await makeSession(project, "Alpha work", machine, folders.folders.alpha!, page.person);
		const beta = await makeSession(project, "Beta work", machine, folders.folders.beta!, page.person);
		page.render(<Shown />);
		await page.loaded();
		await waitFor(() => assert.ok(elementWith("data-coding-row", project), "the project's row"));
		const fold = elementWith("data-coding-fold", project);
		assert.ok(fold, "the project's fold");
		await page.user.click(fold);
		await waitFor(() => assert.ok(elementWith("data-coding-level", project), "the project's level opens"));
		await waitFor(() => assert.equal(groupHeaders().length, 2, "the project's sessions form groups"));
		const alphaFolder = folders.folders.alpha!;
		const betaFolder = folders.folders.beta!;
		assert.deepEqual(
			groupHeaders().map((header) => header.getAttribute("data-webui-group-header")),
			[alphaFolder, betaFolder],
		);
		const projectLevel = elementWith("data-coding-level", project);
		assert.equal(
			projectLevel?.parentElement?.style.getPropertyValue("--rail-depth"),
			"1",
			"the project's level sits one deep",
		);
		const alphaRow = elementWith("data-coding-row", alpha);
		assert.ok(alphaRow, "alpha's row in the project");
		const alphaGroup = alphaRow.closest("[data-webui-group-level]");
		assert.equal(alphaGroup?.getAttribute("data-webui-group-level"), alphaFolder);
		assert.equal(alphaRow.closest("[data-coding-level]"), projectLevel, "the row is inside the project's level");
		assert.equal(
			alphaGroup?.parentElement?.style.getPropertyValue("--rail-depth"),
			"2",
			"the folder's list sits one deeper than the project's level",
		);
		const betaRow = elementWith("data-coding-row", beta);
		assert.ok(betaRow, "beta's row in the project");
		assert.equal(betaRow.closest("[data-webui-group-level]")?.getAttribute("data-webui-group-level"), betaFolder);
		// The heading is inside the project's level, on the level's own rows' indent, not in the nested list.
		const alphaHeader = headerOf(alphaFolder);
		assert.ok(alphaHeader, "alpha's heading in the project");
		assert.equal(alphaHeader.closest("[data-coding-level]"), projectLevel);
		assert.equal(alphaHeader.closest("[data-webui-group-level]"), null);
		assert.deepEqual(page.errors, []);
	} finally {
		await removeFolders(folders.root);
	}
});
