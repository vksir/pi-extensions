// The plugin's public contract: its tools switches kind, the cron job's id and row shape, the entry kind a fired job
// places and its data, and the plugin's texts. Data only: every facet imports it.

import type { IdOf } from "@earendil-works/pi-roam/v1";
import {
	arr,
	type Brand,
	bool,
	EpochMs,
	int,
	lit,
	obj,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { switchSchemas } from "@earendil-works/pi-roam/v1/harness";
import { CronToolsKindV1 } from "./contract-v1.ts";
import { cronPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations (`translations`).
export { messages } from "./messages.ts";

/** The cron tools' switches, in the order Settings shows them: the one `cron` tool. */
export const CRON_SWITCHES = ["cron"] as const;

/** A cron tool's switch (one of `CRON_SWITCHES`). */
export type CronSwitch = (typeof CRON_SWITCHES)[number];

/** One tool switch: `cron`, and `manage` (the kind's own make, config and switch tools). */
const { Tool: CronTool, Disabled: CronDisabledV2 } = switchSchemas(CRON_SWITCHES);

/** What a Cron tools thing has switched off (absent: on): the one `cron` tool's switch and `manage`. */
export const CronDisabled = CronDisabledV2;

/**
 * The cron tools kind (`vksir.cron.tools`), **version 2**: the one `cron` tool's switch and `manage`. Version 1 had
 * one switch per tool (`create`, `list`, `delete`); its things' stored values migrate through `vksir.cron.switches`
 * version 2 (server.ts). Seeded in Pi as `Cron`.
 */
export const CronToolsKind = CronToolsKindV1.evolve(
	(e) => e.state("disabled", CronDisabledV2).method("switchTool", obj({ tool: CronTool, on: bool() }), CronDisabledV2),
	{ input: obj({ disabled: CronDisabledV2 }) },
);

/** A cron tools thing's id. */
export type CronToolsId = IdOf<typeof CronToolsKind>;

/** A cron job's id: a UUIDv7, made by the server when a job is created. */
export type CronJobId = Brand<string, "vksir.cron.job">;

/** A cron job's id as a schema (see `CronJobId`). */
export const CronJobId = str<CronJobId>();

/** The longest schedule text taken: a 5-field cron expression or an interval such as `1h30m`. */
export const SCHEDULE_MAX = 200;

/** The longest prompt a job carries, in code points (well within an input's `SAID_MAX`). */
export const PROMPT_MAX = 4000;

/** How many cron jobs a Pi holds at once, all sessions together. */
export const MAX_JOBS = 64;

/**
 * Why an interval's cron expression is not exact (cron's smallest step is a minute; an interval no clean granularity
 * expresses is rounded to the nearest one). The panel words each with a message.
 */
export const CronNote = union([
	obj({ kind: lit("minute-minimum") }),
	obj({ kind: lit("rounded-hours"), hours: int() }),
	obj({ kind: lit("rounded-days"), days: int() }),
	obj({ kind: lit("rounded-months"), months: int() }),
]);

/** Why an interval's cron expression is not exact (see `CronNote`). */
export type CronNote = Static<typeof CronNote>;

/**
 * A cron job as its session's tools, its page and the list read it: its id, the 5-field expression it fires on and
 * that in words, the prompt it delivers, whether it repeats, when it was made, its next fire (epoch milliseconds), how
 * many times it fired and how many fires are pending catch-up (`missed`: due while the agent was working, delivered
 * once when it is idle again, oldest first).
 */
export const JobView = obj({
	id: CronJobId,
	cron: str(),
	human: str(),
	prompt: str(),
	recurring: bool(),
	createdAt: EpochMs,
	nextFireAt: EpochMs,
	fireCount: int(),
	missed: int(),
});

/** A cron job as read (see `JobView`). */
export type JobView = Static<typeof JobView>;

/**
 * What a fired job's input entry carries (the plugin's own entry kind, `vksir.cron.input`): the job it came from and
 * the prompt as it was written, for the transcript's card. The model reads the framed prompt, not this.
 */
export const CronInputData = obj({ id: CronJobId, cron: str(), prompt: str(), fireCount: int(), catchUp: opt(bool()) });

/** What a fired job's input entry carries (see `CronInputData`). */
export type CronInputData = Static<typeof CronInputData>;

/** The Durable entry kind of every input a cron job places: `vksir.cron.input`. */
export const CronInput = cronPlugin.entry<CronInputData>("input");

/** A session's cron jobs: the list the panel and the agents' `list` tool read. */
export const JobList = obj({ jobs: arr(JobView) });

/** A session's cron jobs (see `JobList`). */
export type JobList = Static<typeof JobList>;
