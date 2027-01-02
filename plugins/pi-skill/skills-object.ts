// `SkillsList` served on the server (`skills-list.ts`): each location's skills found on its machine, once when the
// object goes live and again on `refresh`. Admitted by the machine rule (`placeAccess`: a person's Use or Read, a
// session's agents' Work); a person with Read alone looks only at a placed folder inside the place's folders (its path
// its own, no link on the way) and sees only what was found inside them, so no path outside reaches them. The look is
// pi.prompt's discovery (`skills-found.ts`), one skill per name (project ones first).

import {
	type Admission,
	type AdmitSelf,
	allow,
	type Caller,
	type Context,
	constant,
	deny,
	type FacetHost,
	type KindName,
	type PiRoamPrincipal,
	untilAborted,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, givesTo } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { foldersNow, inFolders, PlaceFoldersOf, placeAccess } from "@earendil-works/pi-roam/v1/server/files";
import { foundSkills, uniqueByName } from "./skills-found.ts";
import { HOME_FOLDER, type Looked, type LookWithin, SkillsList } from "./skills-list.ts";

/** Before the first look. */
const READING = { kind: "reading" } as const;

/** The machine can't be reached now (or a Read-only look's folder isn't one it may look at). */
const FAILED = { kind: "failed" } as const;

/** Serves `SkillsList` on `host`. */
export function serveSkillsList(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SkillsList,
		({ workspace, machine, folder }, _principal, { kind, within }, self) => {
			const keep = self.registry(MachineConnections);
			// A person with Read alone: the place's folders, read at each look; Use and Work look anywhere.
			const place = within === "place" ? self.get(PlaceFoldersOf, { workspace, machine }) : undefined;
			const shown = self.writable<Looked>(READING);
			const look = async (ctx: Context): Promise<void> => {
				let next: Looked;
				try {
					const on = await keep.value.reach(machine, kind, ctx);
					if (on === undefined) next = FAILED;
					else {
						const folders = place === undefined ? undefined : await foldersNow(place, ctx);
						const at = folder === HOME_FOLDER ? on.home : folder;
						if (folders !== undefined && !(await insideOn(on, folder, folders, ctx))) next = FAILED;
						else {
							const found = await foundSkills({ env: on.env, home: on.home, folder: at }, ctx);
							next =
								folders === undefined
									? { kind: "found", skills: uniqueByName(found.skills), skipped: found.skipped }
									: {
											kind: "found",
											skills: uniqueByName(found.skills.filter((skill) => inFolders(folders, skill.path))),
											skipped: found.skipped.filter((file) => inFolders(folders, file.path)),
										};
						}
					}
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					next = FAILED;
				}
				shown.set(next);
			};
			self.onLive(async (ctx) => {
				try {
					await look(ctx);
					await untilAborted(ctx);
				} catch {
					// The object ended (its context aborted): nothing to report.
				}
			});
			return {
				looked: self.derive([shown], ([value]) => value),
				refresh: async (ctx) => {
					await look(ctx);
					return null;
				},
			};
		},
		{ admit: (params, principal, self) => admitPartiesByMachineRule(params, principal, self, NOT_A_PARTY) },
	);
}

/**
 * Whether `folder` (a `ListedFolder`) may be looked at for a person with Read alone: a folder whose path is its own
 * on `host` (no link on the way), inside `folders`; never the home.
 */
async function insideOn(
	host: MachineHost,
	folder: string,
	folders: readonly string[],
	context: Context,
): Promise<boolean> {
	if (folder === HOME_FOLDER || !inFolders(folders, folder)) return false;
	const real = await host.env.canonicalPath(folder, context);
	return real.ok && real.value === folder;
}

/** What a list's admission hands its factory: the machine's kind, and where its look may go. */
type MachineAdmission = { readonly kind: KindName; readonly within: LookWithin };

/**
 * A list's admission for `caller` (a person or a session's agents) on `machine` at `workspace`, live, with the
 * machine's kind: their access there alone (`placeAccess`: a person's Use or Read, the agents' Work), else denied
 * with the machine rule's words. Where a person with Read may look is the object's to keep (`within`).
 */
function admitByMachineRule(
	{ workspace, machine }: { readonly workspace: WorkspaceId; readonly machine: MachineId },
	caller: Extract<Caller, { readonly kind: "person" | "agent" }>,
	self: AdmitSelf,
): Watchable<Admission<MachineAdmission>> {
	const answers = givesTo(self, workspace, caller);
	return self.derive([answers, placeAccess({ workspace, machine }, caller, self)], ([given, access]) => {
		if (access.kind === "none") return deny(access.denial.text, access.denial.message);
		// Not none: the access read an answer on the machine (`machine` is the caller's text: own keys only).
		const kind = given[machine]!.kind;
		return allow({ kind, within: access.kind === "read" ? "place" : "machine" });
	});
}

/**
 * A list's admission for a person or a session's agents by the machine rule (`admitByMachineRule`); the server
 * itself, no party, is denied with `denial`.
 */
function admitPartiesByMachineRule(
	params: { readonly workspace: WorkspaceId; readonly machine: MachineId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
	denial: Admission<never>,
): Watchable<Admission<MachineAdmission>> {
	const caller = callerOfPrincipal(principal);
	return caller.kind === "server" ? constant(denial) : admitByMachineRule(params, caller, self);
}

/** The denial of the server itself: the list is for people and agents, by the machine rule. */
const NOT_A_PARTY: Admission<never> = deny("pi-skill: the skills list is for people and agents");
