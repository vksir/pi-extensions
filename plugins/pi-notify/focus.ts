// Whether any Pi Roam page on this origin has focus, for the `notifyWhenFocused` setting: every page holds an
// origin-wide Web Lock while its window has focus (released on blur or unload), and the notifier asks whether any
// page holds it. A browser without Web Locks falls back to this page's own focus (`document.hasFocus`).

import { useEffect } from "react";

/** The lock a focused page holds: any page holding it means a Pi page has focus. */
export const FOCUS_LOCK = "vksir.notify.focus";

/** Holds `FOCUS_LOCK` while this page has focus: released when the window looks away or the page unloads. */
export function useFocusHold(): void {
	useEffect(() => {
		const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
		if (locks === undefined) return;
		let release: (() => void) | undefined;
		let stopped = false;
		const hold = () => {
			if (stopped || release !== undefined || !document.hasFocus()) return;
			void locks
				.request(FOCUS_LOCK, () => {
					// Looked again when the lock comes: a blur while it waited means no hold at all.
					if (stopped || !document.hasFocus()) return;
					return new Promise<void>((resolve) => {
						release = resolve;
					});
				})
				.catch(() => {});
		};
		const letGo = () => {
			release?.();
			release = undefined;
		};
		hold();
		window.addEventListener("focus", hold);
		window.addEventListener("blur", letGo);
		return () => {
			stopped = true;
			window.removeEventListener("focus", hold);
			window.removeEventListener("blur", letGo);
			letGo();
		};
	}, []);
}

/** Whether any Pi page on this origin has focus now. */
export async function anyPiPageFocused(): Promise<boolean> {
	if (typeof document !== "undefined" && document.hasFocus()) return true;
	const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
	if (locks?.query === undefined) return false;
	try {
		const state = await locks.query();
		return [...(state.held ?? []), ...(state.pending ?? [])].some((lock) => lock.name === FOCUS_LOCK);
	} catch {
		return false;
	}
}
