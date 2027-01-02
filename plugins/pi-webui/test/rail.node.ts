// Node-side helpers for the rail component test (`// roam-test: server test/rail.node.ts`): the server leaves out the
// ssh built-in (its page access fails to activate on Windows without the pi-env daemon, and this plugin never uses
// it); the async functions the page calls make temp folders on This device, create sessions and projects on them as
// the case's person, and clean up. They run in the test process, with `caseServer()`.

import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PersonId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";

/** A temp root folder holding one folder per name, with their placed paths. */
export type RailFolders = {
	readonly root: string;
	readonly folders: Readonly<Record<string, string>>;
};

/** The server setup of every case's page: no ssh built-in (see the file's head). */
export function server() {
	return { options: { leaveOut: ["ssh"] } };
}

/** The case's This device machine id. */
export async function machineOfCase(): Promise<string> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const device = await ctx.get(OneThing, { kind: ThisDevice.name });
		return device.thing.value as string;
	}, context);
}

/** A temp root folder with a folder `Code/A/<name>` for each name, answering their placed (real) paths. */
export async function makeFolders(prefix: string, names: readonly string[]): Promise<RailFolders> {
	const root = await realpath(await mkdtemp(join(tmpdir(), `pi-webui-rail-${prefix}-`)));
	const folders: Record<string, string> = {};
	for (const name of names) {
		const dir = join(root, "Code", "A", name);
		await mkdir(dir, { recursive: true });
		folders[name] = await realpath(dir);
	}
	return { root, folders };
}

/** Removes the temp root folder `root` and everything in it. */
export async function removeFolders(root: string): Promise<void> {
	await rm(root, { recursive: true, force: true });
}

/** A session below `parent` working in `folder` on `machine`, made as `person`; answers its workspace id. */
export async function makeSession(
	parent: WorkspaceId,
	name: string,
	machine: string,
	folder: string,
	person: PersonId,
): Promise<WorkspaceId> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person } as const;
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: parent,
				name,
				input: { location: { kind: "folder", location: { machine: machine as MachineId, folder } } },
				by,
			},
			ctx,
		);
		return workspace;
	}, context);
}

/** A project below `parent` on `folder`, made as `person`; answers its workspace id. */
export async function makeProject(
	parent: WorkspaceId,
	name: string,
	folder: string,
	person: PersonId,
): Promise<WorkspaceId> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person } as const;
		const { workspace } = await makeWorkspace(
			things,
			Project,
			{ workspace: parent, name, input: { folder }, by },
			ctx,
		);
		return workspace;
	}, context);
}
