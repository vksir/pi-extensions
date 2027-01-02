// Where a Settings part lists skills: the session's agent's working place when the thing is shown in a session
// workspace, else where new sessions here start (the nearest Session defaults' location, or This device's home). The
// same rules as pi.prompt's place-location (`plugins/prompt/place-location.tsx`), kept here so this plugin is
// self-contained; the data only (the Settings part draws the lines and the list).

import { type SessionId, sessionOf, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { inEffectOf, useErrorText, useLocate, useThings } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useMemo } from "react";
import { SkillSettingsKind } from "./contract.ts";
import { HOME_FOLDER } from "./skills-list.ts";

/**
 * Where an agent works: not known yet, nowhere (a session working on no machine), not the reader's to look at (no This
 * device for them there, a session's agent refused), not known for a failure (its words), or a machine and a folder
 * (`HOME_FOLDER`: its home).
 */
export type PlaceLocation =
	| { readonly kind: "reading" }
	| { readonly kind: "nowhere" }
	| { readonly kind: "denied" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "at"; readonly machine: MachineId; readonly folder: string };

const READING: PlaceLocation = { kind: "reading" };
const NOWHERE: PlaceLocation = { kind: "nowhere" };
const DENIED: PlaceLocation = { kind: "denied" };

/** Where `session`'s `conversation` (its main one when `undefined`) works now: its chosen place. */
export function useConversationHere(session: SessionId, conversation: ConversationKey | undefined): PlaceLocation {
	const location = useConversationLocation(session, conversation);
	const at = location.kind === "ready" ? location.chosen : null;
	const placed = usePlaced(at?.machine, at?.folder);
	switch (location.kind) {
		case "loading":
			return READING;
		case "unavailable":
			return DENIED;
		case "failed":
			return location;
		case "ready":
			return placed ?? NOWHERE;
	}
}

/**
 * Where a new session at `workspace` starts: the nearest Session defaults' folder (a scratch folder, empty when made:
 * its machine's home, whose files apply in every folder there), else This device's home; not known while the defaults
 * failed (never This device's home for a place whose defaults name another).
 */
export function useNewSessionHere(workspace: WorkspaceId): PlaceLocation {
	const nearest = useNearestDefaults(workspace);
	// Held beside the defaults, not after them: one wave either way.
	const home = useHomeHere(workspace);
	const at = nearest.kind === "ready" ? nearest.defaults?.location : undefined;
	const placed = usePlaced(
		at?.kind === "folder" ? at.location.machine : at?.machine,
		at?.kind === "folder" ? at.location.folder : at === undefined || at === null ? undefined : HOME_FOLDER,
	);
	switch (nearest.kind) {
		case "loading":
			return READING;
		case "failed":
			return nearest;
		case "ready":
			return placed ?? home;
	}
}

/** This device at its home, as the reader sees This device at `workspace`. */
export function useHomeHere(workspace: WorkspaceId): PlaceLocation {
	const errorText = useErrorText();
	const devices = useThings(workspace, { kind: ThisDevice });
	return useMemo((): PlaceLocation => {
		switch (devices.kind) {
			case "loading":
				return READING;
			case "unavailable":
				return DENIED;
			case "failed":
				return { kind: "failed", error: errorText(devices.error) };
			case "ready": {
				// This device's thing is a machine.
				const device = devices.rows[0]?.thing as MachineId | undefined;
				return device === undefined ? DENIED : { kind: "at", machine: device, folder: HOME_FOLDER };
			}
		}
	}, [devices, errorText]);
}

/** `machine`'s `folder` as a location, one object while both stay; `undefined` without a machine. */
function usePlaced(machine: MachineId | undefined, folder: string | undefined): PlaceLocation | undefined {
	return useMemo(
		() => (machine === undefined || folder === undefined ? undefined : { kind: "at", machine, folder }),
		[machine, folder],
	);
}

/**
 * The session the part is shown at, when the place is a session workspace (as its path says); `undefined` elsewhere.
 * No request of its own: every Settings part is drawn by `ThingPart`, which holds this same Locate.
 */
export function useSessionHere(workspace: WorkspaceId, thing: ThingId): SessionId | undefined {
	const located = useLocate({ kind: "thing", workspace, thing });
	return located.kind === "ready" && located.path.at(-1)?.kind === SessionWorkspace.name
		? sessionOf(workspace)
		: undefined;
}

/**
 * The Pi Skill settings thing in effect at `workspace` as the reader sees it (the place's things of the kind, the last
 * let in on and not disabled there): not known yet, not known for a failure (the place's list failed), or the row
 * (`null`: none in effect, or the place's list refused).
 */
export type InEffect =
	| { readonly kind: "loading" }
	| { readonly kind: "failed"; readonly error: unknown }
	| { readonly kind: "ready"; readonly row: { readonly thing: ThingId } | null };

const LOADING = { kind: "loading" } as const;
const NONE_IN_EFFECT = { kind: "ready", row: null } as const;

/** The Pi Skill settings thing in effect at `workspace` as the reader sees it (see `InEffect`). */
export function useInEffect(workspace: WorkspaceId): InEffect {
	const listed = useThings(workspace, { kind: SkillSettingsKind });
	return useMemo((): InEffect => {
		switch (listed.kind) {
			case "loading":
				return LOADING;
			// The place's list refused: nothing of the kind is in effect as the reader sees it.
			case "unavailable":
				return NONE_IN_EFFECT;
			case "failed":
				return listed;
			case "ready":
				return { kind: "ready", row: inEffectOf(listed.rows, SkillSettingsKind.name) ?? null };
		}
	}, [listed]);
}
