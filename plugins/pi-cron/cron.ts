import { piCronPrompt } from "../prompt/pi-cron.ts";

// Cron expressions, intervals, human-readable schedules and the framing of a fired job's prompt: pure calculations,
// ported from the pi extension `extensions/lib/cron/` (schedule.ts, presentation.ts) and shared by the server, the worker
// and the page. Nothing here reads state, timers or the host.

// ─── cron expressions ───

/** Each field's range: minute, hour, day of month, month, day of week (0 = Sunday; 7 is read as Sunday too). */
const FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 6],
];

/** A parsed 5-field cron expression: the values each field matches. */
export interface CronFields {
	minute: number[];
	hour: number[];
	dayOfMonth: number[];
	month: number[];
	dayOfWeek: number[];
}

/** Expands one field: `*`, a step after `*` or a range (asterisk, slash, number), `N`, `N-M` and comma lists. `null` when it is not one. */
export function expandField(field: string, min: number, max: number): number[] | null {
	const isDow = min === 0 && max === 6;
	const limit = isDow ? 7 : max;
	const out = new Set<number>();

	for (const part of field.split(",")) {
		if (part === "") return null;

		const star = part.match(/^\*(?:\/(\d+))?$/);
		if (star) {
			const step = star[1] ? Number(star[1]) : 1;
			if (step < 1) return null;
			for (let i = min; i <= max; i += step) out.add(i);
			continue;
		}

		const range = part.match(/^(\d+)-(\d+)(?:\/(\d+))?$/);
		if (range) {
			const lo = Number(range[1]);
			const hi = Number(range[2]);
			const step = range[3] ? Number(range[3]) : 1;
			if (step < 1 || lo > hi || lo < min || hi > limit) return null;
			for (let i = lo; i <= hi; i += step) out.add(isDow && i === 7 ? 0 : i);
			continue;
		}

		const single = part.match(/^\d+$/);
		if (single) {
			let n = Number(part);
			if (isDow && n === 7) n = 0;
			if (n < min || n > max) return null;
			out.add(n);
			continue;
		}

		return null;
	}

	return out.size === 0 ? null : [...out].sort((a, b) => a - b);
}

/** Parses a 5-field cron expression; `null` when it is not one. */
export function parseCron(expr: string): CronFields | null {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) return null;

	const expanded: number[][] = [];
	for (let i = 0; i < 5; i++) {
		const [min, max] = FIELD_RANGES[i]!;
		const values = expandField(parts[i]!, min, max);
		if (!values) return null;
		expanded.push(values);
	}

	return {
		minute: expanded[0]!,
		hour: expanded[1]!,
		dayOfMonth: expanded[2]!,
		month: expanded[3]!,
		dayOfWeek: expanded[4]!,
	};
}

/**
 * The first matching time strictly after `from`, read in local time. Standard cron semantics: when both day of month
 * and day of week are restricted (neither is the whole range) either matches. Advances minute by minute, pruning by
 * month, day and hour; `null` when nothing matches within 366 days.
 */
export function nextCronRun(fields: CronFields, from: Date): Date | null {
	const minutes = new Set(fields.minute);
	const hours = new Set(fields.hour);
	const days = new Set(fields.dayOfMonth);
	const months = new Set(fields.month);
	const dows = new Set(fields.dayOfWeek);

	const domWild = fields.dayOfMonth.length === 31;
	const dowWild = fields.dayOfWeek.length === 7;

	const t = new Date(from.getTime());
	t.setSeconds(0, 0);
	t.setMinutes(t.getMinutes() + 1);

	const maxIter = 366 * 24 * 60;
	for (let i = 0; i < maxIter; i++) {
		if (!months.has(t.getMonth() + 1)) {
			t.setMonth(t.getMonth() + 1, 1);
			t.setHours(0, 0, 0, 0);
			continue;
		}

		const dayMatches = domWild
			? dowWild || dows.has(t.getDay())
			: dowWild
				? days.has(t.getDate())
				: days.has(t.getDate()) || dows.has(t.getDay());
		if (!dayMatches) {
			t.setDate(t.getDate() + 1);
			t.setHours(0, 0, 0, 0);
			continue;
		}

		if (!hours.has(t.getHours())) {
			t.setHours(t.getHours() + 1, 0, 0, 0);
			continue;
		}

		if (!minutes.has(t.getMinutes())) {
			t.setMinutes(t.getMinutes() + 1);
			continue;
		}

		return t;
	}

	return null;
}

/** The next fire time of `cron` after `from`, in epoch milliseconds; `null` for an invalid or never-matching one. */
export function nextFireAt(cron: string, from: number): number | null {
	const fields = parseCron(cron);
	if (!fields) return null;
	return nextCronRun(fields, new Date(from))?.getTime() ?? null;
}

// ─── intervals → cron ───

const MINUTE_MS = 60_000;
const UNIT_MS: Record<string, number> = { s: 1_000, m: MINUTE_MS, h: 3_600_000, d: 86_400_000 };

/** The interval a schedule left empty means: 15 minutes (the pi extension's `/cron <prompt>` default). */
export const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;

/** The default interval in words: `15m`. */
export const DEFAULT_INTERVAL_LABEL = "15m";

/** Parses `5m` / `2h` / `1d` / `30s` / a compound `1h30m` to milliseconds; `null` when it is not one. */
export function parseInterval(text: string): number | null {
	const flat = text.trim().toLowerCase();
	if (!/^(?:\d+[smhd])+$/.test(flat)) return null;
	let ms = 0;
	for (const part of flat.matchAll(/(\d+)([smhd])/g)) {
		ms += Number(part[1]) * UNIT_MS[part[2]!]!;
	}
	return ms > 0 ? ms : null;
}

/**
 * Why an interval's cron expression is not exact: cron's smallest step is a minute, and an interval that no clean
 * granularity expresses is rounded to the nearest one. Texts for people come from the message catalog, by `kind`.
 */
export type CronNote =
	| { readonly kind: "minute-minimum" }
	| { readonly kind: "rounded-hours"; readonly hours: number }
	| { readonly kind: "rounded-days"; readonly days: number }
	| { readonly kind: "rounded-months"; readonly months: number };

/** An interval's cron expression, and what rounding it took. */
export interface CronConversion {
	readonly cron: string;
	readonly note?: CronNote;
}

/**
 * An interval's repeating cron expression. Seconds round up to a minute; an interval no clean granularity expresses is
 * rounded to the nearest one, reported in `note`.
 */
export function intervalToCron(ms: number): CronConversion {
	const minutes = Math.max(1, Math.ceil(ms / MINUTE_MS));
	if (minutes <= 59) {
		return {
			cron: `*/${minutes} * * * *`,
			...(minutes * MINUTE_MS !== ms ? { note: { kind: "minute-minimum" } as const } : {}),
		};
	}

	const hours = minutes / 60;
	if (hours < 24) {
		const h = Math.max(1, Math.round(hours));
		return {
			cron: `0 */${h} * * *`,
			...(h * 60 !== minutes ? { note: { kind: "rounded-hours", hours: h } as const } : {}),
		};
	}

	const days = hours / 24;
	if (days <= 31) {
		const d = Math.max(1, Math.round(days));
		return {
			cron: `0 0 */${d} * *`,
			...(d * 24 !== hours ? { note: { kind: "rounded-days", days: d } as const } : {}),
		};
	}

	const months = Math.max(1, Math.round(days / 30));
	return { cron: `0 0 1 */${months} *`, note: { kind: "rounded-months", months } };
}

/** One-shot: the time an interval from `from` lands on, as a one-shot cron expression (local time). */
export function oneShotCron(ms: number, from: Date): { cron: string; at: Date } {
	const at = new Date(from.getTime() + ms);
	at.setSeconds(0, 0);
	if (at.getTime() <= from.getTime()) at.setMinutes(at.getMinutes() + 1);
	return { cron: `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`, at };
}

/**
 * What the panel's schedule text makes (the pi extension's `/cron` command parsing): empty means the default 15m
 * interval; an interval (`15m`, `1h30m`) becomes its repeating expression or, for a one-shot, the one moment it lands
 * on; else the text is a 5-field expression as written. `invalid`: neither form; `never`: a valid expression that
 * matches no time in the next year.
 */
export type PanelSchedule =
	| { readonly kind: "ok"; readonly cron: string; readonly note?: CronNote; readonly defaulted: boolean }
	| { readonly kind: "invalid"; readonly text: string }
	| { readonly kind: "never"; readonly cron: string };

/** Resolves the panel's schedule text for a repeating job or a one-shot (see `PanelSchedule`). */
export function panelSchedule(schedule: string, recurring: boolean, now: number): PanelSchedule {
	const text = schedule.trim();
	if (text === "") {
		if (!recurring)
			return { kind: "ok", cron: oneShotCron(DEFAULT_INTERVAL_MS, new Date(now)).cron, defaulted: true };
		return { kind: "ok", cron: intervalToCron(DEFAULT_INTERVAL_MS).cron, defaulted: true };
	}
	const interval = parseInterval(text);
	if (interval !== null) {
		if (!recurring) return { kind: "ok", cron: oneShotCron(interval, new Date(now)).cron, defaulted: false };
		const { cron, note } = intervalToCron(interval);
		return note === undefined ? { kind: "ok", cron, defaulted: false } : { kind: "ok", cron, note, defaulted: false };
	}
	const expr = text.replace(/\s+/g, " ");
	const fields = parseCron(expr);
	if (fields === null) return { kind: "invalid", text };
	if (nextCronRun(fields, new Date(now)) === null) return { kind: "never", cron: expr };
	return { kind: "ok", cron: expr, defaulted: false };
}

/** A prompt cut to one line of at most `max` characters, an ellipsis ending what is cut off. */
// ─── human-readable schedules (English: the model's tool results and the English page) ───

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function formatClock(minute: number, hour: number): string {
	// A fixed 1 January, clear of daylight-saving changes.
	return new Date(2000, 0, 1, hour, minute).toLocaleTimeString("en-US", {
		hour: "numeric",
		minute: "2-digit",
	});
}

// ─── human-readable schedules (Chinese: the page in a zh-Hans language) ───

function formatClockZh(minute: number, hour: number): string {
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const DAY_NAMES_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** A cron expression in Chinese words; common shapes only, any other expression is answered as written. */
export function cronToHumanZh(expr: string): string {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) return expr;
	const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];

	if (minute === "*" && hour === "*" && dom === "*" && month === "*" && dow === "*") return "每分钟";

	const everyMin = minute.match(/^\*\/(\d+)$/);
	if (everyMin && hour === "*" && dom === "*" && month === "*" && dow === "*") {
		const n = Number(everyMin[1]);
		return n === 1 ? "每分钟" : `每 ${n} 分钟`;
	}

	if (/^\d+$/.test(minute) && hour === "*" && dom === "*" && month === "*" && dow === "*") {
		const m = Number(minute);
		return m === 0 ? "每小时" : `每小时的第 ${m} 分`;
	}

	const everyHour = hour.match(/^\*\/(\d+)$/);
	if (/^\d+$/.test(minute) && everyHour && dom === "*" && month === "*" && dow === "*") {
		const h = Number(everyHour[1]);
		const m = Number(minute);
		const base = h === 1 ? "每小时" : `每 ${h} 小时`;
		return m === 0 ? base : `${base}的第 ${m} 分`;
	}

	const everyDayZh = dom.match(/^\*\/(\d+)$/);
	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && everyDayZh && month === "*" && dow === "*") {
		const n = Number(everyDayZh[1]);
		const time = formatClockZh(Number(minute), Number(hour));
		return n === 1 ? `每天 ${time}` : `每 ${n} 天 ${time}`;
	}

	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && /^\d+$/.test(month) && dow === "*") {
		return `${Number(month)} 月 ${Number(dom)} 日 ${formatClockZh(Number(minute), Number(hour))}`;
	}

	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === "*" && month === "*") {
		const time = formatClockZh(Number(minute), Number(hour));
		if (dow === "*") return `每天 ${time}`;
		if (dow === "1-5") return `工作日 ${time}`;
		if (/^\d$/.test(dow)) {
			const name = DAY_NAMES_ZH[Number(dow) % 7];
			if (name) return `${name} ${time}`;
		}
	}

	return expr;
}

/** A cron expression in words; common shapes only, any other expression is answered as written. */
export function cronToHuman(expr: string): string {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) return expr;
	const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];

	const everyMin = minute.match(/^\*\/(\d+)$/);
	if (minute === "*" && hour === "*" && dom === "*" && month === "*" && dow === "*") return "Every minute";
	if (everyMin && hour === "*" && dom === "*" && month === "*" && dow === "*") {
		const n = Number(everyMin[1]);
		return n === 1 ? "Every minute" : `Every ${n} minutes`;
	}

	if (/^\d+$/.test(minute) && hour === "*" && dom === "*" && month === "*" && dow === "*") {
		const m = Number(minute);
		return m === 0 ? "Every hour" : `Every hour at :${String(m).padStart(2, "0")}`;
	}

	const everyHour = hour.match(/^\*\/(\d+)$/);
	if (/^\d+$/.test(minute) && everyHour && dom === "*" && month === "*" && dow === "*") {
		const n = Number(everyHour[1]);
		const m = Number(minute);
		const suffix = m === 0 ? "" : ` at :${String(m).padStart(2, "0")}`;
		return n === 1 ? `Every hour${suffix}` : `Every ${n} hours${suffix}`;
	}

	// Every N days (a stepped day of month; not a concrete date, below).
	const everyDayEn = dom.match(/^\*\/(\d+)$/);
	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && everyDayEn && month === "*" && dow === "*") {
		const n = Number(everyDayEn[1]);
		const time = formatClock(Number(minute), Number(hour));
		return n === 1 ? `Every day at ${time}` : `Every ${n} days at ${time}`;
	}

	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && /^\d+$/.test(month) && dow === "*") {
		const date = new Date(2000, Number(month) - 1, Number(dom));
		const label = date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
		return `On ${label} at ${formatClock(Number(minute), Number(hour))}`;
	}

	if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === "*" && month === "*") {
		const m = Number(minute);
		const h = Number(hour);
		if (dow === "*") return `Every day at ${formatClock(m, h)}`;
		if (dow === "1-5") return `Weekdays at ${formatClock(m, h)}`;
		if (/^\d$/.test(dow)) {
			const name = DAY_NAMES[Number(dow) % 7];
			if (name) return `Every ${name} at ${formatClock(m, h)}`;
		}
	}

	return expr;
}

/** A compact English duration ("45s", "15m", "2h30m", "3d"), for list rows and the page. */
export function relative(ms: number): string {
	if (ms <= 0) return "0s";
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m`;
	const h = Math.floor(m / 60);
	const rm = m % 60;
	if (h < 24) return rm ? `${h}h${rm}m` : `${h}h`;
	const d = Math.floor(h / 24);
	const rh = h % 24;
	return rh ? `${d}d${rh}h` : `${d}d`;
}

/** The same duration in Chinese, for the page in a zh-Hans language. */
export function relativeZh(ms: number): string {
	if (ms <= 0) return "0 秒";
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s} 秒`;
	const m = Math.round(s / 60);
	if (m < 60) return `${m} 分钟`;
	const h = Math.floor(m / 60);
	const rm = m % 60;
	if (h < 24) return rm ? `${h} 小时 ${rm} 分钟` : `${h} 小时`;
	const d = Math.floor(h / 24);
	const rh = h % 24;
	return rh ? `${d} 天 ${rh} 小时` : `${d} 天`;
}

/** Whether a page locale asks for Chinese. */
export function isChinese(locale: string | undefined): boolean {
	return locale?.toLowerCase().startsWith("zh") ?? false;
}

/** The schedule in words in the page's language (English otherwise). */
export function cronToHumanFor(expr: string, locale: string | undefined): string {
	return isChinese(locale) ? cronToHumanZh(expr) : cronToHuman(expr);
}

/** The duration in the page's language (English otherwise). */
export function relativeFor(ms: number, locale: string | undefined): string {
	return isChinese(locale) ? relativeZh(ms) : relative(ms);
}

// ─── the fired prompt's framing ───

/** What framing a fired job's prompt reads of the job. */
export interface CronPromptJob {
	readonly id: string;
	readonly cron: string;
	readonly prompt: string;
	readonly recurring: boolean;
	readonly fireCount: number;
}

/**
 * The minimal wrapper the model reads when a job fires: where the message comes from and the job's id (so it can
 * cancel the job). The wording is tuned against the model's reasoning and pinned by tests:
 *   - third-person statement of the source, never a negation of the message's own user role;
 *   - the cancel condition anchors on "the prompt's stated completion condition", not a self-judged purpose;
 *   - no "Run the prompt below" for a repeating job (a one-shot keeps it: there is nothing left to lose);
 *   - a one-shot says nothing of being removed (that hints there is nothing to do);
 *   - the head carries no recurring/one-shot label, no tool how-to, no catch-up, no expiry.
 * The prompt itself is verbatim, after a blank line; `unframePrompt` strips the wrapper again.
 */
export function framePrompt(job: CronPromptJob): string {
	const w = piCronPrompt.messages;
	const head = w.frameHeader(job.id, job.cron, job.fireCount);
	const note = job.recurring ? w.frameRecurring : w.frameOnce;
	return `${head} ${note}\n\n${job.prompt}`;
}

/** Strips `framePrompt`'s wrapper again: a transcript card shows the prompt as it was written. */
export function unframePrompt(text: string): string {
	if (!text.startsWith("[cron-job ")) return text;
	const sep = text.indexOf("\n\n");
	return sep < 0 ? text : text.slice(sep + 2);
}
