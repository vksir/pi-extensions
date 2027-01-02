// The session composer's Cron summary chip (`composerPart` slot `below`), modeled on the subagents' summary bar: one
// soft chip above the input box saying how many cron jobs the session has, the next fire and any missed fires; its
// press opens a popover over the composer listing the jobs (schedule in words, cron expression, prompt, next fire,
// fired/missed counts). The popover's Manage button opens the session's Cron jobs side pane (`CronPane`).
//
// With no subagents' bar, the chip sits in the `below` row, lifted above the composer's field by `cron-summary.module.css`.
// When the session has the subagents' summary bar (`[data-subagents-bar]`), the chip is portaled into that bar as its
// next child, so the two summary chips sit on one row (left and right) instead of stacking above each other; leaving
// subagents removes that bar and the chip returns to the `below` row. Nothing while the session has no jobs, outside a
// session, or where no session side opener exists. It reads `SessionCron` on the server, so it never wakes the
// session's worker.

import { Button, Chip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	CalendarMonthIcon,
	createPortal,
	Popover,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo, useState } from "react";
import type { JobView } from "./contract.ts";
import { CronPane } from "./contract.web.ts";
import { cronToHumanFor, relativeFor } from "./cron.ts";
import styles from "./cron-summary.module.css";
import { messages } from "./messages.ts";
import { SessionCron } from "./own.ts";

/** What the summary reads of the session's cron jobs. */
const JOBS = ["jobs"] as const;

/** The composer's Cron summary part: nothing outside a session. */
export function CronSummary({ where }: ComposerButtonProps) {
	const session = where.session;
	return session === undefined ? null : <SessionSummary key={session} session={session} />;
}

/** One session's summary chip and list; renders nothing without jobs or a session side opener. */
function SessionSummary({ session }: { readonly session: SessionId }) {
	const hold = useHeld(SessionCron, { session }, JOBS);
	const side = useSessionSide();
	const jobs = hold.kind === "ready" ? hold.held.data.jobs : undefined;
	if (jobs === undefined || jobs.length === 0 || side === undefined) return null;
	return <SummaryChip jobs={jobs} side={side} />;
}

/** Where the chip renders: inside the subagents' summary bar when there is one (side by side), else in place. */
function useSubagentsBarHost(): HTMLElement | null {
	const [host, setHost] = useState<HTMLElement | null>(null);
	useEffect(() => {
		let current: HTMLElement | null = null;
		const remove = () => {
			current?.remove();
			current = null;
		};
		const sync = () => {
			const bar = document.querySelector<HTMLElement>("[data-subagents-bar]");
			if (bar === null) {
				remove();
				setHost(null);
				return;
			}
			if (current !== null && current.parentElement === bar) return;
			remove();
			const next = document.createElement("span");
			next.setAttribute("data-cron-summary-inline", "");
			next.style.display = "contents";
			bar.append(next);
			current = next;
			setHost(next);
		};
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.body, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			remove();
		};
	}, []);
	return host;
}

/** The chip and its popover (see the file's head). */
function SummaryChip({
	jobs,
	side,
}: {
	readonly jobs: readonly JobView[];
	readonly side: NonNullable<ReturnType<typeof useSessionSide>>;
}) {
	const { t, locale } = useMessages(messages);
	const popup = usePopup();
	const host = useSubagentsBarHost();
	const next = useMemo(() => Math.min(...jobs.map((job) => job.nextFireAt)), [jobs]);
	const missed = jobs.reduce((sum, job) => sum + job.missed, 0);
	const nextText = t("nextIn", relativeFor(next - Date.now(), locale));
	const chip = (
		<div className={styles.wrap} data-cron-summary="">
			<Popover.Root popup={popup}>
				<Popover.Trigger
					render={
						<Chip.Root
							className={styles.summary}
							data-cron-summary-chip=""
							render={<button aria-label={t("summaryLabel", jobs.length, nextText)} type="button" />}
							variant="soft"
						/>
					}
				>
					<Chip.Icon>
						<CalendarMonthIcon />
					</Chip.Icon>
					<Chip.Label>
						<span className={styles.title}>{t("summaryTitle")}</span>
						<span className={styles.count}>{jobs.length}</span>
						<span className={styles.next}>{nextText}</span>
						{missed > 0 ? <span className={styles.missed}>{t("missedCount", missed)}</span> : null}
					</Chip.Label>
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner align="start" className={styles.positioner} side="top">
						<Popover.Popup className={styles.tray} data-cron-summary-list="">
							<Popover.Title className={styles.trayTitle}>{t("paneTitle")}</Popover.Title>
							<div className={styles.rows}>
								{jobs.map((job) => (
									<SummaryRow job={job} key={job.id} />
								))}
							</div>
							<div className={styles.foot}>
								<Button
									data-cron-summary-open=""
									density="compact"
									hierarchy="tertiary"
									onClick={() => {
										popup.onOpenChange(false);
										side.open(CronPane, undefined);
									}}
								>
									{t("summaryOpen")}
								</Button>
							</div>
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</div>
	);
	return host === null ? chip : createPortal(chip, host);
}

/** One job in the summary's list: schedule, code, prompt (two lines), next fire and counts. */
function SummaryRow({ job }: { readonly job: JobView }) {
	const { t, locale } = useMessages(messages);
	const schedule = cronToHumanFor(job.cron, locale);
	const next = t("nextIn", relativeFor(job.nextFireAt - Date.now(), locale));
	return (
		<div className={styles.row} data-cron-summary-row={job.id}>
			<div className={styles.rowHead}>
				<span className={styles.rowSchedule}>{schedule}</span>
				<code className={styles.rowCron}>{job.cron}</code>
				{!job.recurring ? <span className={styles.rowBadge}>{t("oneShot")}</span> : null}
				{job.missed > 0 ? <span className={styles.rowBadge}>{t("missedCount", job.missed)}</span> : null}
			</div>
			<p className={styles.rowPrompt}>{job.prompt}</p>
			<span className={styles.rowMeta}>
				{next}
				{job.fireCount > 0 ? ` · ${t("firedCount", job.fireCount)}` : ""}
			</span>
		</div>
	);
}
