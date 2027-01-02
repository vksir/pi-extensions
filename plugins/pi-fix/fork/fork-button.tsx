// The fork button in an answer's foot, right of its quote button (`AnswerFoot` replaced in `web.tsx`): asking the
// page's `ForkHost` to fork the session from this answer. It reads the session (`[data-coding-session]` or the
// session view's `[data-transcript-session]`) and conversation (`[data-transcript]`) from the transcript's ancestors
// at the press, the same DOM the transcript already names.

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CallSplitIcon, useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import type { AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useSyncExternalStore } from "react";
import { messages } from "../messages.ts";
import { parseAnswerKey } from "./answer-key.ts";
import { failFork, forkStatusOf, requestFork, subscribeFork } from "./fork-state.ts";

/** A press on a foot action leaves the focus where it is (the composer: on a phone the keyboard stays up). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/** The answer foot's fork action, drawn after its quote button. */
export function ForkButton({ answer }: { readonly answer: AnswerFootProps["answer"] }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const status = useSyncExternalStore(subscribeFork, () => forkStatusOf(answer.key));
	const pending = status?.phase === "pending";
	const press = (event: { readonly currentTarget: HTMLElement }): void => {
		const button = event.currentTarget;
		const host = button.closest("[data-coding-session], [data-transcript-session]");
		const session = host?.getAttribute("data-coding-session") ?? host?.getAttribute("data-transcript-session");
		const conversation = button.closest("[data-transcript]")?.getAttribute("data-transcript");
		const parsed = parseAnswerKey(answer.key);
		if (
			session === undefined ||
			session === null ||
			conversation === undefined ||
			conversation === null ||
			parsed === undefined
		) {
			failFork(answer.key, t("forkUnavailable"));
			return;
		}
		requestFork({
			session: session as SessionId,
			conversation: conversation as ConversationKey,
			answerKey: answer.key,
			answer: parsed,
		});
	};
	const button = (
		<IconButton
			aria-busy={pending || undefined}
			aria-label={t("fork")}
			data-transcript-fork=""
			disabled={pending}
			onClick={press}
			onMouseDown={keepFocus}
			onPointerDown={keepFocus}
		>
			<CallSplitIcon />
		</IconButton>
	);
	return (
		<>
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger render={button} />
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{pending ? t("forking") : t("fork")}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{status?.phase === "failed" ? (
				<span data-transcript-fork-error="" role="alert" style={{ color: "var(--semantic-color-text-negative)" }}>
					{status.error}
				</span>
			) : null}
		</>
	);
}
