// The watch Selection: the sessions the notifier follows for finished tasks. Registered on the server
// (`serveSelections`) and held by the page notifier under Pi (`PI_WORKSPACE`).

import { anyOf, attention, touchedWithin } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { notifyPlugin } from "./plugin.ts";

/** How long a session that is not working stays watched after its row last changed: a week. */
export const WATCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The sessions the notifier follows: those working now (any age) and those whose row changed within the last week,
 * working conversations first, newest first. Working first keeps a long-running task on the list's first page (the
 * notifier reads its first page however old its last message is; a task that just settled is the newest settled row,
 * right after the working ones.
 */
export const Sessions = notifyPlugin.selection("sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	where: anyOf(attention("working"), touchedWithin(WATCH_WINDOW_MS)),
	sort: [
		{ by: "summary", field: "busy", dir: "desc" },
		{ by: "touchedAt", dir: "desc" },
	],
});
