// A fired cron job in a session's transcript (`vksir.cron.input`): the head (the job's id, its schedule in words, which
// fire it was and whether it is the catch-up of a fire due while the agent worked) and the prompt as it was written.
// The transcript draws the bubble and whose it is; the model reads the framed prompt (cron.ts's `framePrompt`), not
// this.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { CronInputData } from "./contract.ts";
import { cronToHumanFor } from "./cron.ts";
import { messages } from "./messages.ts";

/** A fired cron job's prompt in the transcript (see the file's head). */
export function CronInputCard({ entry }: EntryRendererProps<CronInputData>) {
	const { t, locale } = useMessages(messages);
	const { id, cron, prompt, fireCount, catchUp } = entry.data;
	const head =
		t("cardHead", id, cronToHumanFor(cron, locale), fireCount) + (catchUp === true ? ` · ${t("cardCatchUp")}` : "");
	return (
		<div data-cron-input={id} style={{ display: "grid", gap: 4 }}>
			<div data-cron-input-head>{head}</div>
			<pre data-cron-input-prompt style={{ margin: 0, whiteSpace: "pre-wrap", font: "inherit" }}>
				{prompt}
			</pre>
		</div>
	);
}
