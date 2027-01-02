// The session composer's footer rate: the latest timed response's output rate for the session, read from the
// shared SQLite store. Registers through `composerPart` (`slot: "footer"`), the official place that receives
// `where.session`. Live updates come from `TokenStatsQuery`'s `revision` state (bumped on every recorded
// response), so no polling is needed; a session with no timed sample draws nothing.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { type LatestRate, TokenStatsQuery } from "./own.ts";
import styles from "./rate-footer.module.css";
import { formatRate } from "./report.ts";

const PARAMS = {};
const READ = ["revision"] as const;

/** The composer footer item; nothing outside a session (the new-session screen has none). */
export function TokenRateFooter({ where }: ComposerButtonProps) {
	const session = where.session;
	return session === undefined ? null : <SessionRate key={session} session={session} />;
}

function SessionRate({ session }: { readonly session: SessionId }) {
	const hold = useHeld(TokenStatsQuery, PARAMS, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const [sample, setSample] = useState<LatestRate | null>(null);
	const { overlap } = useAction(held);
	const run = useEffectEvent(overlap);

	useEffect(() => {
		if (held === undefined) return;
		void revision;
		const abort = new AbortController();
		void run((ctx) => held.plain.latestRate({ session }, withAbortSignal(abort.signal, ctx))).then((answer) => {
			if (abort.signal.aborted) return;
			if (answer.kind === "done") setSample(answer.value);
		});
		return () => abort.abort();
	}, [held, session, revision]);

	if (sample === null) return null;
	return (
		<span className={styles.rate} data-token-stats-rate="">
			{formatRate(sample.rate)}
		</span>
	);
}
