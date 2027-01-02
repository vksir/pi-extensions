// The VK WebUI rail's Places section replacing the coding plugin's built-in one (Feature 2): the same tree of open
// levels (places and sessions, a level's things as the rail's switch shows them), except that each level's sessions
// are grouped by the folder their main conversation works in. A level draws content things, then its session groups
// (each folder heading on the level's own grid, its sessions nested one level deeper), then its places, then its foot.
// Rows still draw through the built-in `RailRowView` token, so selection, menus, drags, marks and times stay.
//
// The built-in Archive section and Pinned section still come from `model.sections`; the tree leaves out the sessions
// the person pinned by reading the coding plugin's Pinned mark itself (the built-in Pinned section's report context is
// private). Folds that the built-in kept in page slots (things groups, inherited and disabled things) are local state
// here; folder groups default to open.

import { Button, SideNavigation, Text } from "@earendil-works/elanor-react";
import { type ChildRow, sessionOf, thingsMessages, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	type GroupedRows,
	KeyboardArrowDownIcon,
	MenuIcon,
	SubdirectoryArrowRightIcon,
	useMessages,
	VisibilityOffIcon,
} from "@earendil-works/pi-roam/v1/web";
import {
	type HeldLevel,
	type LevelAnswer,
	type LevelModel,
	type LevelThings,
	type RailModel,
	type RailRow,
	RailRowView,
} from "@earendil-works/pi-roam/v1/web/coding";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComponentType,
	type CSSProperties,
	createContext,
	memo,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useMemo,
	useState,
} from "react";
import { groupSessionsByFolder, type SessionFolder, type SessionFolderGroup } from "./grouping.ts";
import styles from "./rail.module.css";

/** How a level stands in the rail (the rail model's `Opening`). */
type Opening = ReturnType<RailModel["state"]["useOpening"]>;

/** A thing's row in the rail (the rail model's `ThingRow`). */
type ThingRow = Extract<RailRow, { readonly kind: "thing" }>;

/** A group of a level's things (the rail model's `ThingGroup`). */
type ThingGroup = GroupedRows<ThingRow>;

/** The coding plugin's Pinned mark name (`pi.coding.pinned`), read on a child row's presence. */
const PINNED_MARK = "pi.coding.pinned";

/** Whether child row `row` carries the person's Pinned mark (the Pinned section draws it then). */
function isPinnedChild(row: ChildRow): boolean {
	return row.presence.kind === "present" && row.presence.marks[PINNED_MARK] === true;
}

/** The tree from the rail's root (this plugin's replacement for the built-in Places section). */
export function GroupedPlacesSection({
	root,
	model,
}: {
	readonly root: WorkspaceId;
	readonly model: RailModel;
}): ReactNode {
	return (
		<nav data-coding-places={root}>
			<OwnLevel model={model} path={model.rootPath} workspace={root} />
		</nav>
	);
}

/** An open place with no rows says why, where its rows would start. */
function EmptyNote({ inPinned }: { readonly inPinned: number }) {
	const { t } = useMessages(messages);
	const marker = inPinned > 0 ? { "data-coding-pinned-note": "" } : { "data-coding-empty-note": "" };
	return (
		<Text className={styles.quiet} {...marker}>
			{inPinned > 0 ? t("inPinned", inPinned) : t("nothingHere")}
		</Text>
	);
}

/** An open level no row holds (the root, an inert level): it holds its `Workspace` with its children. */
function OwnLevel({
	workspace,
	path,
	model,
}: {
	readonly workspace: WorkspaceId;
	readonly path: readonly WorkspaceId[];
	readonly model: RailModel;
}) {
	return <LevelOf answer={model.source.useLevel(workspace, path)} model={model} />;
}

type PlaceLevelProps = {
	readonly row: RailRow & { readonly kind: "workspace" };
	readonly model: RailModel;
};

/**
 * Keep the reader that opened the level until it folds. If the address reaches a manually expanded place, switching
 * readers would remount its rows and lose the rename started by the same double click.
 */
function OpenLevel({ opening, row, model }: PlaceLevelProps & { readonly opening: Exclude<Opening, "folded"> }) {
	const [openedBy] = useState(opening);
	return openedBy === "path" ? <PathLevel model={model} row={row} /> : <RowLevel model={model} row={row} />;
}

/** An open present place the person opened: its row holds its `Workspace` already; this watches its children. */
function RowLevel({ row, model }: PlaceLevelProps) {
	return <LevelOf answer={model.source.useRowLevel(row.workspace, row.path)} model={model} />;
}

/** An open present place the address's path opened: its children read, so its first answer carries them. */
function PathLevel({ row, model }: PlaceLevelProps) {
	return <LevelOf answer={model.source.usePathLevel(row.workspace, row.path)} model={model} />;
}

/** An open level as its source answers it: nothing while on its way, "Not available" refused, its words failed. */
function LevelOf({ answer, model }: { readonly answer: LevelAnswer<HeldLevel>; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	switch (answer.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <Text className={styles.quiet}>{answer.why ?? t("notAvailable")}</Text>;
		case "failed":
			return <ErrorLine text={answer.error} />;
		case "ready":
			return <TreeLevel level={answer.value} model={model} />;
	}
}

/**
 * The tree holds the full list too, so it sees a pinned session's mark. Keep the visible children by identity: a
 * change to a row the level doesn't show must not draw it or sort its rows again.
 */
function TreeLevel({ level, model }: { readonly level: HeldLevel; readonly model: RailModel }) {
	const { children: all, path, present } = level;
	const visible = useMemo(
		() => all?.filter((row) => row.kind !== SessionWorkspace.name || !isPinnedChild(row)),
		[all],
	);
	const [kept, setKept] = useState<readonly ChildRow[] | undefined>(visible);
	const same =
		visible === kept ||
		(visible !== undefined && kept?.length === visible.length && visible.every((child, i) => child === kept[i]));
	if (!same) setKept(visible);
	const children = same ? kept : visible;
	const held = useMemo(() => ({ path, present, children }), [path, present, children]);
	const inPinned = (all?.length ?? 0) - (children?.length ?? 0);
	return <LevelView held={held} inPinned={inPinned} model={model} />;
}

/**
 * The rows of a held level: a present level's content first (unless the rail shows no things), its session groups,
 * its places, then a present level's foot (`LevelFoot`, or its empty note alone with no things shown). One tree
 * whether the level is present or not, so a level turning inert keeps its rows mounted. Rendered again only for its
 * own level's change.
 */
const LevelView = memo(function LevelView({
	held,
	inPinned,
	model,
}: {
	readonly held: HeldLevel;
	readonly inPinned: number;
	readonly model: RailModel;
}) {
	const level = model.level(held);
	const item = (row: RailRow) => <WorkspaceItem key={rowKey(row)} model={model} row={row} />;
	const things = held.present && model.thingsShown !== "none";
	// A quiet rule between a level's session folder groups and its places (Global's projects, a place's sub-places).
	const divider = level.sessions.length > 0 && level.places.length > 0;
	return (
		<SideNavigation.Root className={styles.level} data-coding-level={level.workspace}>
			<SideNavigation.List>
				{things ? <ContentItems held={held} model={model} /> : null}
				<GroupedSessions model={model} rows={level.sessions} />
				{divider ? (
					<li aria-hidden="true" className={styles.dividerItem} data-webui-divider="">
						<span className={styles.dividerLine} />
					</li>
				) : null}
				{level.places.map(item)}
			</SideNavigation.List>
			{things ? (
				<LevelFoot held={held} inPinned={inPinned} level={level} model={model} />
			) : held.present ? (
				emptyNote(held, level, model, inPinned, 0)
			) : null}
		</SideNavigation.Root>
	);
});

/**
 * A present level's things as the model groups them from what the level source holds (its listing, the kinds' data):
 * held while the rail shows things, its content too; its items share the one hold.
 */
function useLevelThings(held: HeldLevel, model: RailModel): LevelThings {
	const workspace = held.path.at(-1)!;
	return model.things(workspace, held.path, model.source.useThings(workspace), model.source.useGrouping());
}

/** A present level's content (things of a kind with a view of its own), at the top of its rows. */
function ContentItems({ held, model }: { readonly held: HeldLevel; readonly model: RailModel }) {
	const things = useLevelThings(held, model);
	if (things.kind !== "ready") return null;
	return things.content.map((row) => <ThingItem key={row.thing} model={model} row={row} />);
}

/**
 * A present level's foot while the rail shows things: with all of them its other things; a place below the root with
 * nothing to show its `EmptyNote` (only where it has no things shown either).
 */
function LevelFoot({
	held,
	level,
	inPinned,
	model,
}: {
	readonly held: HeldLevel;
	readonly level: LevelModel;
	readonly inPinned: number;
	readonly model: RailModel;
}) {
	const things = useLevelThings(held, model);
	const none = emptyNote(held, level, model, inPinned, things.kind === "ready" ? things.content.length : 0);
	if (model.thingsShown !== "all") return none;
	return <LevelThingsGroup model={model} none={none} path={held.path} things={things} />;
}

/**
 * The note of a present place below the root with nothing to show: no sessions, places or `content` (children not
 * read yet are no answer); else nothing.
 */
function emptyNote(held: HeldLevel, level: LevelModel, model: RailModel, inPinned: number, content: number): ReactNode {
	const empty =
		held.children !== undefined &&
		level.workspace !== model.root &&
		level.sessions.length + level.places.length + content === 0;
	return empty ? <EmptyNote inPinned={inPinned} /> : null;
}

/**
 * An open level's things but its content (things on), after its places, at its rows' indent: at the root a group
 * under its label ("Global"), below it a group with no label shown (its indent says whose they are; "Things" names it
 * to assistive technology); `none` where the level has none (an empty place's note, else nothing).
 */
function LevelThingsGroup({
	path,
	things,
	model,
	none,
}: {
	readonly path: readonly WorkspaceId[];
	readonly things: LevelThings;
	readonly model: RailModel;
	readonly none: ReactNode;
}) {
	const { t } = useMessages(messages);
	const rootLabel = useMessages(thingsMessages).t("root");
	const label = useId();
	if (things.kind === "ready" && things.here.length + things.aboveCount + things.hidden.length === 0) return none;
	const atRoot = path.length === 1;
	return (
		<SideNavigation.Group
			aria-label={atRoot ? undefined : t("things")}
			aria-labelledby={atRoot ? label : undefined}
			className={styles.things}
			role="group"
		>
			{atRoot ? (
				<SideNavigation.GroupLabel className={styles.groupLabel} data-coding-things-label="" id={label}>
					{/* Pi, the top of every path: its one word (names.md, "The root on the page"). */}
					{rootLabel}
				</SideNavigation.GroupLabel>
			) : null}
			<SideNavigation.List>
				<ThingRows model={model} things={things} />
			</SideNavigation.List>
		</SideNavigation.Group>
	);
}

/** A row's key: its workspace's or its thing's id. */
function rowKey(row: RailRow): string {
	return row.kind === "workspace" ? row.workspace : row.thing;
}

/**
 * A workspace's item: its row, and below it its level (a present place's while open, an inert place's always; a
 * session's own things while open with things on).
 */
const WorkspaceItem = memo(function WorkspaceItem({
	row,
	model,
}: {
	readonly row: RailRow;
	readonly model: RailModel;
}) {
	const session = row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name;
	return (
		<SideNavigation.Item data-coding-item={rowKey(row)} data-coding-item-of={session ? "session" : "place"}>
			<RailRowView model={model} row={row} />
			{row.kind === "workspace" ? <Below model={model} row={row} /> : null}
		</SideNavigation.Item>
	);
});

/** What shows below a workspace's row: its level while open (see `WorkspaceItem`), nothing while folded. */
function Below({ row, model }: PlaceLevelProps) {
	const opening = model.state.useOpening(row.workspace);
	if (row.presence.kind === "inert")
		return (
			<Nested>
				<OwnLevel model={model} path={row.path} workspace={row.workspace} />
			</Nested>
		);
	if (!model.folds(row) || opening === "folded") return null;
	return (
		<Nested>
			{row.workspaceKind === SessionWorkspace.name ? (
				<SessionThingsLevel model={model} row={row} />
			) : (
				<OpenLevel model={model} opening={opening} row={row} />
			)}
		</Nested>
	);
}

/**
 * An open session's own things (things on), by group as a place's, from its listing held while it is open; an empty
 * session says so where a thing's name would start, quieter than a row, so it never reads as a session.
 */
function SessionThingsLevel({ row, model }: PlaceLevelProps) {
	const { t } = useMessages(messages);
	const things = model.sessionThings(
		row.workspace,
		row.path,
		model.source.useThings(row.workspace),
		model.source.useGrouping(),
	);
	if (things.kind === "ready" && things.content.length + things.here.length === 0)
		return (
			<Text className={`${styles.quiet} ${styles.sessionNote}`} data-coding-empty-note="">
				{t("noThings")}
			</Text>
		);
	return (
		<SideNavigation.Root className={styles.level} data-coding-level={row.workspace}>
			<SideNavigation.List>
				{things.kind === "ready"
					? things.content.map((each) => <ThingItem key={each.thing} model={model} row={each} />)
					: null}
				<ThingRows model={model} things={things} />
			</SideNavigation.List>
		</SideNavigation.Root>
	);
}

/** How many levels in a block of the rail stands (0: the root's rows), each `Nested` block one more. */
const Depth = createContext(0);

/**
 * One level below the block it stands in: its depth for the rows inside it, also as `--rail-depth` for the CSS. A row
 * indents by its own padding (rail.module.css `.line`), not by its block's, so its fill spans the rail's whole width at
 * every depth.
 */
function useNested(): { readonly depth: number; readonly style: CSSProperties } {
	const depth = useContext(Depth) + 1;
	// A custom property: React sets it as given; CSSProperties has no field for it.
	return { depth, style: { "--rail-depth": depth } as CSSProperties };
}

/** What opens below a row, one level in (see `useNested`). */
function Nested({ children }: { readonly children: ReactNode }) {
	const { depth, style } = useNested();
	return (
		<div style={style}>
			<Depth value={depth}>{children}</Depth>
		</div>
	);
}

/** What a session's folder lookup settled on: its folder, `null` (nowhere or not readable), or absent while loading. */
type Located = SessionFolder | null;

/** Whether two settled lookups say the same folder (by fields; absent differs from `null`). */
function sameLocation(a: Located | undefined, b: Located | undefined): boolean {
	if (a === undefined || b === undefined || a === null || b === null) return a === b;
	return a.machine === b.machine && a.folder === b.folder;
}

/**
 * A level's sessions grouped by the folder their main conversation works in: one folder group per machine and folder
 * (sorted by path), each loose row shown directly (loading, nowhere or unreadable), never dropped. A hidden probe per
 * session keeps its location live and reports it here.
 */
function GroupedSessions({ rows, model }: { readonly rows: readonly RailRow[]; readonly model: RailModel }) {
	const [locations, setLocations] = useState<ReadonlyMap<WorkspaceId, Located>>(() => new Map());
	const report = useCallback((workspace: WorkspaceId, where: Located) => {
		setLocations((prev) => {
			const current = prev.get(workspace);
			if (sameLocation(current, where)) return prev;
			const next = new Map(prev);
			next.set(workspace, where);
			return next;
		});
	}, []);
	const grouped = useMemo(
		() => groupSessionsByFolder(rows, (row) => (row.kind === "workspace" ? locations.get(row.workspace) : null)),
		[rows, locations],
	);
	return (
		<>
			{rows.map((row) =>
				row.kind === "workspace" ? (
					<LocationProbe
						key={`location:${row.workspace}`}
						onLocated={report}
						resolved={locations.get(row.workspace)}
						workspace={row.workspace}
					/>
				) : null,
			)}
			{grouped.groups.map((group) => (
				<FolderGroup group={group} key={group.key} model={model} />
			))}
			{grouped.loose.map((row) => (
				<WorkspaceItem key={rowKey(row)} model={model} row={row} />
			))}
		</>
	);
}

/**
 * A hidden resolver for one session row: reads the main conversation's location (`useConversationLocation`), reporting
 * its machine and folder once ready, `null` when it works nowhere or can't be read, and nothing while loading. Kept
 * mounted while the level shows so a move updates the group.
 */
function LocationProbe({
	workspace,
	resolved,
	onLocated,
}: {
	readonly workspace: WorkspaceId;
	readonly resolved: Located | undefined;
	readonly onLocated: (workspace: WorkspaceId, where: Located) => void;
}) {
	const where = useConversationLocation(sessionOf(workspace), undefined);
	const next: Located | undefined =
		where.kind === "ready"
			? where.chosen === null
				? null
				: { machine: where.chosen.machine, folder: where.chosen.folder }
			: where.kind === "loading"
				? undefined
				: null;
	const settled = next !== undefined;
	const machine = next?.machine;
	const folder = next?.folder;
	useEffect(() => {
		if (!settled) return;
		const value: Located = machine === undefined || folder === undefined ? null : { machine, folder };
		if (!sameLocation(resolved, value)) onLocated(workspace, value);
	}, [settled, machine, folder, workspace, resolved, onLocated]);
	return null;
}

/**
 * One folder group in a level's list: its heading on the parent level's grid (folder icon, folder title, chevron, the
 * full path as its tooltip), and while open its sessions nested one level deeper in a side navigation list of their
 * own, so each built-in row indents by one more `--rail-depth`. Open by default.
 */
function FolderGroup({ group, model }: { readonly group: SessionFolderGroup<RailRow>; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(true);
	const title = group.title;
	return (
		<SideNavigation.Item data-webui-group={group.folder} data-webui-group-machine={group.machine}>
			<Button
				aria-expanded={open}
				aria-label={open ? t("collapse", title) : t("expand", title)}
				className={`${styles.line} ${styles.foldLine} ${styles.groupHeader}`}
				data-webui-group-header={group.folder}
				data-webui-group-header-machine={group.machine}
				hierarchy="tertiary"
				onClick={() => setOpen((value) => !value)}
				title={group.folder}
			>
				<span className={styles.lead}>
					<MenuIcon />
				</span>
				<span className={styles.name} data-webui-group-title="">
					{title}
				</span>
				<span className={styles.foldEnd}>
					<span aria-hidden className={styles.chevron}>
						<KeyboardArrowDownIcon />
					</span>
				</span>
			</Button>
			{open ? (
				<Nested>
					<SideNavigation.Root
						className={styles.level}
						data-webui-group-level={group.folder}
						data-webui-group-level-machine={group.machine}
					>
						<SideNavigation.List>
							{group.rows.map((row) => (
								<WorkspaceItem key={rowKey(row)} model={model} row={row} />
							))}
						</SideNavigation.List>
					</SideNavigation.Root>
				</Nested>
			) : null}
		</SideNavigation.Item>
	);
}

/**
 * A level's things: here by group, then those inherited and the disabled ones, each behind a fold; a line while they
 * load or failed.
 */
function ThingRows({ things, model }: { readonly things: LevelThings; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	if (things.kind === "loading")
		return (
			<SideNavigation.Item>
				<Text className={styles.quiet}>{t("loadingThings")}</Text>
			</SideNavigation.Item>
		);
	if (things.kind === "failed")
		return (
			<SideNavigation.Item>
				<ErrorLine text={`${t("thingsFailed")} ${things.error}`} />
			</SideNavigation.Item>
		);
	return (
		<>
			{things.here.map((group) => (
				<GroupItems group={group} key={group.group.key} model={model} />
			))}
			{things.aboveCount === 0 ? null : (
				<Fold count={things.aboveCount} fold="above">
					{things.above.map((group) => (
						<GroupItems folded="above" group={group} key={group.group.key} model={model} />
					))}
				</Fold>
			)}
			{things.hidden.length === 0 ? null : (
				<Fold count={things.hidden.length} fold="hidden">
					{things.hidden.map((row) => (
						<ThingItem folded="hidden" key={row.thing} model={model} row={row} />
					))}
				</Fold>
			)}
		</>
	);
}

/**
 * A group of things: one thing its row; more a fold line (its kind's or heading's icon, its title, its count) opening
 * their rows below it, nested. `folded`: the fold the group sits behind (its rows marked with it). Folded by default,
 * as the built-in rail folds it.
 */
function GroupItems({
	group: { group, rows },
	model,
	folded,
}: {
	readonly group: ThingGroup;
	readonly model: RailModel;
	readonly folded?: "above";
}) {
	const [open, setOpen] = useState(false);
	const [only] = rows;
	// Keyed by its thing: another thing alone in the group is another item (no menu or dialog state of the first).
	if (rows.length === 1 && only !== undefined)
		return <ThingItem folded={folded} key={only.thing} model={model} row={only} />;
	return (
		<SideNavigation.Item data-coding-folded={folded} data-coding-group-item={group.key}>
			<FoldLine
				count={rows.length}
				data={{ "data-coding-things-group": group.key }}
				Icon={group.icon}
				nameData={{ "data-coding-group-name": group.key }}
				onToggle={setOpen}
				open={open}
				title={group.title}
			/>
			{open ? (
				<Nested>
					<SideNavigation.List>
						{rows.map((row) => (
							<ThingItem folded={folded} key={row.thing} model={model} row={row} />
						))}
					</SideNavigation.List>
				</Nested>
			) : null}
		</SideNavigation.Item>
	);
}

/** A thing's item: its row (`folded`: the fold it sits behind). */
function ThingItem({
	row,
	model,
	folded,
}: {
	readonly row: ThingRow;
	readonly model: RailModel;
	readonly folded?: "above" | "hidden";
}) {
	return (
		<SideNavigation.Item data-coding-folded={folded} data-coding-item={row.thing}>
			<RailRowView model={model} row={row} />
		</SideNavigation.Item>
	);
}

/**
 * One fold of a level's things, a fold line ("Inherited", "Disabled", with their count), drawing `children` below it,
 * nested, while open, all of it muted (rail.module.css `.muted`); `fold` names it, its icon and its title, also for
 * tests (`data-coding-things-fold` on its line). Folded by default, as the built-in rail folds it.
 */
function Fold({
	fold,
	count,
	children,
}: {
	readonly fold: keyof typeof FOLDS;
	readonly count: number;
	readonly children: ReactNode;
}) {
	const { t } = useMessages(messages);
	const { Icon, title } = FOLDS[fold];
	const [open, setOpen] = useState(false);
	return (
		<SideNavigation.Item className={styles.muted}>
			<FoldLine
				count={count}
				data={{ "data-coding-things-fold": fold }}
				Icon={Icon}
				nameData={{ "data-coding-things-fold-name": fold }}
				onToggle={setOpen}
				open={open}
				title={t(title)}
			/>
			{open ? (
				<Nested>
					<SideNavigation.List>{children}</SideNavigation.List>
				</Nested>
			) : null}
		</SideNavigation.Item>
	);
}

/** The folds of a level's things: the inherited ones, the disabled ones. */
const FOLDS = {
	above: { Icon: SubdirectoryArrowRightIcon, title: "fromAbove" },
	hidden: { Icon: VisibilityOffIcon, title: "disabled" },
} as const;

/**
 * A line that folds rows below it, on the rows' grid: its icon and title, its count (if any) and a caret (› folded, ⌄
 * open) at its end. The whole line is one button: it opens nowhere. `data` marks the button, `nameData` its title.
 */
function FoldLine({
	title,
	Icon,
	count,
	open,
	onToggle,
	data,
	nameData,
}: {
	readonly title: string;
	readonly Icon: ComponentType;
	readonly count?: number;
	readonly open: boolean;
	readonly onToggle: (open: boolean) => void;
	readonly data: Readonly<Record<`data-${string}`, string>>;
	readonly nameData: Readonly<Record<`data-${string}`, string>>;
}) {
	return (
		<Button
			aria-expanded={open}
			className={`${styles.line} ${styles.foldLine}`}
			hierarchy="tertiary"
			onClick={() => onToggle(!open)}
			{...data}
		>
			<span className={styles.lead}>
				<Icon />
			</span>
			<span className={styles.name} {...nameData}>
				{title}
			</span>
			<span className={styles.foldEnd}>
				{count === undefined ? null : <span className={styles.meta}>{count}</span>}
				<span aria-hidden className={styles.chevron}>
					<KeyboardArrowDownIcon />
				</span>
			</span>
		</Button>
	);
}
