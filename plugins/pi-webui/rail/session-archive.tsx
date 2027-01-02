// The archive button each session row carries just left of its ⋯ menu (Feature: quick archive from the rail): every
// session row the rail draws (in this plugin's Places tree and in the coding plugin's Pinned section) gets an
// `ArchiveIcon` button inside the row's end controls, shown with ⋯ on hover or focus. The coding plugin's
// `RailRowView` is internal (its menu controls are its own), so this watches the rail's DOM for session rows and portals
// the button into the row's own end control cell; the button sits left of ⋯ by flex order. Archiving a session is the
// same parent Move call the row menu's Archive item makes (`archiveWorkspace` with `archived: true`); when the row is
// the session the main area shows, the page leaves to the session's parent first, as the menu does.

import { IconButton } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	createPortal,
	useAction,
	useLinks,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useRef, useState } from "react";
import { messages as pluginMessages } from "../messages.ts";
import styles from "./rail.module.css";

/** What an archive button needs of a session row's DOM: its workspace and the end control cell to portal into. */
type SessionTarget = { readonly workspace: WorkspaceId; readonly host: HTMLElement };

/** What `ArchiveButton` reads of its session: its info (name and parent). */
const INFO = ["info"] as const;

/**
 * The archive buttons for every session row in the rail `model` draws: a hidden anchor scopes the watched DOM to
 * this rail, the observer keeps the targets in step as rows mount, move and leave, and each target's button portals
 * into the row's end controls. Desktop only: on a phone the row's ⋯ opens the sheet, which already offers Archive.
 */
export function SessionArchiveButtons({ model }: { readonly model: RailModel }) {
	const anchor = useRef<HTMLSpanElement>(null);
	const [targets, setTargets] = useState<readonly SessionTarget[]>([]);
	useEffect(() => {
		const root = anchor.current?.closest("[data-coding-rail]");
		if (!(root instanceof HTMLElement)) return;
		// The layout's breakpoint (a phone drawer below 48rem draws ⋯ as the end itself, no reveal cell to join).
		const desktop = window.matchMedia("(min-width: 48rem)");
		const scan = () => {
			if (!desktop.matches) {
				setTargets((prev) => (prev.length === 0 ? prev : []));
				return;
			}
			const found = new Map<WorkspaceId, SessionTarget>();
			for (const item of root.querySelectorAll<HTMLElement>(
				'[data-coding-item-of="session"], [data-coding-pinned-item]',
			)) {
				const workspace = item.querySelector<HTMLElement>("[data-coding-row]")?.getAttribute("data-coding-row");
				if (workspace === undefined || workspace === null || workspace === "") continue;
				const more = item.querySelector<HTMLElement>("[data-coding-more]");
				// The desktop row's ⋯ sits in its own reveal cell; the phone's ⋯ is the end itself (with a cell sibling).
				const host = more?.parentElement ?? null;
				if (host === null || host.querySelector("[data-coding-status]") !== null) continue;
				found.set(workspace as WorkspaceId, { workspace: workspace as WorkspaceId, host });
			}
			setTargets((prev) => {
				const next = [...found.values()];
				if (
					prev.length === next.length &&
					prev.every((each, at) => each.workspace === next[at]?.workspace && each.host === next[at]?.host)
				)
					return prev;
				return next;
			});
		};
		scan();
		const observer = new MutationObserver(scan);
		observer.observe(root, { childList: true, subtree: true });
		desktop.addEventListener("change", scan);
		return () => {
			observer.disconnect();
			desktop.removeEventListener("change", scan);
		};
	}, []);
	return (
		<>
			<span hidden data-webui-archive-anchor="" ref={anchor} />
			{targets.map((target) => (
				<ArchiveButton host={target.host} key={target.workspace} model={model} workspace={target.workspace} />
			))}
		</>
	);
}

/** One session row's archive button, portaled into the row's end controls beside ⋯ (left of it by CSS order). */
function ArchiveButton({
	workspace,
	host,
	model,
}: {
	readonly workspace: WorkspaceId;
	readonly host: HTMLElement;
	readonly model: RailModel;
}) {
	const { t } = useMessages(pluginMessages);
	const info = useWorkspace(workspace, INFO);
	const parent = info.kind === "ready" ? info.held.data.info.parent : null;
	const facts = model.source.useFacts(parent ?? undefined);
	const move = facts.kind === "ready" ? facts.value.may.move : undefined;
	const action = useAction();
	const links = useLinks();
	if (info.kind !== "ready" || move === undefined) return null;
	const name = info.held.data.info.name;
	const archive = () => {
		// Show the parent place first when this row is the session the main area shows, as the menu's Archive does.
		const current = [...document.querySelectorAll("[data-coding-row]")].some(
			(link) => link.getAttribute("data-coding-row") === workspace && link.getAttribute("aria-current") === "page",
		);
		if (current && parent !== null) links.replace({ kind: "workspace", workspace: parent });
		void action.run((ctx) => move.archiveWorkspace({ workspace, archived: true }, ctx));
	};
	return createPortal(
		<IconButton
			aria-label={t("archiveSession", name)}
			className={styles.archiveRowButton}
			data-webui-archive-session={workspace}
			density="compact"
			hierarchy="tertiary"
			onClick={archive}
		>
			<ArchiveIcon />
		</IconButton>,
		host,
	);
}
