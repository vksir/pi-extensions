// The plugin's own names its page and server facets share: a session's cron jobs as its Settings panel shows and
// changes them (`SessionCron`), and the objects behind the agents' tool and the scheduler (`Cron`, `CronStore`, in
// own.server.ts). Not in a contract: only the plugin's own facets hold them.

import { arr, bool, method, obj, opt, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { CronJobId, CronNote, JobView, PROMPT_MAX, SCHEDULE_MAX } from "./contract.ts";
import { cronPlugin } from "./plugin.ts";

/** What the panel's add form hands the server: its schedule text (may be empty: the default 15m), its prompt, whether it repeats. */
export const PanelCreate = obj({
	schedule: str({ max: SCHEDULE_MAX }),
	prompt: str({ max: PROMPT_MAX }),
	recurring: bool(),
});

/** What the panel's create answers: the job made, how an interval's rounding went, and whether the default interval was used. */
export const PanelCreated = obj({ job: JobView, note: opt(CronNote), defaulted: bool() });

/** What a delete of the panel hands the server. */
export const PanelRemove = obj({ id: CronJobId });

/**
 * Session `session`'s cron jobs for whoever is present there (`jobs`, live, soonest fire first): read by anyone
 * present at the session, and changed (Edit: `create`, `remove`) by people at Editor there (its Rename tick). A
 * workspace of another kind has none, and is denied alike with a session the caller is not in (no existence oracle).
 */
export const SessionCron = cronPlugin.remote("session-cron", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { jobs: arr(JobView) },
	methods: {
		create: method(PanelCreate, PanelCreated),
		remove: method(PanelRemove, obj({ deleted: bool() })),
	},
	ticks: { edit: { gives: ["create", "remove"] } },
});
