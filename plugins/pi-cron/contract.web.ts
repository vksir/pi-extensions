// The cron plugin's web contract (`@earendil-works/pi-roam/v1/web` side): the Cron jobs side entry's token, declared in
// its own file so a page part can open it (`useSessionSide().open(CronPane, undefined)`) without the server loading
// page code.

import { plugin } from "@earendil-works/pi-roam/v1/web";

/** The plugin's names on the page: its side entry's token. */
const cronWeb = plugin("vksir.cron");

/**
 * A session's cron jobs, a side entry of `SessionParts`: the session's `+` menu offers it, and it opens as a tab of
 * the session's area (beside the conversation by default). No piece of its own: it always shows the session's own
 * jobs.
 */
export const CronPane = cronWeb.sidePart<undefined>("jobs");
