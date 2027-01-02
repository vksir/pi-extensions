// The cron jobs panel and the session summary chip in a real browser page on a real Pi (`componentPage`): at a session,
// its Editor adds a job by its interval (the rounding note, its first iteration sent at once) and by an empty schedule
// (15 minutes, the default noted), sees both listed with their schedules in words and deletes one; a Viewer reads the
// session's jobs and is given no form or Delete; at a place that is no session the panel draws nothing; in a zh-Hans
// page the texts and schedules are Chinese; the summary chip shows the job count and its popover lists the jobs and
// opens the side pane. Run with `npm run test:page` (CHROMIUM_BIN names a Chromium it doesn't find by itself).
// roam-test: plugins .
// roam-test: server test/cron-panel.node.ts

import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { SessionSideProvider, type SessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ThingSettingsProps, ViewRoute } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CronJobsPane, CronJobsPanel } from "../pi-cron/cron-jobs-panel.tsx";
import { CronSummary } from "../pi-cron/cron-summary.tsx";

/** Makes a shared session named "Cron" in Team, made by the owner (not the page's person: its maker is Admin of it); its id. */
async function sessionInTeam(page: ComponentPage): Promise<string> {
	return page.things.makeWorkspace({
		workspace: page.team,
		kind: SessionWorkspace.name,
		name: "Cron",
		input: { shared: true },
		by: { kind: "system", as: "owner" },
	});
}

/** Draws the panel at `workspace`, as the kind's Settings part draws it at its place. */
function drawPanel(page: ComponentPage, workspace: string): void {
	const props = { workspace } as unknown as ThingSettingsProps;
	page.render(<CronJobsPanel {...props} />);
}

/** How many jobs the list shows, by its count attribute (`null` when no list is drawn). */
const listed = () => document.querySelector("[data-cron-jobs]")?.getAttribute("data-cron-jobs") ?? null;

/** The list's text. */
const listText = () => document.querySelector("[data-cron-jobs]")?.textContent ?? "";

it("adds a cron job by its interval and by an empty schedule, shows them listed and deletes one", async () => {
	const page = await componentPage({ as: "editor" });
	drawPanel(page, await sessionInTeam(page));
	await waitFor(() => assert.equal(listed(), "0"));

	const schedule = document.querySelector<HTMLInputElement>("[data-cron-add-schedule]");
	const prompt = document.querySelector<HTMLInputElement>("[data-cron-add-prompt]");
	assert.ok(schedule && prompt, "the add form's two fields are drawn");
	await page.user.type(schedule, "90m");
	await page.user.type(prompt, "Check the build.");
	const add = document.querySelector<HTMLElement>("[data-cron-add-submit]");
	assert.ok(add, "the add button is drawn");
	await page.user.click(add);

	// The job is listed — its schedule in words, its expression, its next fire, its first fire sent at once and its
	// prompt — and the form says what the interval's rounding took.
	await waitFor(() => assert.equal(listed(), "1"));
	await waitFor(() => {
			assert.match(listText(), /Every 2 hours/);
			assert.match(listText(), /0 \*\/2 \* \* \*/);
			assert.match(listText(), /next in \d+\w*/);
			assert.match(listText(), /fired 1x/);
			assert.match(listText(), /Repeating/);
		assert.match(listText(), /Check the build\./);
	});
	await waitFor(() =>
		assert.equal(document.querySelector("[data-cron-add-note]")?.textContent ?? "", "Rounded to every 2 hours."),
	);
	assert.ok(document.querySelector("[data-cron-first-run]") !== null, "the form says its first iteration is sent now");
	assert.equal(document.querySelector<HTMLInputElement>("[data-cron-add-schedule]")?.value, "", "the fields cleared");

	// A schedule left empty: 15 minutes, the default noted; the prompt alone is enough to add it.
	await page.user.type(document.querySelector<HTMLInputElement>("[data-cron-add-prompt]")!, "Default.");
	await page.user.click(document.querySelector<HTMLElement>("[data-cron-add-submit]")!);
	await waitFor(() => assert.equal(listed(), "2"));
	await waitFor(() => {
			assert.match(listText(), /Every 15 minutes/);
			assert.match(listText(), /\*\/15 \* \* \* \*/);
			assert.match(listText(), /fired 1x/);
		assert.match(listText(), /Default\./);
	});
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-cron-defaulted]")?.textContent ?? "",
			"No schedule given: every 15 minutes.",
		),
	);

	// Delete removes the job it names.
	const remove = document.querySelector<HTMLElement>("[data-cron-delete]");
	assert.ok(remove, "an Editor is given Delete");
	await page.user.click(remove);
	await waitFor(() => assert.equal(listed(), "1"));
	assert.equal(document.querySelectorAll("[data-cron-delete]").length, 1, "one job left to delete");
});

it("shows the session's cron jobs and add form in its side pane", async () => {
	const page = await componentPage({ as: "editor" });
	const workspace = await sessionInTeam(page);
	const route: ViewRoute<undefined> = { value: undefined, inner: [], go: () => {}, replace: () => {} };
	page.render(
		<CronJobsPane
			conversation={"1" as ConversationKey}
			route={route}
			session={sessionOf(workspace as WorkspaceId)}
		/>,
	);
	await waitFor(() => assert.equal(listed(), "0"));
	assert.ok(document.querySelector("[data-cron-add]"), "the add form is drawn in the side pane");
});

it("draws the cron panel in Chinese in a zh-Hans page", async () => {
	const page = await componentPage({ as: "editor", language: "zh-Hans" });
	drawPanel(page, await sessionInTeam(page));
	await waitFor(() => assert.equal(listed(), "0"));
	await page.screen.findByText("定时任务");
	await page.screen.findByText("本会话还没有定时任务。");
	assert.equal(
		document.querySelector("[data-cron-add-schedule]")?.getAttribute("placeholder"),
		"15m、1h30m 或 0 9 * * 1-5",
	);
	await page.user.type(document.querySelector("[data-cron-add-schedule]") as Element, "90m");
	await page.user.type(document.querySelector("[data-cron-add-prompt]") as Element, "检查构建。");
	await page.user.click(document.querySelector("[data-cron-add-submit]") as Element);
	await waitFor(() => assert.equal(listed(), "1"));
	await waitFor(() => {
		assert.match(listText(), /每 2 小时/);
		assert.match(listText(), /循环/);
		assert.match(listText(), /已触发 1 次/);
		assert.match(listText(), /\d+ (秒|分钟|小时|天).*后/);
		assert.match(listText(), /检查构建。/);
	});
	await waitFor(() =>
		assert.match(document.querySelector("[data-cron-add-note]")?.textContent ?? "", /已取整为每 2 小时/),
	);
});

it("shows the session's cron jobs in the composer summary chip and its popover", async () => {
	const page = await componentPage({ as: "editor" });
	const workspace = (await sessionInTeam(page)) as WorkspaceId;
	const session = sessionOf(workspace);
	let opened = 0;
	const side = {
		area: "test",
		open: () => {
			opened++;
		},
	} as unknown as SessionSide;
	page.render(
		<SessionSideProvider value={side}>
			<CronJobsPane
				conversation={"1" as ConversationKey}
				route={{ value: undefined, inner: [], go: () => {}, replace: () => {} }}
				session={session}
			/>
			<div data-test-dock="" style={{ display: "flex", flexDirection: "column" }}>
				<div data-composer="">
					<div data-test-field="">field</div>
				</div>
				<div data-composer-below="">
					<CronSummary
						focus={() => {}}
						insert={() => {}}
						where={{ workspace, session } as unknown as Parameters<typeof CronSummary>[0]["where"]}
					/>
				</div>
			</div>
		</SessionSideProvider>,
	);
	await waitFor(() => assert.equal(listed(), "0"));
	assert.equal(document.querySelector("[data-cron-summary]"), null, "no chip before any job");
	await page.user.type(document.querySelector("[data-cron-add-prompt]") as Element, "Check build.");
	await page.user.click(document.querySelector("[data-cron-add-submit]") as Element);
	await waitFor(() => assert.equal(listed(), "1"));
	const chip = await page.screen.findByRole("button", { name: /Tasks: 1 job/ });
	assert.ok(chip.hasAttribute("data-cron-summary-chip"));
	const row = document.querySelector<HTMLElement>("[data-composer-below]")!;
	const field = document.querySelector<HTMLElement>("[data-test-field]")!;
	assert.equal(getComputedStyle(row).order, "-1", "the chip row is lifted above the composer");
	assert.ok(row.getBoundingClientRect().top < field.getBoundingClientRect().top, "drawn above the composer");
	await page.user.click(chip);
	await waitFor(() => assert.ok(document.querySelector("[data-cron-summary-list]")));
	assert.match(document.querySelector("[data-cron-summary-list]")?.textContent ?? "", /Check build\./);
	await page.user.click(document.querySelector("[data-cron-summary-open]") as Element);
	assert.equal(opened, 1, "Manage opens the Cron jobs side pane");

	// With the subagents' summary bar present, the chip sits in that bar beside the subagents chip (one row).
	const dock = document.querySelector<HTMLElement>("[data-test-dock]")!;
	const bar = document.createElement("div");
	bar.setAttribute("data-subagents-bar", "");
	bar.style.cssText = "display:flex;align-items:center;gap:4px";
	const subagents = document.createElement("span");
	subagents.textContent = "Subagents · 1";
	bar.append(subagents);
	dock.insertBefore(bar, dock.firstChild);
	await waitFor(() => assert.ok(bar.querySelector("[data-cron-summary]"), "the chip portals into the subagents bar"));
	const inline = bar.querySelector<HTMLElement>("[data-cron-summary]")!;
	assert.equal(Math.round(inline.getBoundingClientRect().top), Math.round(subagents.getBoundingClientRect().top));
	assert.ok(inline.getBoundingClientRect().left > subagents.getBoundingClientRect().left, "side by side, right of it");
	// Without the subagents bar any more, the chip returns to its own row above the composer.
	bar.remove();
	await waitFor(() => assert.ok(document.querySelector("[data-composer-below] [data-cron-summary]")));
});

it("shows a Viewer of the session its jobs and gives no form or Delete", async () => {
	const page = await componentPage({ as: "viewer" });
	drawPanel(page, await sessionInTeam(page));
	await waitFor(() => assert.equal(listed(), "0"));
	assert.equal(document.querySelector("[data-cron-add]"), null, "a Viewer is given no add form");
	assert.equal(document.querySelector("[data-cron-delete]"), null, "a Viewer is given no Delete");
	assert.match(listText(), /No cron jobs in this session\./);
});

it("draws nothing at a place that is no session", async () => {
	const page = await componentPage({ as: "editor" });
	drawPanel(page, page.team);
	await page.loaded();
	assert.equal(listed(), null, "no jobs list at a place");
	assert.equal(document.querySelector("[data-cron-add]"), null, "no add form at a place");
});
