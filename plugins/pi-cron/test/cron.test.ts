// The cron calculations, pure: expressions, next runs, intervals, human schedules and the fired prompt's framing. Ported
// from the pi extension's tests (extensions/lib/cron/).

import assert from "node:assert/strict";
import { it } from "node:test";
import { truncate } from "../../lib/text.ts";
import {
	cronToHuman,
	cronToHumanFor,
	cronToHumanZh,
	DEFAULT_INTERVAL_LABEL,
	DEFAULT_INTERVAL_MS,
	expandField,
	framePrompt,
	intervalToCron,
	nextCronRun,
	nextFireAt,
	oneShotCron,
	panelSchedule,
	parseCron,
	parseInterval,
	relative,
	relativeFor,
	relativeZh,
	unframePrompt,
} from "../cron.ts";

it("parses 5-field expressions and refuses anything else", () => {
	assert.ok(parseCron("*/5 * * * *"));
	assert.ok(parseCron("0 9 * * 1-5"));
	assert.ok(parseCron("0,30 8-18/2 1 1,6 0,7"));
	for (const bad of [
		"",
		"* * * *",
		"* * * * * *",
		"60 * * * *",
		"* 24 * * *",
		"* * 32 * *",
		"* * * 13 *",
		"* * * * 8",
		"*/0 * * * *",
		"1-0 * * * *",
		"a * * * *",
	]) {
		assert.equal(parseCron(bad), null, bad);
	}
	// A day of week of 7 is Sunday.
	assert.deepEqual(expandField("7", 0, 6), [0]);
	assert.deepEqual(expandField("1-5", 0, 6), [1, 2, 3, 4, 5]);
});

it("finds the next matching time strictly after a moment, in local time", () => {
	const at = (expr: string, from: Date) => nextCronRun(parseCron(expr)!, from)?.getTime();
	assert.equal(at("*/5 * * * *", new Date(2024, 0, 1, 10, 2, 30)), new Date(2024, 0, 1, 10, 5).getTime());
	assert.equal(at("0 9 * * *", new Date(2024, 0, 1, 9, 0, 0)), new Date(2024, 0, 2, 9, 0).getTime());
	assert.equal(at("0 0 1 1 *", new Date(2024, 5, 1)), new Date(2025, 0, 1).getTime());
	// Day of month and day of week both restricted: either matches (the earlier one wins).
	assert.equal(at("0 9 1 * 1", new Date(2024, 0, 2, 10, 0)), new Date(2024, 0, 8, 9, 0).getTime());
	// Nothing in the next year: 31 February never comes.
	assert.equal(at("0 0 31 2 *", new Date(2024, 0, 1)), undefined);
	assert.equal(nextFireAt("0 0 31 2 *", Date.now()), null);
	assert.equal(nextFireAt("bad", Date.now()), null);
});

it("reads intervals and converts them to cron, reporting rounding", () => {
	assert.equal(parseInterval("15m"), 15 * 60_000);
	assert.equal(parseInterval("1h30m"), 90 * 60_000);
	assert.equal(parseInterval("2d"), 2 * 86_400_000);
	assert.equal(parseInterval("30s"), 30_000);
	for (const bad of ["", "m", "0m", "1x", "1h 30m", "h1"]) assert.equal(parseInterval(bad), null, bad);

	assert.deepEqual(intervalToCron(30_000), { cron: "*/1 * * * *", note: { kind: "minute-minimum" } });
	assert.deepEqual(intervalToCron(15 * 60_000), { cron: "*/15 * * * *" });
	assert.deepEqual(intervalToCron(59 * 60_000), { cron: "*/59 * * * *" });
	assert.deepEqual(intervalToCron(90 * 60_000), { cron: "0 */2 * * *", note: { kind: "rounded-hours", hours: 2 } });
	assert.deepEqual(intervalToCron(24 * 3_600_000), { cron: "0 0 */1 * *" });
	assert.deepEqual(intervalToCron(36 * 3_600_000), { cron: "0 0 */2 * *", note: { kind: "rounded-days", days: 2 } });
	assert.deepEqual(intervalToCron(90 * 86_400_000), {
		cron: "0 0 1 */3 *",
		note: { kind: "rounded-months", months: 3 },
	});
});

it("turns a one-shot interval into the one moment it lands on", () => {
	const from = new Date(2024, 0, 1, 10, 0, 30);
	const shot = oneShotCron(30_000, from);
	assert.equal(shot.cron, "1 10 1 1 *");
	assert.equal(shot.at.getTime(), new Date(2024, 0, 1, 10, 1, 0).getTime());
	// The moment is always after its start.
	const same = oneShotCron(1, new Date(2024, 0, 1, 10, 0, 59));
	assert.ok(same.at.getTime() > new Date(2024, 0, 1, 10, 0, 59).getTime());
});

it("puts common schedules in words and leaves the rest as written", () => {
	assert.equal(cronToHuman("* * * * *"), "Every minute");
	assert.equal(cronToHuman("*/1 * * * *"), "Every minute");
	assert.equal(cronToHuman("*/5 * * * *"), "Every 5 minutes");
	assert.equal(cronToHuman("0 * * * *"), "Every hour");
	assert.equal(cronToHuman("15 * * * *"), "Every hour at :15");
	assert.equal(cronToHuman("0 */2 * * *"), "Every 2 hours");
	assert.equal(cronToHuman("15 */2 * * *"), "Every 2 hours at :15");
	assert.equal(cronToHuman("0 0 */1 * *"), "Every day at 12:00 AM");
	assert.equal(cronToHuman("0 0 */3 * *"), "Every 3 days at 12:00 AM");
	assert.equal(cronToHuman("0 9 * * 1-5"), "Weekdays at 9:00 AM");
	assert.equal(cronToHuman("0 9 * * 1"), "Every Monday at 9:00 AM");
	assert.equal(cronToHuman("23 6 19 9 *"), "On Sep 19 at 6:23 AM");
	assert.equal(cronToHuman("1,2 3 4 5 6"), "1,2 3 4 5 6");
});

it("puts schedules and durations in Chinese for a zh-Hans page, English otherwise", () => {
	assert.equal(cronToHumanZh("* * * * *"), "每分钟");
	assert.equal(cronToHumanZh("*/5 * * * *"), "每 5 分钟");
	assert.equal(cronToHumanZh("0 */2 * * *"), "每 2 小时");
	assert.equal(cronToHumanZh("0 9 * * 1-5"), "工作日 09:00");
	assert.equal(cronToHumanZh("23 6 19 9 *"), "9 月 19 日 06:23");
	assert.equal(cronToHumanZh("1,2 3 4 5 6"), "1,2 3 4 5 6");
	assert.equal(cronToHumanFor("*/5 * * * *", "zh-Hans"), "每 5 分钟");
	assert.equal(cronToHumanFor("*/5 * * * *", "en"), "Every 5 minutes");
	assert.equal(cronToHumanFor("*/5 * * * *", undefined), "Every 5 minutes");
	assert.equal(relativeZh(90_000), "2 分钟");
	assert.equal(relativeZh(90 * 60_000), "1 小时 30 分钟");
	assert.equal(relativeFor(90_000, "zh-Hans"), "2 分钟");
	assert.equal(relativeFor(90_000, "en"), "2m");
});

it("frames a fired job's prompt for the model and strips the frame again", () => {
	const recurring = framePrompt({
		id: "ab12cd34",
		cron: "*/5 * * * *",
		prompt: "Check the build.",
		recurring: true,
		fireCount: 3,
	});
	assert.match(recurring, /^\[cron-job ab12cd34 · \*\/5 \* \* \* \* · fire 3\] /);
	assert.match(recurring, /Delivered by a scheduled cron job\./);
	// The cancel condition anchors on the prompt's stated completion condition; no "Run the prompt below".
	assert.match(recurring, /Cancel this job only when the prompt's stated completion condition is met\./);
	assert.ok(!recurring.includes("Run the prompt below"));
	assert.match(recurring, /\n\nCheck the build\.$/);
	assert.equal(unframePrompt(recurring), "Check the build.");

	const once = framePrompt({
		id: "ab12cd34",
		cron: "23 6 19 9 *",
		prompt: "Ping once.",
		recurring: false,
		fireCount: 1,
	});
	assert.match(once, /Run the prompt below\.$/m);
	assert.ok(!once.includes("Cancel this job"));
	assert.ok(!once.includes("removed"));
	assert.equal(unframePrompt(once), "Ping once.");
	assert.equal(unframePrompt("plain text"), "plain text");
});

it("resolves the panel's schedule: empty is the default 15m, intervals either form, an expression as written", () => {
	const now = new Date(2024, 0, 1, 10, 0, 30).getTime();
	assert.equal(DEFAULT_INTERVAL_LABEL, "15m");
	assert.equal(DEFAULT_INTERVAL_MS, 900_000);
	assert.deepEqual(panelSchedule("", true, now), { kind: "ok", cron: "*/15 * * * *", defaulted: true });
	assert.deepEqual(panelSchedule("  ", false, now), { kind: "ok", cron: "15 10 1 1 *", defaulted: true });
	assert.deepEqual(panelSchedule("90m", true, now), {
		kind: "ok",
		cron: "0 */2 * * *",
		note: { kind: "rounded-hours", hours: 2 },
		defaulted: false,
	});
	assert.deepEqual(panelSchedule("30s", true, now), {
		kind: "ok",
		cron: "*/1 * * * *",
		note: { kind: "minute-minimum" },
		defaulted: false,
	});
	assert.deepEqual(panelSchedule("15m", false, now), { kind: "ok", cron: "15 10 1 1 *", defaulted: false });
	assert.deepEqual(panelSchedule("0 9 * * 1-5", true, now), { kind: "ok", cron: "0 9 * * 1-5", defaulted: false });
	assert.deepEqual(panelSchedule("every day", true, now), { kind: "invalid", text: "every day" });
	assert.deepEqual(panelSchedule("0 0 31 2 *", true, now), { kind: "never", cron: "0 0 31 2 *" });
});

it("cuts a prompt to one preview line", () => {
	assert.equal(truncate("  Check the\n  build. ", 80), "Check the build.");
	assert.equal(truncate("abcdefghijkl", 5), "abcd…");
	assert.equal(truncate("abcde", 5), "abcde");
});

it("reads durations compactly", () => {
	assert.equal(relative(0), "0s");
	assert.equal(relative(-5), "0s");
	assert.equal(relative(5_000), "5s");
	assert.equal(relative(90_000), "2m");
	assert.equal(relative(3_600_000), "1h");
	assert.equal(relative(90 * 60_000), "1h30m");
	assert.equal(relative(86_400_000), "1d");
	assert.equal(relative(25 * 3_600_000), "1d1h");
});
