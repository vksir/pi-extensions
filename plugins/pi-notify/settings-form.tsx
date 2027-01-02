// The settings kind's Settings part: the task-notification switch and the "while Pi is focused" switch (the kind's
// `enabled` and `notifyWhenFocused`, saved at once with `set`), and the browser's permission for notifications (read
// in this browser, never stored). With the permission granted and notifications on, the page shows the browser
// notification on this machine.
//
// ASCII (the Settings face, for a caller with Edit):
//   Task notifications                                                  [ on ]
//     Show a browser notification when a session's agent finishes its task, while a Pi page is open here.
//   Notify while Pi is focused                                          [ on ]
//     Show notifications even while a Pi page is in the foreground.
//   Browser notifications                                                             [ Enable browser notifications ]
//     The browser asks once for this Pi's address.

import { Button } from "@earendil-works/elanor-react";
import {
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { NotifySettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { currentPermission, PERMISSION_EVENT, type Permission } from "./notify.ts";

/** What the Settings part reads: the read tick's members (`web.tsx`). */
export const SETTINGS_READ = ["enabled", "notifyWhenFocused"] as const;

/** The Settings part: the switches `enabled` and `notifyWhenFocused`, and the browser's permission. */
export function NotifySettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof NotifySettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const enabled = held.data.enabled;
	const notifyWhenFocused = held.data.notifyWhenFocused;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [permission, setPermission] = useState<Permission>(currentPermission);
	// The person may change the permission in the browser's site settings and come back: read it again when the window
	// is back.
	useEffect(() => {
		const again = () => setPermission(currentPermission());
		window.addEventListener("focus", again);
		return () => window.removeEventListener("focus", again);
	}, []);
	const allow = async () => {
		if (typeof Notification === "undefined") return;
		const next = await Notification.requestPermission();
		setPermission(next);
		window.dispatchEvent(new Event(PERMISSION_EVENT));
	};
	return (
		<RowList data={{ "data-notify-settings": "" }}>
			<SwitchRow
				checked={enabled}
				data={{ "data-notify-enabled": String(enabled) }}
				description={t("enabledHint")}
				label={t("enabled")}
				onChange={
					edit === undefined ? undefined : (next) => void action.run((ctx) => edit.set({ enabled: next }, ctx))
				}
			/>
			<SwitchRow
				checked={notifyWhenFocused}
				data={{ "data-notify-when-focused": String(notifyWhenFocused) }}
				description={t("notifyWhenFocusedHint")}
				label={t("notifyWhenFocused")}
				onChange={
					edit === undefined
						? undefined
						: (next) => void action.run((ctx) => edit.set({ notifyWhenFocused: next }, ctx))
				}
			/>
			<BrowserPermissionRow permission={permission} onAllow={() => void allow()} />
		</RowList>
	);
}

/** The browser's permission on a remote page: its state, or the button that asks for it. */
export function BrowserPermissionRow({
	permission,
	onAllow,
}: {
	readonly permission: Permission;
	readonly onAllow: () => void;
}) {
	const { t } = useMessages(messages);
	const data = { "data-notify-permission": permission };
	switch (permission) {
		case "granted":
			return <ValueRow data={data} label={t("permission")} value={t("allowed")} />;
		case "denied":
			return <ValueRow data={data} description={t("deniedHint")} label={t("permission")} value={t("denied")} />;
		case "unsupported":
			return (
				<ValueRow data={data} description={t("unsupportedHint")} label={t("permission")} value={t("unsupported")} />
			);
		default:
			return (
				<ValueRow
					control={
						<Button density="compact" hierarchy="secondary" onClick={onAllow}>
							{t("allow")}
						</Button>
					}
					data={data}
					description={t("permissionHint")}
					label={t("permission")}
				/>
			);
	}
}
