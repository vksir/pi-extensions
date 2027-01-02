// The plugin's own server-side names: the agents' object over a session's cron jobs (`Cron`, held by session workers
// only) and the store with the jobs' table, their one writer and the scheduler (`CronStore`, host-lifetime).

import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	obj,
	queries,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { CronJobId, JobList, JobView, PROMPT_MAX, SCHEDULE_MAX } from "./contract.ts";
import { cronPlugin } from "./plugin.ts";

/** What the agents' `cron` tool's create hands the server: a 5-field expression, its prompt and whether it repeats. */
export const CREATE_FIELDS = {
	cron: str({ max: SCHEDULE_MAX }),
	prompt: str({ max: PROMPT_MAX }),
	recurring: bool(),
};

/** What creating a job hands the server (see `CREATE_FIELDS`). */
export const CreateArgs = obj(CREATE_FIELDS);

/** What deleting a job hands the server. */
export const RemoveArgs = obj({ id: CronJobId });

/** A job due to fire: the job's fields the delivery reads, with the fire number about to happen. */
export const DueJob = obj({
	id: CronJobId,
	session: SessionId,
	cron: str(),
	prompt: str(),
	recurring: bool(),
	fireCount: int(),
});

/** A job due to fire (see `DueJob`). */
export type DueJob = Static<typeof DueJob>;

/** A fire the scheduler delivered in one pass: the job, its fire number, and whether it was a pending catch-up. */
export const Passed = obj({ id: CronJobId, fireCount: int(), catchUp: bool() });

/** A fire delivered in one pass (see `Passed`). */
export type Passed = Static<typeof Passed>;

/**
 * A session's cron jobs for its agents' tool (`vksir.cron.tools`, behind code mode), held by session workers only and
 * admitted with their session: the session is the admission's, never an argument. `create` makes a job for that
 * session from a 5-field cron expression, `list` reads its jobs soonest fire first and `delete` cancels one of them.
 */
export const Cron = cronPlugin.remote("cron", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		create: method(CreateArgs, JobView),
		list: method(obj({}), JobList),
		delete: method(RemoveArgs, obj({ deleted: bool() })),
	},
});

/**
 * The cron jobs' store, host-lifetime: the `jobs` table, its one writer and the scheduler's one-pass entry (`run`).
 * Each job belongs to one session (its agent's conversation) and survives restarts: the table is the server's store.
 * A job's fire is delivered through the sessions plugin's `SessionControl` (server.ts).
 */
export const CronStore = cronPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		/** Session `session`'s jobs, soonest fire first, live (`ofSession`: its rows by `by_session`). */
		jobsOf: queries(JobView, { ofSession: obj({ session: SessionId }) }),
		/**
		 * Creates a job in session `session` from a 5-field expression `cron`; refused for a bad expression or
		 * `MAX_JOBS` jobs already. `immediate` (repeating jobs the panel makes): its first iteration is claimed and
		 * delivered at once (the pi extension's "run it on creation").
		 */
		create: method(obj({ session: SessionId, ...CREATE_FIELDS, immediate: bool() }), JobView),
		/** Deletes job `id` of session `session`; answers whether there was one. */
		remove: method(obj({ session: SessionId, id: CronJobId }), obj({ deleted: bool() })),
		/** Session `session`'s jobs, soonest fire first. */
		list: method(obj({ session: SessionId }), JobList),
		/** Forgets session `session`: all its jobs. Safe to repeat (a session removed for good). */
		forget: method(obj({ session: SessionId })),
		/**
		 * One scheduler pass at `now` (what its routine runs, and tests drive): claims the due fires, delivers them (a
		 * repeating job whose conversation works becomes a pending catch-up) and catches up one pending fire when its
		 * session is idle; answers the fires delivered, catch-ups marked.
		 */
		run: method(obj({ now: EpochMs }), arr(Passed)),
	},
});
