// Notifications for finished tasks: the text shown, whether a finished task notifies now, and the browser
// notification a page shows on the reader's own machine. This file is page-safe (no Node imports).

import type { SettleEvent } from "./watcher.ts";

/** What a notification shows. */
export interface NotificationText {
	readonly title: string;
	readonly body: string;
}

/** The notification text of a finished task: pi-notify's title (`π - <name>`) and body (`Task Completed`). */
export function notificationText(event: SettleEvent): NotificationText {
	return { title: `π - ${event.name}`, body: "Task Completed" };
}

/** The settings deciding whether a finished task notifies: both on unless switched off. */
export interface NotifyChoice {
	readonly enabled: boolean;
	readonly notifyWhenFocused: boolean;
}

/**
 * Whether a finished task notifies now: notifications on, and either also while a Pi page has focus or no Pi page
 * has focus.
 */
export function shouldNotify(choice: NotifyChoice, piFocused: boolean): boolean {
	return choice.enabled && (choice.notifyWhenFocused || !piFocused);
}

/** The browser's permission for notifications, or `unsupported` where the Notification API is not available. */
export type Permission = NotificationPermission | "unsupported";

/** The page event a permission grant (`settings-form.tsx`) sends so the notifier reads the permission at once. */
export const PERMISSION_EVENT = "vksir.notify.permission";

/** The browser's notification permission now, or `unsupported`: the API is missing or the page is no secure context. */
export function currentPermission(): Permission {
	if (typeof Notification === "undefined" || globalThis.isSecureContext === false) return "unsupported";
	return Notification.permission;
}

/** The options of a finished task's browser notification: its text and a tag replacing an earlier one of the session. */
export function browserNotificationOptions(event: SettleEvent): NotificationOptions {
	return { body: notificationText(event).body, tag: `vksir.notify:${event.session}` };
}

/** What showing a browser notification needs: the browser's API, or a test's stand-in. */
export interface BrowserDeliveryEnv {
	readonly permission: Permission;
	readonly create: (title: string, options: NotificationOptions) => void;
}

/** Shows the browser notification of a finished task on this page's machine; answers whether it was shown. */
export function deliverBrowser(event: SettleEvent, env: BrowserDeliveryEnv): boolean {
	if (env.permission !== "granted") return false;
	const text = notificationText(event);
	env.create(text.title, browserNotificationOptions(event));
	return true;
}
