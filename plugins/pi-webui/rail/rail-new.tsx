// The rail's "+ New" row for the VK WebUI rail (Feature 2): a press opens the coding app's start screen at the rail's
// root, as the built-in MakeElsewhere entry does (`homePath(["~new", place], CodingApp)`), or the add sheet where the
// root makes no session; the ⋯ lists "New <kind>" for the kinds `Recommended` puts first there, then "New thing…", with
// the add sheet's `instead` opening a session's start screen (the built-in `useNewSession` is internal, so the map is
// made here). Desktop menu, phone row sheet. The compact rail's icon alone is the built-in `RailCompactTop`'s own.

import { Button, IconButton, Stack } from "@earendil-works/elanor-react";
import type { KindName, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp, messages, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ActionRow,
	AddIcon,
	AddThing,
	homePath,
	Menu,
	MoreHorizIcon,
	navigate,
	Recommended,
	RowList,
	RowSheet,
	useKindIcon,
	useMessages,
	useNames,
	useNarrowViewport,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import type { LevelFacts, RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { type ComponentType, useCallback, useMemo, useRef, useState } from "react";
import styles from "./rail.module.css";

/** One entry of the ⋯: a recommended kind (`kind`), or the add sheet's whole list (`any`). */
type NewEntry =
	| {
			readonly kind: "kind";
			readonly name: KindName;
			readonly title: string;
			readonly Icon: ComponentType;
	  }
	| { readonly kind: "any"; readonly title: string };

/** What the add sheet opens on: the root's whole list, or one kind's make form. */
type Adding = { readonly start: KindName | undefined };

/** The rail's "+ New" row: only shown when the reader can make something at the root. */
export function RailNew({ model }: { readonly model: RailModel }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const action = useNewAction(model);
	const entries = useEntries(action.root);
	if (!action.offered) return null;
	return (
		<Stack align="center" className={styles.top} direction="row">
			<Button
				className={styles.newAction}
				data-coding-new=""
				hierarchy="tertiary"
				iconStart={<AddIcon />}
				onClick={action.press}
			>
				<span className={styles.name} data-coding-new-label="">
					{t("new")}
				</span>
			</Button>
			{narrow ? (
				<PhoneMore entries={entries} onChoose={action.choose} />
			) : (
				<DesktopMore entries={entries} onChoose={action.choose} />
			)}
			{action.sheet}
		</Stack>
	);
}

/**
 * New at the rail's root: whether the reader may make anything there, a press (a session's start screen where the root
 * makes sessions, else the add sheet), a pick from the ⋯ and the add sheet while it is open.
 */
function useNewAction(model: RailModel) {
	const answer = model.source.useFacts(model.root);
	const root = answer.kind === "ready" ? answer.value : undefined;
	// The start screen's address, as the coding app's own MakeElsewhere entry opens it.
	const openStart = useCallback((place: WorkspaceId) => {
		navigate(homePath(["~new", place], CodingApp));
	}, []);
	// The add sheet's `instead`: a session's pick opens the start screen at the sheet's place, no make form.
	const newSession = useMemo<ReadonlyMap<KindName, (place: WorkspaceId) => void>>(
		() => new Map([[SessionWorkspace.name, openStart]]),
		[openStart],
	);
	const [adding, setAdding] = useState<Adding>();
	const startsSession = root?.makes.includes(SessionWorkspace.name) === true;
	return {
		root,
		offered: model.offersAny(root),
		startsSession,
		press: () => (startsSession ? openStart(model.root) : setAdding({ start: undefined })),
		// A pick: a session starts on the start screen, any other kind on the add sheet.
		choose: (entry: NewEntry) => {
			if (entry.kind === "kind" && entry.name === SessionWorkspace.name) openStart(model.root);
			else setAdding({ start: entry.kind === "kind" ? entry.name : undefined });
		},
		sheet:
			adding === undefined ? null : (
				<AddThing
					instead={newSession}
					onAdded={() => setAdding(undefined)}
					onClose={() => setAdding(undefined)}
					opens
					start={adding.start === undefined ? undefined : { kind: adding.start }}
					workspace={model.root}
				/>
			),
	};
}

/** The kinds whose entry has words of its own: a kind's title in `newKind` can't agree with the words around it. */
const OWN_WORDS: ReadonlyMap<KindName, "newSession" | "newProject"> = new Map([
	[SessionWorkspace.name, "newSession"],
	[Project.name, "newProject"],
]);

/**
 * The ⋯'s entries at the root (`root`, its facts): the kinds `Recommended` puts first there in the coding app that the
 * reader may make, in its order, then "New thing…"; one array while they stay.
 */
function useEntries(root: LevelFacts | undefined): readonly NewEntry[] {
	const { t } = useMessages(messages);
	const places = useRegistry(Recommended);
	const names = useNames();
	const iconOf = useKindIcon();
	const kind = root?.kind;
	const makes = root?.makes;
	return useMemo(() => {
		const kinds: KindName[] = [];
		for (const entry of kind === undefined ? [] : (places?.get(kind) ?? []))
			if (entry.app === undefined || entry.app === CodingApp)
				for (const { name } of entry.kinds)
					if (makes?.includes(name) === true && !kinds.includes(name)) kinds.push(name);
		const titleOf = (name: KindName) => {
			const own = OWN_WORDS.get(name);
			return own === undefined ? t("newKind", names.kind(name)) : t(own);
		};
		return [
			...kinds.map((name): NewEntry => ({ kind: "kind", name, title: titleOf(name), Icon: iconOf(name) })),
			{ kind: "any", title: t("newAny") },
		];
	}, [places, kind, makes, names, iconOf, t]);
}

/** An entry's key and marker. */
function keyOf(entry: NewEntry): string {
	return entry.kind === "kind" ? entry.name : "any";
}

/** The desktop's ⋯: a menu (Back closes it). */
function DesktopMore({
	entries,
	onChoose,
}: {
	readonly entries: readonly NewEntry[];
	readonly onChoose: (entry: NewEntry) => void;
}) {
	const { t } = useMessages(messages);
	// A pick that opens the add sheet: the menu's close leaves the focus to the sheet, not to its trigger.
	const toSheet = useRef(false);
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<IconButton
						aria-label={t("newMore")}
						className={styles.more}
						data-coding-new-more=""
						density="compact"
						hierarchy="tertiary"
					/>
				}
			>
				<MoreHorizIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup
						data-coding-new-menu=""
						finalFocus={(closeType) => {
							// As on a session row, a pointer dismissal leaves focus off the hidden ⋯.
							const back = !toSheet.current && (closeType === "keyboard" || closeType === "");
							toSheet.current = false;
							return back;
						}}
					>
						{entries.map((entry) => (
							<Menu.Item
								closeOnClick
								data-coding-new-entry={keyOf(entry)}
								icon={entry.kind === "kind" ? <entry.Icon /> : <AddIcon />}
								key={keyOf(entry)}
								onClick={() => {
									toSheet.current = !(entry.kind === "kind" && entry.name === SessionWorkspace.name);
									onChoose(entry);
								}}
							>
								{entry.title}
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

/**
 * The phone's ⋯: the row sheet. A session's start goes with the sheet open (the page takes its entry); the add sheet
 * opens once this sheet ended.
 */
function PhoneMore({
	entries,
	onChoose,
}: {
	readonly entries: readonly NewEntry[];
	readonly onChoose: (entry: NewEntry) => void;
}) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	// The entry whose add sheet opens once this sheet ended.
	const asked = useRef<NewEntry | undefined>(undefined);
	const ended = () => {
		setOpen(false);
		const entry = asked.current;
		asked.current = undefined;
		if (entry !== undefined) onChoose(entry);
	};
	return (
		<>
			<IconButton
				aria-label={t("newMore")}
				className={styles.touch}
				data-coding-new-more=""
				hierarchy="tertiary"
				onClick={() => setOpen(true)}
			>
				<MoreHorizIcon />
			</IconButton>
			{open ? (
				<RowSheet data={{ "data-coding-new-menu": "" }} Icon={AddIcon} line={null} onClose={ended} title={t("new")}>
					{({ close }) => (
						<RowList>
							{entries.map((entry) => (
								<ActionRow
									data={{ "data-coding-new-entry": keyOf(entry) }}
									Icon={entry.kind === "kind" ? entry.Icon : AddIcon}
									key={keyOf(entry)}
									label={entry.title}
									onChoose={() => {
										if (entry.kind === "kind" && entry.name === SessionWorkspace.name) onChoose(entry);
										else {
											asked.current = entry;
											close();
										}
									}}
									plain
								/>
							))}
						</RowList>
					)}
				</RowSheet>
			) : null}
		</>
	);
}
