// The settings kind's Settings part and make form: the skills found where the session works (or where new sessions
// here start), each a switch (on: the model's skills list shows it; off: the list leaves it out), its source,
// description and path; a Refresh button looks again; a skill whose file says `disable-model-invocation: true` is
// marked "Mention only" with its switch off and disabled. Flipping a switch saves at once (`switchSkill`); a refusal
// shows under the row's lines.
//
// ASCII (the Settings face, for a caller with Edit):
//   The agent sees every skill listed here except the ones switched off. ...
//   Skills this session's agent sees
//   [ Search skills... ]  [ Default | Name | Time ]
//   skill-a                                    [ on ]
//     Project · Model sees it · Does the thing
//     C:/repo/.pi/skills/skill-a/SKILL.md
//   skill-b                                    [ off ] (disabled)
//     User · Mention only · Only when mentioned
//     C:/Users/me/.agents/skills/skill-b/SKILL.md
//   [ Refresh ]

import { Button, SegmentedControl, Stack } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	type Access,
	ErrorLine,
	type MakeProps,
	RowHeading,
	RowList,
	RowNote,
	SearchField,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
	useOverriddenStart,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { shortPath } from "../lib/text.ts";
import { SkillSettingsKind, type SomeSkillSettings } from "./contract.ts";
import { messages } from "./messages.ts";
import {
	type PlaceLocation,
	useConversationHere,
	useInEffect,
	useNewSessionHere,
	useSessionHere,
} from "./place-location.ts";
import { type Skill, type SkillSource, SkillsList } from "./skills-list.ts";
import { filterSkills, orderSkills, SKILLS_SORTS, type SkillsSort } from "./skills-order.ts";
import { hiddenNames, isHidden } from "./visibility.ts";

/** What the Settings part reads: the read tick's member (`web.tsx`). */
export const SETTINGS_READ = ["hidden"] as const;

/** What the list reads of the skills list: its look. */
const LOOKED = ["looked"] as const;

/** A caller's edit access to the settings kind. */
type Edit = Access<typeof SkillSettingsKind.contract, "edit">;

/** The Settings part: the note, then the skills where the session works (or new sessions here start), each a switch. */
export function SkillSettings({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof SkillSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const hidden = held.data.hidden;
	const edit = readOnly ? undefined : held.can.edit;
	return (
		<Stack gap="xxSmall" data-skill-settings>
			<RowNote data={{ "data-skill-note": "" }}>{t("note")}</RowNote>
			<SkillsPlace workspace={workspace} thing={thing} hidden={hidden} edit={edit} />
		</Stack>
	);
}

/** One line instead of the list: not known yet, nowhere, not the reader's, a failure, a nearer setting applies, none. */
type PlaceLine = "reading" | "nowhere" | "denied" | "failed" | "other" | "none";

/** Each one-line state's text. */
const LINES = {
	reading: "stateReading",
	nowhere: "stateNowhere",
	denied: "stateDenied",
	failed: "stateFailed",
	other: "stateOther",
	none: "stateNone",
} as const;

/** One line under the note instead of the list. */
function Line({ line }: { readonly line: PlaceLine }) {
	const { t } = useMessages(messages);
	return <RowNote data={{ "data-skill-state": line }}>{t(LINES[line])}</RowNote>;
}

/** The skills at the Settings part's place: in a session, where its agent works now; elsewhere, where new sessions start. */
function SkillsPlace({
	workspace,
	thing,
	hidden,
	edit,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
}) {
	const session = useSessionHere(workspace, thing);
	return session === undefined ? (
		<NewSessionsSkills workspace={workspace} thing={thing} hidden={hidden} edit={edit} />
	) : (
		<SessionSkills workspace={workspace} thing={thing} session={session} hidden={hidden} edit={edit} />
	);
}

/** In a session: what its main conversation's agent gets, where it works now. */
function SessionSkills({
	session,
	...props
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly session: NonNullable<ReturnType<typeof useSessionHere>>;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
}) {
	return <AtPlace {...props} heading="session" location={useConversationHere(session, undefined)} />;
}

/** At a project or Global: what new sessions there get, where they start. */
function NewSessionsSkills(props: {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
}) {
	return <AtPlace {...props} heading="new" location={useNewSessionHere(props.workspace)} />;
}

/** The list at `location` under `heading`, when the thing shown is the one in effect at the place as the reader sees it. */
function AtPlace({
	workspace,
	thing,
	hidden,
	edit,
	heading,
	location,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
	readonly heading: "session" | "new";
	readonly location: PlaceLocation;
}) {
	const inEffect = useInEffect(workspace);
	if (location.kind !== "at") return <Line line={location.kind} />;
	if (inEffect.kind === "loading") return <Line line="reading" />;
	if (inEffect.kind === "failed") return <Line line="failed" />;
	// A nearer thing of the kind applies here: what it hides is not this thing's to show (nor its list held for nothing).
	if (inEffect.row !== null && inEffect.row.thing !== thing) return <Line line="other" />;
	// None applies (this thing is disabled here, or not let in on): its list isn't what any agent here gets.
	if (inEffect.row === null) return <Line line="none" />;
	return (
		<SkillsAt
			heading={heading}
			workspace={workspace}
			machine={location.machine}
			folder={location.folder}
			hidden={hidden}
			edit={edit}
		/>
	);
}

/** The skills found at `machine`'s `folder` at `workspace`: a switch per skill, the Refresh button, the states. */
function SkillsAt({
	heading,
	workspace,
	machine,
	folder,
	hidden,
	edit,
}: {
	readonly heading: "session" | "new";
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly folder: string;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
}) {
	const { t } = useMessages(messages);
	const [sort, setSort] = useState<SkillsSort>("default");
	const [query, setQuery] = useState("");
	const hold = useHeld(SkillsList, { workspace, machine, folder }, LOOKED);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const refresh = useAction(held);
	const lookedNow = held?.data.looked;
	const hiddenSet = useMemo(() => hiddenNames(hidden), [hidden]);
	const shown = useMemo(
		() => (lookedNow?.kind === "found" ? orderSkills(filterSkills(lookedNow.skills, query), hiddenSet, sort) : []),
		[lookedNow, hiddenSet, query, sort],
	);
	if (hold.kind === "unavailable")
		return <RowNote data={{ "data-skill-state": "denied" }}>{t("stateDenied")}</RowNote>;
	if (hold.kind === "failed") return <RowNote data={{ "data-skill-state": "failed" }}>{t("stateFailed")}</RowNote>;
	if (held === undefined) return <RowNote data={{ "data-skill-state": "reading" }}>{t("stateReading")}</RowNote>;
	const { looked } = held.data;
	if (looked.kind !== "found") {
		return (
			<RowNote data={{ "data-skill-state": looked.kind }}>
				{t(looked.kind === "reading" ? "stateReading" : "stateFailed")}
			</RowNote>
		);
	}
	return (
		<>
			{looked.skills.length === 0 ? (
				<RowNote data={{ "data-skill-state": "none" }}>{t("stateNoSkills")}</RowNote>
			) : (
				<>
					<RowHeading>
						<span data-skill-heading={heading}>{t(heading === "session" ? "sessionHeading" : "newHeading")}</span>
					</RowHeading>
					<Stack gap="xSmall">
						<SearchField
							autoFocus={false}
							clearLabel={t("clearSearch")}
							data={{ "data-skill-search": "" }}
							onChange={setQuery}
							placeholder={t("search")}
							value={query}
						/>
						<Stack direction="row" gap="xSmall" align="center" wrap="wrap">
							<SegmentedControl.Root<SkillsSort>
								aria-label={t("sort")}
								density="compact"
								value={[sort]}
								onValueChange={([next]) => {
									if (next !== undefined) setSort(next);
								}}
							>
								{SKILLS_SORTS.map((each) => (
									<SegmentedControl.Item
										data-skill-sort={each}
										key={each}
										title={t(SORT_TITLES[each])}
										value={each}
									>
										{t(SORT_LABELS[each])}
									</SegmentedControl.Item>
								))}
							</SegmentedControl.Root>
						</Stack>
					</Stack>
					{shown.length === 0 ? (
						<RowNote data={{ "data-skill-no-matches": "" }}>{t("stateNoMatches")}</RowNote>
					) : (
						<RowList data={{ "data-skill-list": "" }}>
							{shown.map((skill) => (
								<SkillSwitch key={skill.path} skill={skill} hidden={hidden} edit={edit} />
							))}
						</RowList>
					)}
				</>
			)}
			{looked.skipped.length === 0 ? null : (
				<RowNote data={{ "data-skill-skipped": "" }}>{t("skipped", looked.skipped.length)}</RowNote>
			)}
			<Stack gap="xSmall">
				<Button
					data-skill-refresh
					hierarchy="tertiary"
					pending={refresh.pending}
					onClick={() => void refresh.run((ctx) => held.plain.refresh(ctx))}
				>
					{t("refresh")}
				</Button>
				<ErrorLine text={refresh.error} />
			</Stack>
		</>
	);
}

/** The sort control's labels and the title saying what each order does. */
const SORT_LABELS = {
	default: "sortDefault",
	name: "sortName",
	time: "sortTime",
} as const;

const SORT_TITLES = {
	default: "sortDefaultTitle",
	name: "sortNameTitle",
	time: "sortTimeTitle",
} as const;

/** A skill's row: its name, source, state, description and path, and a switch (on: the model sees it; off: hidden). */
function SkillSwitch({
	skill,
	hidden,
	edit,
}: {
	readonly skill: Skill;
	readonly hidden: readonly string[];
	readonly edit: Edit | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction(edit);
	const mentionOnly = skill.disableModelInvocation;
	const visible = !isHidden(skill.name, hiddenNames(hidden));
	const state = mentionOnly ? t("mentionOnly") : visible ? t("visible") : t("hidden");
	// Mention-only skills are left out of the model's list by their own file: no switch to turn.
	const disabled = edit === undefined || mentionOnly;
	const data = {
		"data-skill": skill.name,
		"data-skill-source": skill.source,
		"data-skill-visible": visible ? "" : undefined,
		"data-skill-mention-only": mentionOnly ? "" : undefined,
	};
	return (
		<SwitchRow
			checked={!mentionOnly && visible}
			data={data}
			description={
				<>
					<span data-skill-meta="">{`${t(sourceLabel(skill.source))} · ${state} · ${skill.description}`}</span>
					<br />
					<span data-skill-path="" title={skill.path}>
						{shortPath(skill.path)}
					</span>
					{action.error === undefined ? null : (
						<>
							<br />
							<ErrorLine text={action.error} />
						</>
					)}
				</>
			}
			disabled={disabled}
			label={<span data-skill-name={skill.name}>{skill.name}</span>}
			onChange={
				disabled
					? undefined
					: (on) => {
							void action.run((ctx) => edit.switchSkill({ name: skill.name, visible: on }, ctx));
						}
			}
		/>
	);
}

/** The message key of a skill's source. */
function sourceLabel(source: SkillSource): "sourceUser" | "sourceProject" {
	return source === "user" ? "sourceUser" : "sourceProject";
}

/** The make form's props: the kind's input. */
type Props = MakeProps<SomeSkillSettings>;

/** The make form: a note (the switches are in the Settings part); a thing overriding another starts from its `hidden`. */
export function SkillSettingsMake({ overrides, ...props }: Props) {
	return overrides === undefined ? <MakeForm {...props} start={[]} /> : <FromThing {...props} thing={overrides} />;
}

/** The make form starting from `thing`'s `hidden`, as `useOverriddenStart` keeps them. */
function FromThing({ thing, ...props }: Props & { readonly thing: ThingId }) {
	const { start } = useOverriddenStart(
		SkillSettingsKind,
		props.workspace,
		thing,
		SETTINGS_READ,
		(data): readonly string[] => data.hidden,
		[],
	);
	return start === undefined ? null : <MakeForm {...props} start={start} />;
}

/** The make form over `start`: it hands the frame the `hidden` it starts with. */
function MakeForm({ onState, prefill, start }: Props & { readonly start: readonly string[] }) {
	const { t } = useMessages(messages);
	const hidden = prefill?.hidden ?? start;
	useMakeState(onState, () => ({ kind: "ready", input: { hidden: [...hidden] } }), [hidden]);
	return <RowNote>{t("makeNote")}</RowNote>;
}
