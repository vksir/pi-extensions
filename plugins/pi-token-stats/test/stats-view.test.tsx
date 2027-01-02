// The token stats app and its entries in a real page: KPI dashboard, chart/table, custom ranges and windows,
// Chinese labels, composer footer rate, and the coding rail button.
// roam-test: server test/stats-view.node.ts

import assert from "node:assert/strict";
import { it } from "node:test";
import { Composer } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { TokenStatsRailButton } from "../rail-button.tsx";
import { TokenRateFooter } from "../rate-footer.tsx";
import { TokenStatsAppView } from "../stats-view.tsx";

function setInput(selector: string, value: string): void {
	const input = document.querySelector<HTMLInputElement>(selector);
	assert.ok(input, `input ${selector}`);
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	assert.ok(setter);
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
}

function todayText(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

it("shows the usage dashboard with KPI cards, chart, controls and model table", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(<TokenStatsAppView />);
	await page.screen.findAllByText("demo/model-1");

	const kpi = (name: string) => document.querySelector(`[data-token-stats-kpi="${name}"]`)?.textContent ?? "";
	assert.match(kpi("input"), /1\.0k/);
	assert.match(kpi("output"), /Total output50Model responses/);
	assert.match(kpi("cacheHit"), /89\.11%/);
	assert.match(kpi("cost"), /\$0\.120/);
	assert.match(kpi("requests"), /1/);

	const chart = document.querySelector("[data-token-stats-chart]");
	assert.equal(chart?.getAttribute("data-metric"), "input");
	assert.ok(document.querySelector("[data-token-stats-legend]")?.textContent?.includes("Cache read"));
	assert.ok(document.querySelector('[data-token-stats-segment="cacheRead"]'));
	assert.ok(document.querySelector("[data-token-stats-total]"));

	// Metric toggle updates the chart and legend.
	await page.user.click(document.querySelector('[data-token-stats-metric="output"]') as HTMLElement);
	await waitFor(() =>
		assert.equal(document.querySelector("[data-token-stats-chart]")?.getAttribute("data-metric"), "output"),
	);
	assert.ok(document.querySelector("[data-token-stats-legend]")?.textContent?.includes("Output"));

	// Presets and rate windows highlight and re-query.
	await page.user.click(document.querySelector('[data-token-stats-range="0"]') as HTMLElement);
	await waitFor(() =>
		assert.ok(document.querySelector('[data-token-stats-range="0"]')?.getAttribute("aria-pressed") === "true"),
	);
	await page.user.click(document.querySelector('[data-token-stats-window="7d"]') as HTMLElement);
	await waitFor(() =>
		assert.ok(document.querySelector('[data-token-stats-window="7d"]')?.getAttribute("aria-pressed") === "true"),
	);
	await page.screen.findByText("Window: 7d");
});

it("filters usage by custom dates, rejects invalid ranges and updates the chart/table", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(<TokenStatsAppView />);
	await page.screen.findAllByText("demo/model-1");

	// Range with no data.
	setInput("[data-token-stats-from]", "2000-01-01");
	setInput("[data-token-stats-to]", "2000-01-02");
	await page.user.click(document.querySelector("[data-token-stats-apply-range]") as HTMLElement);
	await page.screen.findByText("No model usage in this range.");
	assert.match(document.querySelector("[data-token-stats-range-summary]")?.textContent ?? "", /2000-01-01/);

	// Inclusive single day today shows the seeded row again.
	const today = todayText();
	setInput("[data-token-stats-from]", today);
	setInput("[data-token-stats-to]", today);
	await page.user.click(document.querySelector("[data-token-stats-apply-range]") as HTMLElement);
	await waitFor(() =>
		assert.match(document.querySelector("[data-token-stats-range-summary]")?.textContent ?? "", new RegExp(today)),
	);
	assert.match(document.querySelector("[data-token-stats-models]")?.textContent ?? "", /demo\/model-1/);

	// Start after end: clear error, no crash, previous report stays.
	setInput("[data-token-stats-from]", "2099-01-02");
	setInput("[data-token-stats-to]", "2000-01-01");
	await page.user.click(document.querySelector("[data-token-stats-apply-range]") as HTMLElement);
	await page.screen.findByText("The start date must not be after the end date.");
	assert.ok(document.querySelector("[data-token-stats-range-error]"));
	assert.match(document.querySelector("[data-token-stats-range-summary]")?.textContent ?? "", new RegExp(today));
	assert.match(document.querySelector("[data-token-stats-models]")?.textContent ?? "", /demo\/model-1/);
});

it("supports a custom rate window and rejects an invalid one", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(<TokenStatsAppView />);
	await page.screen.findByText("25t/s");

	setInput("[data-token-stats-window-input]", "1h30m");
	await page.user.click(document.querySelector("[data-token-stats-apply-window]") as HTMLElement);
	await page.screen.findByText("Window: 1h30m");
	await page.screen.findByText("25t/s");

	setInput("[data-token-stats-window-input]", "7x");
	await page.user.click(document.querySelector("[data-token-stats-apply-window]") as HTMLElement);
	await page.screen.findByText("Enter a valid window: e.g. 30m, 1h30m, 3d, or all.");
	assert.ok(document.querySelector("[data-token-stats-window-error]"));
	// Previous window result stays.
	await page.screen.findByText("Window: 1h30m");
});

it("shows Chinese labels for the rail button and the whole page", async () => {
	const page = await componentPage({ as: "owner", language: "zh-Hans" });
	page.render(
		<>
			<TokenStatsRailButton />
			<TokenStatsAppView />
		</>,
	);
	await page.screen.findAllByText("demo/model-1");
	await page.screen.findByRole("button", { name: "Token 用量" });
	assert.equal(document.querySelector("[data-token-stats-title]")?.textContent, "Token 用量");
	assert.equal(document.querySelector("[data-token-stats-refresh]")?.textContent?.trim(), "刷新");
	assert.equal(document.querySelector('[data-token-stats-range="7"]')?.textContent?.trim(), "近 7 天");
	assert.equal(document.querySelector('[data-token-stats-range="30"]')?.textContent?.trim(), "近 30 天");
	assert.equal(document.querySelector('[data-token-stats-range="0"]')?.textContent?.trim(), "全部");
	assert.equal(document.querySelector("[data-token-stats-apply-range]")?.textContent?.trim(), "应用");
	assert.equal(document.querySelector("[data-token-stats-from]")?.getAttribute("aria-label"), "开始日期");
	assert.equal(document.querySelector("[data-token-stats-to]")?.getAttribute("aria-label"), "结束日期");
	const kpi = (name: string) => document.querySelector(`[data-token-stats-kpi="${name}"]`)?.textContent ?? "";
	assert.match(kpi("input"), /总输入/);
	assert.match(kpi("output"), /总输出/);
	assert.match(kpi("cacheHit"), /缓存命中率/);
	assert.match(kpi("cost"), /总费用/);
	assert.match(kpi("requests"), /请求数/);
	await page.screen.findByText("按天用量");
	await page.screen.findByText("按模型");
	await page.screen.findByRole("heading", { name: "速率" });
	await page.screen.findByText("平均速率");
	await page.screen.findByText("响应数");
	assert.equal(document.querySelector("[data-token-stats-window-input]")?.getAttribute("aria-label"), "自定义时间窗");
	assert.match(document.querySelector("[data-token-stats-models]")?.textContent ?? "", /模型/);
});

it("shows the session's latest output rate in the composer footer", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(
		<TokenRateFooter where={{ workspace: page.pi, session: "s1" as SessionId }} insert={() => {}} focus={() => {}} />,
	);
	const rate = await page.screen.findByText("25t/s");
	assert.equal(rate.getAttribute("data-token-stats-rate"), "");
});

it("renders nothing in the composer footer without a timed sample", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(
		<TokenRateFooter
			where={{ workspace: page.pi, session: "missing" as SessionId }}
			insert={() => {}}
			focus={() => {}}
		/>,
	);
	await page.loaded();
	assert.ok(document.querySelector("[data-token-stats-rate]") === null, "no rate shown");
});

it("hides the footer rate in a narrow composer container and shows it again when wide", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(
		<div data-test-composer="" style={{ containerType: "inline-size", width: "360px" }}>
			<Composer.Footer data-composer-footer="">
				<span style={{ display: "contents" }}>
					<TokenRateFooter
						where={{ workspace: page.pi, session: "s1" as SessionId }}
						insert={() => {}}
						focus={() => {}}
					/>
				</span>
			</Composer.Footer>
		</div>,
	);
	await page.screen.findByText("25t/s");
	const rate = document.querySelector<HTMLElement>("[data-token-stats-rate]");
	assert.ok(rate, "the rate is drawn");
	assert.equal(getComputedStyle(rate).display, "none", "hidden at 360px (<= 40rem)");
	const box = document.querySelector<HTMLElement>("[data-test-composer]")!;
	box.style.width = "800px";
	await waitFor(() => assert.notEqual(getComputedStyle(rate).display, "none", "shown in a wide composer"));
});

it("opens the Token stats app from the coding rail button", async () => {
	const page = await componentPage({ as: "owner" });
	page.render(<TokenStatsRailButton />);
	const button = await page.screen.findByRole("button", { name: "Token usage" });
	await page.user.click(button);
	await waitFor(() =>
		assert.ok(
			page.moves.some((move) => move.kind === "push" && move.to.includes("app=vksir.token-stats.app")),
			"moved to the Token stats app",
		),
	);
});
