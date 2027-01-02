// Notifications for finished tasks (`notify.ts`): the text is pi-notify's (`π - <name>`, `Task Completed`); the page's
// browser notification (with the browser's permission granted, tagged by session).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	browserNotificationOptions,
	currentPermission,
	deliverBrowser,
	notificationText,
	shouldNotify,
} from "../notify.ts";
import type { SettleEvent } from "../watcher.ts";

const SETTLED: SettleEvent = { session: "s1" as SessionId, name: "Fix login" };

describe("notificationText", () => {
	it("shows the session in the title and pi-notify's body", () => {
		assert.deepEqual(notificationText(SETTLED), { title: "π - Fix login", body: "Task Completed" });
	});
});

describe("shouldNotify", () => {
	it("notifies with the notification switch on, even while Pi has focus by default", () => {
		assert.equal(shouldNotify({ enabled: true, notifyWhenFocused: true }, true), true);
		assert.equal(shouldNotify({ enabled: true, notifyWhenFocused: true }, false), true);
	});

	it("stays quiet with notifications off, focused or not", () => {
		assert.equal(shouldNotify({ enabled: false, notifyWhenFocused: true }, true), false);
		assert.equal(shouldNotify({ enabled: false, notifyWhenFocused: false }, false), false);
	});

	it("notifies only in the background when notifyWhenFocused is off", () => {
		assert.equal(shouldNotify({ enabled: true, notifyWhenFocused: false }, true), false);
		assert.equal(shouldNotify({ enabled: true, notifyWhenFocused: false }, false), true);
	});
});

describe("browser notifications", () => {
	it("tags the notification by session and shows pi-notify's text", () => {
		assert.deepEqual(browserNotificationOptions(SETTLED), {
			body: "Task Completed",
			tag: "vksir.notify:s1",
		});
	});

	it("creates the notification only with the browser's permission granted", () => {
		const shown: { title: string; options: NotificationOptions }[] = [];
		const create = (title: string, options: NotificationOptions) => {
			shown.push({ title, options });
		};
		assert.equal(deliverBrowser(SETTLED, { permission: "granted", create }), true);
		assert.deepEqual(shown, [
			{ title: "π - Fix login", options: { body: "Task Completed", tag: "vksir.notify:s1" } },
		]);
		assert.equal(deliverBrowser(SETTLED, { permission: "default", create }), false);
		assert.equal(deliverBrowser(SETTLED, { permission: "denied", create }), false);
		assert.equal(deliverBrowser(SETTLED, { permission: "unsupported", create }), false);
		assert.equal(shown.length, 1, "no notification without the permission");
	});

	it("answers the browser's permission, or unsupported where the API is missing or insecure", () => {
		const saved = Object.getOwnPropertyDescriptor(globalThis, "Notification");
		const savedSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
		try {
			Object.defineProperty(globalThis, "Notification", { configurable: true, value: undefined, writable: true });
			assert.equal(currentPermission(), "unsupported");
			Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: false, writable: true });
			Object.defineProperty(globalThis, "Notification", {
				configurable: true,
				value: { permission: "granted" },
				writable: true,
			});
			assert.equal(currentPermission(), "unsupported");
			Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: true, writable: true });
			assert.equal(currentPermission(), "granted");
			Object.defineProperty(globalThis, "Notification", {
				configurable: true,
				value: { permission: "denied" },
				writable: true,
			});
			assert.equal(currentPermission(), "denied");
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globalThis, "Notification");
			else Object.defineProperty(globalThis, "Notification", saved);
			if (savedSecure === undefined) Reflect.deleteProperty(globalThis, "isSecureContext");
			else Object.defineProperty(globalThis, "isSecureContext", savedSecure);
		}
	});
});
