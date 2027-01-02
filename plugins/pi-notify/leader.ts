// One tab on a remote browser notifies: the holder of an origin-wide Web Lock (`navigator.locks`) shows the browser's
// notifications, so two Pi Roam tabs open on the same remote Pi show one notification for one finished task, not two.
// The lock is held for the tab's life; when that tab closes, a tab waiting for the lock takes over (its next finished
// task is the first it shows: every tab keeps its own baseline of the sessions).

import { useEffect, useState } from "react";

/** The lock's name: one per origin, the same in every Pi Roam tab. */
export const NOTIFY_LOCK = "vksir.notify";

/** Whether this tab is the one that shows browser notifications. */
export function useNotifierLeader(): boolean {
	const [leader, setLeader] = useState(false);
	useEffect(() => {
		const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
		// No Web Locks (or a request refused): every tab notifies; the notification's tag still folds one session's.
		if (locks === undefined) {
			setLeader(true);
			return;
		}
		let stopped = false;
		let release: (() => void) | undefined;
		void locks
			.request(NOTIFY_LOCK, () => {
				if (stopped) return;
				setLeader(true);
				return new Promise<void>((resolve) => {
					release = resolve;
				});
			})
			.catch(() => {
				if (!stopped) setLeader(true);
			});
		return () => {
			stopped = true;
			release?.();
		};
	}, []);
	return leader;
}
