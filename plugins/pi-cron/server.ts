// The cron plugin on the server: the jobs' table and its one writer (`CronStore`), the scheduler that delivers a
// due job to its session's agent through the sessions plugin's `SessionControl` (the worker started if down; the input
// authored as this plugin, of the plugin's own entry kind), the agents' object (`Cron`) and the panel's
// (`SessionCron`). A session removed for good takes its jobs with it (`SessionRemoved`).
//
// A job's domain is its session: jobs live in the server's store, so they outlive a restart, and each fire places an
// input in the session's main conversation of the moment. A fire is claimed in a transaction before its input is
// placed (the schedule advances, or a one-shot's row goes), so a reload or a crash never places one fire twice; its
// request id is `cron:<job>:<fire>`. Fires due while the server was down run once at the next start, never once per
// missed slot.
//
// Busy and serialized fires (the pi extension's backlog, D5): a repeating job whose conversation works at its due time
// is not interrupted and not queued: its fire becomes pending (`missed` + 1) and its schedule moves on. When the
// conversation is idle again the scheduler delivers the oldest pending fire once (its `missed` back to zero; the
// prompt framed as any fire), polling the conversation's state every few seconds while any job has a pending fire. A
// session whose last run was stopped by hand drops its pending fires (D51). A one-shot always queues (`followUp`).

import {
	type Admission,
	type Admit,
	allow,
	and,
	bool,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	EpochMs,
	epochNow,
	epochOf,
	eq,
	type FacetHost,
	gt,
	type Implementation,
	int,
	invalid,
	lte,
	type PiRoamPrincipal,
	query,
	reportError,
	SessionId,
	sleep,
	str,
	type ThingValueOptions,
	uuidv7,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, givesTo, ServerRuntime, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { piCronPrompt } from "../prompt/pi-cron.ts";
import {
	CRON_SWITCHES,
	CronDisabled,
	CronInput,
	type CronInputData,
	CronJobId,
	CronToolsKind,
	type JobView,
	MAX_JOBS,
	messages,
} from "./contract.ts";
import { cronToHuman, framePrompt, nextCronRun, nextFireAt, panelSchedule, parseCron } from "./cron.ts";
import { Cron, CronStore, type DueJob, type Passed } from "./own.server.ts";
import { SessionCron } from "./own.ts";
import { cronPlugin } from "./plugin.ts";

/** A job's row: the table's columns. */
type JobRow = {
	readonly job: CronJobId;
	readonly session: SessionId;
	readonly cron: string;
	readonly prompt: string;
	readonly recurring: boolean;
	readonly createdAt: EpochMs;
	readonly nextFireAt: EpochMs;
	readonly fireCount: number;
	readonly missed: number;
};

/**
 * One row per cron job, keyed by its id (a UUIDv7). `by_session`: a session's jobs, soonest fire first (its list);
 * `by_due`: the jobs due at a time, soonest first (the scheduler's claim and its next deadline).
 */
const Jobs = cronPlugin.table("jobs", {
	version: 1,
	columns: {
		job: CronJobId,
		session: SessionId,
		cron: str(),
		prompt: str(),
		recurring: bool(),
		createdAt: EpochMs,
		nextFireAt: EpochMs,
		fireCount: int(),
		missed: int(),
	},
	key: ["job"],
	indexes: { by_session: ["session", "nextFireAt"], by_due: ["nextFireAt"] },
});

/** How often a session with pending catch-ups is asked whether it is idle again. */
const CATCHUP_POLL_MS = 3_000;

/** How long after an input is placed the scheduler waits before asking whether its run began. */
const SETTLE_MS = 2_000;

/** The longest the scheduler sleeps with nothing to do: a job made meanwhile wakes it. */
const IDLE_MS = 24 * 60 * 60 * 1000;

/** A job as read, from its row. */
function view(row: JobRow): JobView {
	return {
		id: row.job,
		cron: row.cron,
		human: cronToHuman(row.cron),
		prompt: row.prompt,
		recurring: row.recurring,
		createdAt: row.createdAt,
		nextFireAt: row.nextFireAt,
		fireCount: row.fireCount,
		missed: row.missed,
	};
}

/** The refusal of a cron expression that never runs in the next year. */
function neverRuns(cron: string) {
	return invalid("args", piCronPrompt.results.errors.noMatch(cron), {
		message: messages.message("noNextRun", cron),
	});
}

/**
 * The 5-field expression `text` is (trimmed, spaces folded); refused in the tool's own words for anything else or an
 * expression that never runs. The agents' create takes an expression only: intervals belong to the panel.
 */
function cronOf(text: string, now: number): string {
	const expr = text.trim().replace(/\s+/g, " ");
	const fields = parseCron(expr);
	if (fields === null) {
		throw invalid("args", piCronPrompt.results.errors.invalidCron(text), {
			message: messages.message("invalidSchedule", text),
		});
	}
	if (nextCronRun(fields, new Date(now)) === null) throw neverRuns(expr);
	return expr;
}

/**
 * The cron tools' switches, a value per thing, **version 2**: the switches off among `cron` and `manage`. Version 1
 * stored a list of `create` | `list` | `delete` | `manage`: its migrate keeps `manage` as stored and drops the three
 * removed tools' names, so the one `cron` tool starts on (the default).
 */
const SwitchesOptions: ThingValueOptions<string[]> = {
	version: 2,
	schema: CronDisabled,
	empty: [],
	migrate: (old) => (Array.isArray(old) ? old.filter((name) => name === "cron" || name === "manage") : []),
};
export const CronSwitches = cronPlugin.thingValue(CronToolsKind, "switches", SwitchesOptions);

/** Serves the cron plugin's server objects and cleanup on `host`. */
export default defineFacet((host) => {
	serveToolSwitches(host, CronToolsKind, CRON_SWITCHES, CronSwitches);
	serveStore(host);
	serveCron(host);
	serveSessionCron(host);
	// Rows of a session go with it: a session removed for good takes its cron jobs.
	contribute(host, cronPlugin.id("forget"), (self) => {
		const store = self.get(CronStore, {});
		self.contribute(SessionRemoved, async (session, ctx) => {
			await store.forget({ session }, ctx);
		});
	});
});

/** Serves `CronStore` on `host`: the table, its writer and the scheduler's routine. */
function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CronStore, (_params, self): Implementation<typeof CronStore, Ctx<PiRoamPrincipal>> => {
		const runtime = self.registry(ServerRuntime);
		const jobs = self.table(Jobs);
		/** Wakes the scheduler's pause: a job was created or deleted, or woken. */
		let wake: () => void = () => {};

		/** Records that job `id` fired its `fireCount`-th time (nothing when the job went meanwhile). */
		const recordFire = (id: CronJobId, fireCount: number, ctx: Context): Promise<void> =>
			self.tx(async (tx) => {
				const row = await tx.get(jobs, { job: id });
				if (row !== undefined && row.fireCount < fireCount) tx.update(jobs, { job: id }, { fireCount });
			}, ctx);

		/** A due fire of job `id` waits as a pending catch-up (`missed` + 1; nothing when the job went meanwhile). */
		const recordMiss = (id: CronJobId, ctx: Context): Promise<void> =>
			self.tx(async (tx) => {
				const row = await tx.get(jobs, { job: id });
				if (row !== undefined) tx.update(jobs, { job: id }, { missed: row.missed + 1 });
			}, ctx);

		/**
		 * Places fire `job.fireCount` of `job` in its session's main conversation, as the server and this plugin's author:
		 * the framed prompt, the plugin's entry kind (`catchUp` marks a pending fire delivered on becoming idle), with
		 * `followUp` (queued behind a run under way, never interrupting it). A failure (the session archived or removed)
		 * is reported, never retried. Answers whether the input was placed.
		 */
		const sendFire = async (job: DueJob, catchUp: boolean, ctx: Context): Promise<boolean> => {
			try {
				await runtime.value.host.root(async (root) => {
					const data: CronInputData = {
						id: job.id,
						cron: job.cron,
						prompt: job.prompt,
						fireCount: job.fireCount,
						...(catchUp ? { catchUp: true } : {}),
					};
					await (await root.get(SessionControl, { session: job.session })).send(
						{
							text: framePrompt(job),
							author: { kind: "plugin", plugin: cronPlugin.name, name: piCronPrompt.messages.authorName },
							entry: { kind: CronInput.kind, data },
							requestId: `cron:${job.id}:${job.fireCount}`,
							whenBusy: "followUp",
						},
						root,
					);
				}, ctx);
				return true;
			} catch (error) {
				ctx.abortSignal?.throwIfAborted();
				reportError(`vksir.cron: firing cron job ${job.id} of session ${job.session}`, error, ctx);
				return false;
			}
		};

		/** Whether session `session`'s main conversation works now, is idle, or could not be reached (its work ended). */
		const conversationState = async (session: SessionId, ctx: Context): Promise<"working" | "idle" | undefined> => {
			try {
				return await runtime.value.host.root(async (root) => {
					const { state } = await (await root.get(SessionControl, { session })).answer({ entries: 1 }, root);
					return state;
				}, ctx);
			} catch {
				ctx.abortSignal?.throwIfAborted();
				return undefined;
			}
		};

		/**
		 * Whether session `session`'s last run was stopped by hand (its summary's run is `stopped`), `undefined` when the
		 * facts could not be read. D51: a hand's Stop drops the pending catch-ups, as the pi extension's Esc does.
		 */
		const sessionStopped = async (session: SessionId, ctx: Context): Promise<boolean | undefined> => {
			try {
				const facts = await runtime.value.host.root(async (root) => {
					const things = await root.get(Things, {});
					return things.factsOf({ rows: [session] }, root);
				}, ctx);
				const summary = facts[0]?.summary as { readonly run?: string } | null | undefined;
				return summary?.run === "stopped";
			} catch {
				ctx.abortSignal?.throwIfAborted();
				return undefined;
			}
		};

		/**
		 * Claims every job due at `now`, in one transaction: each repeating job's schedule moves to its next matching
		 * time strictly after `now` (a job that can never run again is deleted), a one-shot's row goes. Answers the fires
		 * to deliver, each with the fire number about to happen; at most one fire per job, however many slots were missed.
		 */
		const claimDue = (now: EpochMs, ctx: Context): Promise<DueJob[]> =>
			self.tx(async (tx) => {
				const page = await tx.page(
					jobs,
					query(Jobs)
						.where((row) => lte(row.nextFireAt, now))
						.orderBy((row) => row.nextFireAt, "asc"),
					MAX_JOBS,
				);
				const due: DueJob[] = [];
				for (const row of page.items) {
					due.push({
						id: row.job,
						session: row.session,
						cron: row.cron,
						prompt: row.prompt,
						recurring: row.recurring,
						fireCount: row.fireCount + 1,
					});
					if (!row.recurring) {
						tx.delete(jobs, { job: row.job });
						continue;
					}
					const next = nextFireAt(row.cron, now);
					if (next === null) tx.delete(jobs, { job: row.job });
					else tx.update(jobs, { job: row.job }, { nextFireAt: epochOf(next) });
				}
				return due;
			}, ctx);

		/** The oldest job with a pending catch-up (by its creation, the pi extension's order), if any. */
		const firstPending = (ctx: Context): Promise<DueJob | undefined> =>
			self.tx(async (tx) => {
				const row = (
					await tx.page(
						jobs,
						query(Jobs)
							.where((r) => gt(r.missed, 0))
							.orderBy((r) => r.createdAt, "asc"),
						1,
					)
				).items[0];
				if (row === undefined) return undefined;
				return {
					id: row.job,
					session: row.session,
					cron: row.cron,
					prompt: row.prompt,
					recurring: row.recurring,
					fireCount: row.fireCount + 1,
				};
			}, ctx);

		/** Claims job `id`'s pending catch-up: its `missed` back to zero, its fire number one on; `undefined` when none is pending. */
		const claimCatchUp = (id: CronJobId, ctx: Context): Promise<DueJob | undefined> =>
			self.tx(async (tx) => {
				const row = await tx.get(jobs, { job: id });
				if (row === undefined || row.missed === 0) return undefined;
				const fireCount = row.fireCount + 1;
				tx.update(jobs, { job: id }, { missed: 0, fireCount });
				return {
					id: row.job,
					session: row.session,
					cron: row.cron,
					prompt: row.prompt,
					recurring: row.recurring,
					fireCount,
				};
			}, ctx);

		/** Drops the pending catch-ups of every job of session `session` (its last run was stopped by hand, or it is idle no more). */
		const dropBacklog = (session: SessionId, ctx: Context): Promise<void> =>
			self.tx(async (tx) => {
				tx.updateWhere(jobs, (row) => and(eq(row.session, session), gt(row.missed, 0)), { missed: 0 });
			}, ctx);

		/** The soonest next fire of any job; `null` when there are none. */
		const nextDue = (ctx: Context): Promise<EpochMs | null> =>
			self.tx(
				async (tx) =>
					(
						await tx.page(
							jobs,
							query(Jobs).orderBy((row) => row.nextFireAt, "asc"),
							1,
						)
					).items[0]?.nextFireAt ?? null,
				ctx,
			);

		/** Whether any job has a pending catch-up. */
		const hasBacklog = (ctx: Context): Promise<boolean> =>
			self.tx(
				async (tx) =>
					(
						await tx.page(
							jobs,
							query(Jobs).where((row) => gt(row.missed, 0)),
							1,
						)
					).items.length > 0,
				ctx,
			);

		const createJob = async (
			session: SessionId,
			args: {
				readonly cron: string;
				readonly prompt: string;
				readonly recurring: boolean;
				readonly immediate: boolean;
			},
			ctx: Context,
		): Promise<JobView> => {
			const now = epochNow();
			if (args.prompt === "") {
				throw invalid("args", piCronPrompt.results.errors.createMissing(), {
					message: messages.message("emptyPrompt"),
				});
			}
			const expr = cronOf(args.cron, now);
			const next = nextFireAt(expr, now);
			if (next === null) throw neverRuns(expr);
			const row: JobRow = {
				job: uuidv7() as CronJobId,
				session,
				cron: expr,
				prompt: args.prompt,
				recurring: args.recurring,
				createdAt: now,
				nextFireAt: epochOf(next),
				fireCount: 0,
				missed: 0,
			};
			await self.tx(async (tx) => {
				const all = await tx.page(jobs, query(Jobs), MAX_JOBS);
				if (all.items.length >= MAX_JOBS) {
					throw invalid("args", piCronPrompt.results.errors.tooMany(MAX_JOBS), {
						message: messages.message("tooMany", MAX_JOBS),
					});
				}
				tx.put(jobs, row);
			}, ctx);
			let made: JobRow = row;
			if (args.immediate && args.recurring) {
				// The panel's create runs a repeating job's first iteration at once (the pi extension's runImmediately):
				// claimed (fire 1) and placed now, queued with followUp if the agent works; its next fire stays its next
				// matching time.
				await recordFire(row.job, 1, ctx);
				const firing: DueJob = {
					id: row.job,
					session,
					cron: row.cron,
					prompt: row.prompt,
					recurring: true,
					fireCount: 1,
				};
				await sendFire(firing, false, ctx);
				made = { ...row, fireCount: 1 };
			}
			wake();
			return view(made);
		};

		const removeJob = (session: SessionId, id: CronJobId, ctx: Context): Promise<{ deleted: boolean }> =>
			self.tx(async (tx) => {
				const row = await tx.get(jobs, { job: id });
				if (row === undefined || row.session !== session) return { deleted: false };
				tx.delete(jobs, { job: id });
				return { deleted: true };
			}, ctx);

		const listJobs = async (session: SessionId, ctx: Context): Promise<JobView[]> => {
			const rows = await self.tx(
				(tx) =>
					tx.page(
						jobs,
						query(Jobs)
							.where((row) => eq(row.session, session))
							.orderBy((row) => row.nextFireAt, "asc"),
						MAX_JOBS,
					),
				ctx,
			);
			return rows.items.map(view);
		};

		const forgetSession = (session: SessionId, ctx: Context): Promise<void> =>
			self.tx(async (tx) => {
				tx.deleteWhere(jobs, (row) => eq(row.session, session));
			}, ctx);

		/**
		 * Delivers the fires of one pass (claimed due ones): per session at most one in the pass; a repeating job whose
		 * conversation works now, or whose session already got a fire this pass, becomes a pending catch-up; a one-shot
		 * always queues (followUp). A session whose work ended gets nothing (its schedule moved on).
		 */
		const deliverDue = async (
			due: readonly DueJob[],
			ctx: Context,
		): Promise<{ readonly passed: Passed[]; readonly sentTo: Set<SessionId> }> => {
			const passed: Passed[] = [];
			const sentTo = new Set<SessionId>();
			for (const job of due) {
				if (job.recurring) {
					if (sentTo.has(job.session)) {
						await recordMiss(job.id, ctx);
						continue;
					}
					const state = await conversationState(job.session, ctx);
					if (state === "working") {
						await recordMiss(job.id, ctx);
						continue;
					}
					if (state !== "idle") continue;
				}
				await recordFire(job.id, job.fireCount, ctx);
				if (!(await sendFire(job, false, ctx))) continue;
				sentTo.add(job.session);
				passed.push({ id: job.id, fireCount: job.fireCount, catchUp: false });
			}
			return { passed, sentTo };
		};

		/**
		 * Catches up one pending fire, the oldest job's first: nothing while its conversation works; an input placed
		 * (catchUp marked) once it is idle; all the session's pending fires dropped when its last run was stopped by
		 * hand (D51).
		 */
		const catchUp = async (skip: ReadonlySet<SessionId>, ctx: Context): Promise<Passed | undefined> => {
			const job = await firstPending(ctx);
			if (job === undefined) return undefined;
			// One fire per session in a pass: a session that just got its scheduled fire catches up on the next pass.
			if (skip.has(job.session)) return undefined;
			const stopped = await sessionStopped(job.session, ctx);
			if (stopped === undefined) return undefined;
			if (stopped) {
				await dropBacklog(job.session, ctx);
				return undefined;
			}
			if ((await conversationState(job.session, ctx)) !== "idle") return undefined;
			const claimed = await claimCatchUp(job.id, ctx);
			if (claimed === undefined) return undefined;
			if (!(await sendFire(claimed, true, ctx))) return undefined;
			return { id: claimed.id, fireCount: claimed.fireCount, catchUp: true };
		};

		/** One scheduler pass at `now`: claim the due fires, deliver them, catch up one pending fire; the fires delivered. */
		const pass = async (now: EpochMs, ctx: Context): Promise<Passed[]> => {
			const { passed, sentTo } = await deliverDue(await claimDue(now, ctx), ctx);
			const caught = await catchUp(sentTo, ctx);
			if (caught !== undefined) passed.push(caught);
			return passed;
		};

		/** Sleeps up to `ms`, or until woken; ends when `ctx` aborts. */
		const pause = async (ms: number, ctx: Context): Promise<void> => {
			const waiting = withCancel(ctx);
			wake = () => waiting.cancel(new Error("woken"));
			try {
				await sleep(ms, waiting.context);
			} catch (error) {
				ctx.abortSignal?.throwIfAborted();
				if (!waiting.context.abortSignal?.aborted) throw error;
			} finally {
				wake = () => {};
			}
		};

		// The scheduler: from the moment the object is live (the server's start, or a reload of this plugin), one pass at
		// a time; it sleeps until the soonest deadline or a wake (a job created), every few seconds while a pending
		// catch-up waits, a day at most.
		self.onLive(async (ctx) => {
			for (;;) {
				if ((await pass(epochNow(), ctx)).length > 0) {
					// An input was placed: give its run a moment to begin before asking whether the session is idle.
					await pause(SETTLE_MS, ctx);
					continue;
				}
				const pending = await hasBacklog(ctx);
				const next = await nextDue(ctx);
				let wait = next === null ? IDLE_MS : Math.max(next - epochNow(), 1);
				if (pending) wait = Math.min(wait, CATCHUP_POLL_MS);
				await pause(Math.min(wait, IDLE_MS), ctx);
			}
		});

		return {
			jobsOf: self.queries(
				jobs,
				{
					map: ({ job, cron, prompt, recurring, createdAt, nextFireAt, fireCount, missed }) => ({
						id: job,
						cron,
						human: cronToHuman(cron),
						prompt,
						recurring,
						createdAt,
						nextFireAt,
						fireCount,
						missed,
					}),
					reads: ["job", "cron", "prompt", "recurring", "createdAt", "nextFireAt", "fireCount", "missed"],
				},
				{
					// `by_session`: the session's rows, soonest fire first.
					ofSession: ({ session }: { session: SessionId }) =>
						query(Jobs)
							.where((row) => eq(row.session, session))
							.orderBy((row) => row.nextFireAt, "asc"),
				},
			),
			create: ({ session, cron, prompt, recurring, immediate }, ctx) =>
				createJob(session, { cron, prompt, recurring, immediate }, ctx),
			remove: async ({ session, id }, ctx) => {
				const result = await removeJob(session, id, ctx);
				if (result.deleted) wake();
				return result;
			},
			list: async ({ session }, ctx) => ({ jobs: await listJobs(session, ctx) }),
			forget: async ({ session }, ctx) => {
				await forgetSession(session, ctx);
				return null;
			},
			run: ({ now }, ctx) => pass(now, ctx),
		};
	});
}

/** Serves `Cron` on `host`: a session's cron jobs for its agents' `cron` tool, held by session workers only. */
function serveCron(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Cron,
		(_params, _principal, { session }, self) => {
			const store = self.get(CronStore, {});
			return {
				create: ({ cron, prompt, recurring }, ctx) =>
					store.create({ session, cron, prompt, recurring, immediate: false }, ctx),
				list: (_args, ctx) => store.list({ session }, ctx),
				delete: ({ id }, ctx) => store.remove({ session, id }, ctx),
			};
		},
		{ admit: workerOnly },
	);
}

/** `Cron`'s admission: session workers only, with their session (never an argument). */
function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker" ? allow({ session: principal.session }) : deny("cron: a session's agents only"),
	);
}

/** Serves `SessionCron` on `host`: session `session`'s jobs for the panel of the kind's Settings part. */
function serveSessionCron(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionCron,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(CronStore, {});
			const rows = self.liveQuery(store.jobsOf.ofSession, { session }, { first: MAX_JOBS });
			return {
				jobs: self.derive([rows], ([{ rows: found }]) => found),
				create: async (args, ctx) => {
					const now = epochNow();
					const prompt = args.prompt.trim();
					if (prompt === "") {
						throw invalid("args", "the prompt is empty", { message: messages.message("emptyPrompt") });
					}
					const resolved = panelSchedule(args.schedule, args.recurring, now);
					if (resolved.kind === "invalid") {
						throw invalid(
							"args",
							"invalid schedule '" +
								resolved.text +
								"': expected a 5-field cron expression or an interval such as 15m",
							{ message: messages.message("invalidSchedule", resolved.text) },
						);
					}
					if (resolved.kind === "never") {
						throw invalid(
							"args",
							`cron expression '${resolved.cron}' does not match any calendar date in the next year.`,
							{ message: messages.message("noNextRun", resolved.cron) },
						);
					}
					// A repeating job runs its first iteration at once (the pi extension's /cron does); a one-shot waits.
					const job = await store.create(
						{ session, cron: resolved.cron, prompt, recurring: args.recurring, immediate: args.recurring },
						ctx,
					);
					return {
						job,
						...(resolved.note === undefined ? {} : { note: resolved.note }),
						defaulted: resolved.defaulted,
					};
				},
				remove: (args, ctx) => store.remove({ session, ...args }, ctx),
			};
		},
		{ admit: admitAtSession },
	);
}

const READ = allow({});
const EDIT = allow({ granted: ["edit"] });
const NOT_HERE: Admission<never> = deny("cron: no session of yours there");

/**
 * `SessionCron`'s admission: whoever is present at the session reads its jobs; people at Editor there (its Rename
 * tick) edit them. A place's id, an unknown one and a session the caller is not in are denied alike (no oracle).
 */
const admitAtSession: Admit<typeof SessionCron, PiRoamPrincipal> = ({ session }, principal, self) => {
	const caller = callerOfPrincipal(principal);
	// The tick a caller's party kind edits a session's configuration with: Rename (Editor's) for a person, Share
	// (Admin's) for agents (a session's own agents hold neither for the panel: they use their tool).
	const edits = caller.kind === "person" ? "rename" : "share";
	const kind = self.get(WorkspaceKindOf, { workspace: session }).kind;
	return self.derive([kind, givesTo(self, session, caller)], ([of, answers]) => {
		if (of !== SessionWorkspace.name || !Object.hasOwn(answers, session)) return NOT_HERE;
		return answers[session]!.ticks.includes(edits) ? EDIT : READ;
	});
};
