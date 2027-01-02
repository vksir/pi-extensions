// A session's cron jobs on the page: the Cron jobs side entry of a session view (`SessionParts`, `CronPane`) and the
// last part of the cron tools kind's Settings (`switchesPage`'s `more`, shown where the kind's face is opened at a
// session). It draws a header with the job count, one card per job (schedule in words, cron expression, state badges,
// prompt, next fire and fired count, and Delete for a holder of Edit), an empty state, and a card with the add form
// (schedule: a cron expression or an interval; prompt; whether it repeats). Read only for anyone else present there.
// Nothing at a place: jobs belong to a session. A refusal or a failure of what it reads is said where the rows would
// be. Texts come from the message catalog in the page's language (English or Simplified Chinese).

import { Button, Switch as ElanorSwitch, Input, TextArea } from "@earendil-works/elanor-react";
import { type SessionId, sessionOf, type Workspace } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Action,
	AddIcon,
	CalendarMonthIcon,
	DeleteIcon,
	ErrorLine,
	type Held,
	type Hold,
	NotAvailable,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useState } from "react";
import type { CronNote, JobView } from "./contract.ts";
import { cronToHumanFor, relativeFor } from "./cron.ts";
import styles from "./cron-jobs.module.css";
import { messages } from "./messages.ts";
import { SessionCron } from "./own.ts";

/** What the panel reads of the place it is shown at. */
const INFO = ["info"] as const;

/** What it reads of the session's jobs. */
const JOBS = ["jobs"] as const;

/** A hold of `SessionCron` reading `JOBS`, and its Edit grant (people at Editor of the session). */
type SessionHold = Held<typeof SessionCron, typeof JOBS>;
type Edit = NonNullable<SessionHold["can"]["edit"]>;

/** A hold's states but ready, as this plugin draws them: a quiet placeholder while loading, else the state. */
function HoldState({
	hold,
}: {
	readonly hold:
		| Exclude<Hold<typeof SessionCron, typeof JOBS>, { kind: "ready" }>
		| Exclude<Hold<typeof Workspace, typeof INFO>, { kind: "ready" }>;
}) {
	switch (hold.kind) {
		case "loading":
			return <div className={styles.loading} aria-busy="true" />;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={hold.error} />;
	}
}

/** The cron jobs panel of the kind's Settings part (see the file's head). */
export function CronJobsPanel({ workspace }: ThingSettingsProps) {
	const place = useWorkspace(workspace, INFO);
	if (place.kind !== "ready") return <HoldState hold={place} />;
	return place.held.data.info.kind === SessionWorkspace.name ? (
		<SessionCronPanel session={sessionOf(workspace)} />
	) : null;
}

/** The Cron jobs side entry of a session view (`SessionParts`): the session's own cron jobs, in its area's tab. */
export function CronJobsPane({ session }: SidePartProps<undefined>) {
	return <SessionCronPanel key={session} session={session} />;
}

/** Session `session`'s cron jobs and the form to add one. */
function SessionCronPanel({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionCron, { session }, JOBS);
	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;
	const action = useAction(edit);
	if (hold.kind !== "ready") return <HoldState hold={hold} />;
	const { jobs } = hold.held.data;
	return (
		<div className={styles.panel} data-cron-jobs-panel="">
			<header className={styles.header}>
				<div className={styles.titleRow}>
					<span className={styles.titleIcon}>
						<CalendarMonthIcon />
					</span>
					<h2 className={styles.title}>{t("jobsHeading")}</h2>
					<span className={styles.count} data-cron-jobs-count={jobs.length}>
						{t("jobsCount", jobs.length)}
					</span>
				</div>
				<p className={styles.subtitle}>{t("jobsNote")}</p>
			</header>
			<div className={styles.list} data-cron-jobs={String(jobs.length)}>
				{jobs.length === 0 ? (
					<div className={styles.empty} data-cron-empty="">
						<span className={styles.emptyIcon}>
							<CalendarMonthIcon />
						</span>
						<span className={styles.emptyTitle}>{t("jobsEmpty")}</span>
						{edit === undefined ? null : <span className={styles.emptyHint}>{t("jobsEmptyHint")}</span>}
					</div>
				) : (
					jobs.map((job) => <JobCard key={job.id} job={job} edit={edit} action={action} />)
				)}
			</div>
			{edit === undefined ? (
				<p className={styles.readOnly} data-cron-readonly="">
					{t("jobsReadOnly")}
				</p>
			) : (
				<AddCronJob edit={edit} action={action} />
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}

/** One job card: its schedule, state, prompt, next fire, fired count, and Delete for an Editor. */
function JobCard({
	job,
	edit,
	action,
}: {
	readonly job: JobView;
	readonly edit: Edit | undefined;
	readonly action: Action;
}) {
	const { t, locale } = useMessages(messages);
	const schedule = cronToHumanFor(job.cron, locale);
	const next = t("nextIn", relativeFor(job.nextFireAt - Date.now(), locale));
	const flags = [
		schedule,
		job.cron,
		next,
		...(job.fireCount > 0 ? [t("firedCount", job.fireCount)] : []),
		...(job.missed > 0 ? [t("missedCount", job.missed)] : []),
		...(job.recurring ? [] : [t("oneShot")]),
	];
	return (
		<article className={styles.card} data-cron-job={job.id} data-cron-job-info={flags.join(" · ")}>
			<div className={styles.cardHead}>
				<div className={styles.jobTitle}>
					<span className={styles.schedule}>{schedule}</span>
					<code className={styles.cron} data-cron-job-cron="">
						{job.cron}
					</code>
					<span className={styles.badges}>
						<span className={`${styles.badge} ${job.recurring ? styles.recurring : styles.oneShot}`}>
							{job.recurring ? t("recurringBadge") : t("oneShot")}
						</span>
						{job.missed > 0 ? (
							<span className={`${styles.badge} ${styles.missed}`} data-cron-missed="">
								{t("missedCount", job.missed)}
							</span>
						) : null}
					</span>
				</div>
				{edit === undefined ? null : (
					<Button
						aria-label={t("deleteLabel", job.id)}
						className={styles.delete}
						data-cron-delete={job.id}
						density="compact"
						disabled={action.pending}
						hierarchy="tertiary"
						iconStart={<DeleteIcon />}
						onClick={() => void action.run((ctx) => edit.remove({ id: job.id }, ctx))}
						semantic="negative"
					>
						{t("delete")}
					</Button>
				)}
			</div>
			<p className={styles.prompt} data-cron-job-prompt="">
				{job.prompt}
			</p>
			<div className={styles.meta}>
				<span>{next}</span>
				{job.fireCount > 0 ? (
					<>
						<span className={styles.dot} />
						<span>{t("firedCount", job.fireCount)}</span>
					</>
				) : null}
			</div>
		</article>
	);
}

/** The card with the form that adds a job to the session. */
function AddCronJob({ edit, action }: { readonly edit: Edit; readonly action: Action }) {
	const { t } = useMessages(messages);
	const id = useId();
	const scheduleId = `${id}-schedule`;
	const promptId = `${id}-prompt`;
	const [schedule, setSchedule] = useState("");
	const [prompt, setPrompt] = useState("");
	const [recurring, setRecurring] = useState(true);
	const [made, setMade] = useState<
		| {
				readonly id: string;
				readonly note: CronNote | undefined;
				readonly defaulted: boolean;
				readonly repeats: boolean;
		  }
		| undefined
	>(undefined);
	// A schedule left empty means the default 15m interval; the prompt is required.
	const ready = prompt.trim() !== "";
	const add = async () => {
		const result = await action.run((ctx) => edit.create({ schedule, prompt, recurring }, ctx));
		if (result.kind !== "done") return;
		setMade({
			id: result.value.job.id,
			note: result.value.note,
			defaulted: result.value.defaulted,
			repeats: result.value.job.recurring,
		});
		setSchedule("");
		setPrompt("");
	};
	const note =
		made?.note === undefined
			? undefined
			: made.note.kind === "minute-minimum"
				? t("noteMinute")
				: made.note.kind === "rounded-hours"
					? t("noteHours", made.note.hours)
					: made.note.kind === "rounded-days"
						? t("noteDays", made.note.days)
						: t("noteMonths", made.note.months);
	return (
		<section className={styles.addCard} data-cron-add="">
			<div className={styles.addHead}>
				<span className={styles.titleIcon}>
					<AddIcon />
				</span>
				<h3 className={styles.addTitle}>{t("addHeading")}</h3>
			</div>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={scheduleId}>
					{t("scheduleLabel")}
				</label>
				<Input
					className={styles.input}
					data-cron-add-schedule=""
					id={scheduleId}
					onChange={(event) => setSchedule(event.currentTarget.value)}
					placeholder={t("schedulePlaceholder")}
					value={schedule}
				/>
				<span className={styles.hint}>{t("scheduleNote")}</span>
			</div>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={promptId}>
					{t("promptLabel")}
				</label>
				<TextArea
					data-cron-add-prompt=""
					id={promptId}
					onValueChange={(value: string) => setPrompt(value)}
					placeholder={t("promptPlaceholder")}
					rows={3}
					value={prompt}
				/>
			</div>
			<div className={styles.repeatRow}>
				<div className={styles.repeatText}>
					<span className={styles.label}>{t("recurringLabel")}</span>
					<span className={styles.hint}>{t("recurringLine")}</span>
				</div>
				<ElanorSwitch.Root
					aria-label={t("recurringLabel")}
					checked={recurring}
					className={styles.toggle}
					data-cron-add-recurring=""
					onCheckedChange={(checked) => setRecurring(checked)}
				>
					<ElanorSwitch.Thumb />
				</ElanorSwitch.Root>
			</div>
			<div className={styles.formActions}>
				<Button
					data-cron-add-submit=""
					disabled={!ready || action.pending}
					hierarchy="secondary"
					iconStart={<AddIcon />}
					onClick={() => void add()}
					pending={action.pending}
				>
					{t("addButton")}
				</Button>
			</div>
			{made === undefined ? null : (
				<div className={styles.feedback} data-cron-added={made.id}>
					<span className={styles.feedbackLine}>{t("added", made.id)}</span>
					{made.repeats ? <span data-cron-first-run={made.id}>{t("noteFirstRun")}</span> : null}
					{made.defaulted ? <span data-cron-defaulted="">{t("noteDefault")}</span> : null}
					{note === undefined ? null : <span data-cron-add-note="">{note}</span>}
				</div>
			)}
		</section>
	);
}
