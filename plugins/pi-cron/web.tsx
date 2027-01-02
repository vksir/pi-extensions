// The cron plugin on the page: its Cron jobs side entry in a session's area (`SessionParts`, sidePart), its tools
// kind's page (`switchesPage`: its switches in Settings, and the session's cron jobs panel after them), the
// transcript's card of a fired job (`entryRenderer`), and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CalendarMonthIcon, CheckRow } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { composerPart, entryRenderer, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { CRON_SWITCHES, CronInput, CronToolsKind } from "./contract.ts";
import { CronPane } from "./contract.web.ts";
import { CronInputCard } from "./cron-card.tsx";
import { CronJobsPane, CronJobsPanel } from "./cron-jobs-panel.tsx";
import { CronSummary } from "./cron-summary.tsx";
import { messages } from "./messages.ts";
import { cronPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: CronPane,
			title: messages.message("paneTitle"),
			icon: CalendarMonthIcon,
			component: CronJobsPane,
			// The form's fields and the list stay while another view of the area shows.
			keepMounted: true,
		}),
	]);
	composerPart(self, { slot: "below", part: cronPlugin.id("summary"), component: CronSummary });
	switchesPage(self, CronToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: CalendarMonthIcon,
		switches: CRON_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			cron: { label: messages.message("toolCron"), line: messages.message("toolCronLine") },
		},
		// After the switches: the session's cron jobs, where the kind's face is opened at a session.
		more: CronJobsPanel,
	});
	// A fired job's input draws its card in the transcript.
	entryRenderer(self, CronInput, CronInputCard);
});
