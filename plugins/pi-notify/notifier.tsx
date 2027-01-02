// The page's notifier, a page hold (`pageHold`): it holds the watch Selection (`selection.ts`) for the page's life and
// shows a browser notification for every task that finished since the look before (`watcher.ts`); it renders nothing.
// It runs on every page, local or remote (any hostname): the browser notification pops on the machine showing the
// page, while the browser's permission is granted. Whether notifications are on is the `enabled` of the settings
// thing in effect at Pi (`contract.ts`), read while it loads and true where none is in effect there; its
// `notifyWhenFocused` (on by default) says whether a notification also shows while a Pi page has focus (`focus.ts`).
// Which tab notifies: the holder of the origin-wide lock (`leader.ts`); every tab keeps its own baseline. The
// browser's permission is asked for from the Settings part (`settings-form.tsx`), never from here.

import { PI_WORKSPACE, type SelectionRow, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { inEffectOf, useSelection, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { type NotifySettingsId, NotifySettingsKind } from "./contract.ts";
import { anyPiPageFocused, useFocusHold } from "./focus.ts";
import { useNotifierLeader } from "./leader.ts";
import { currentPermission, deliverBrowser, PERMISSION_EVENT, type Permission, shouldNotify } from "./notify.ts";
import { notifyPlugin } from "./plugin.ts";
import { Sessions } from "./selection.ts";
import { settleEvents, snapshot, type Watched, type WatchRow } from "./watcher.ts";

/** The watch list's screen: the page's own, not a history entry's, so one list serves the page wherever it goes. */
const SCREEN = notifyPlugin.id("watch");

/** The watch Selection's rows, as the person sees them: the sessions whose task the notifier follows. */
export function useWatchedSessions() {
	return useSelection(Sessions, { workspace: PI_WORKSPACE, screen: SCREEN });
}

/** The settings in effect at Pi the notifier reads; both on where none is in effect, undefined while loading. */
export interface NotifySettings {
	readonly enabled: boolean;
	readonly notifyWhenFocused: boolean;
}

/** The `enabled` and `notifyWhenFocused` of the VK Notify settings in effect at Pi (both on where none is in effect). */
export function useNotifySettings(): NotifySettings | undefined {
	const listed = useThings(PI_WORKSPACE, { kind: NotifySettingsKind });
	const row = listed.kind === "ready" ? inEffectOf(listed.rows, NotifySettingsKind.name) : undefined;
	const held = useThing(NotifySettingsKind, PI_WORKSPACE, row?.thing as NotifySettingsId | undefined, [
		"enabled",
		"notifyWhenFocused",
	]);
	if (listed.kind === "ready" && row === undefined) return { enabled: true, notifyWhenFocused: true };
	return held.kind === "ready"
		? { enabled: held.held.data.enabled, notifyWhenFocused: held.held.data.notifyWhenFocused }
		: undefined;
}

/** A row of the watch Selection as the rule reads it. */
function watchRow(row: SelectionRow<WorkspaceId>): WatchRow {
	return { session: sessionOf(row.row), name: row.name, summary: row.summary };
}

/** The browser's permission now, read again when the window is focused or a grant is made in the Settings part. */
function usePermission(): Permission {
	const [permission, setPermission] = useState<Permission>(currentPermission);
	useEffect(() => {
		const again = () => setPermission(currentPermission());
		window.addEventListener("focus", again);
		window.addEventListener(PERMISSION_EVENT, again);
		document.addEventListener("visibilitychange", again);
		return () => {
			window.removeEventListener("focus", again);
			window.removeEventListener(PERMISSION_EVENT, again);
			document.removeEventListener("visibilitychange", again);
		};
	}, []);
	return permission;
}

/** The page's notifier: renders nothing, notifies the person of finished tasks on this machine. */
export function Notifier() {
	if (typeof window === "undefined") return null;
	return <PageNotifier />;
}

/** The page's notifier (see the file's head). */
function PageNotifier() {
	const rows = useWatchedSessions();
	const settings = useNotifySettings();
	const enabled = settings?.enabled;
	const notifyWhenFocused = settings?.notifyWhenFocused;
	const leader = useNotifierLeader();
	const permission = usePermission();
	// The sessions as last looked at (`undefined`: the first look, which is the baseline and notifies nothing).
	const watched = useRef<Watched | undefined>(undefined);
	useFocusHold();

	useEffect(() => {
		if (rows.kind !== "ready") return;
		const next = snapshot(rows.rows.map(watchRow));
		const events = settleEvents(watched.current, next);
		watched.current = next;
		if (events.length === 0 || !leader || permission !== "granted") return;
		if (enabled === undefined || notifyWhenFocused === undefined) return;
		const choice = { enabled, notifyWhenFocused };
		if (!shouldNotify(choice, false)) return;
		const notify = () => {
			for (const event of events) {
				deliverBrowser(event, {
					permission,
					create: (title, options) => {
						new Notification(title, options);
					},
				});
			}
		};
		// On by default: show it at once, focused or not. Off: only while no Pi page has focus (the lock query is
		// asynchronous; the events of this look are kept until its answer).
		if (notifyWhenFocused) {
			notify();
			return;
		}
		void anyPiPageFocused().then((piFocused) => {
			if (shouldNotify(choice, piFocused)) notify();
		});
	}, [rows, enabled, notifyWhenFocused, leader, permission]);

	return null;
}
