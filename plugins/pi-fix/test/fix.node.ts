// Node-side helpers for the Pi Fix component tests (`// roam-test: server test/fix.node.ts`): the server leaves out
// the ssh built-in (its page access fails to activate on Windows without the pi-env daemon, unused here); temporary
// folders on This device, sessions made in them as the case's person, and seeding or reading a session's entries
// through our own worker contract (`FixSession`) and the sessions plugin's (`AgentConversation`).

import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type SessionId,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { FixSession } from "../contract.ts";

/** The server setup of every case's page: no ssh built-in. */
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

/** A temp root folder holding one folder per name (its placed paths). */
export async function makeFolders(
	prefix: string,
	names: readonly string[],
): Promise<{ root: string; folders: Record<string, string> }> {
	const root = await realpath(await mkdtemp(join(tmpdir(), `pi-fix-${prefix}-`)));
	const folders: Record<string, string> = {};
	for (const name of names) {
		const dir = join(root, name);
		await mkdir(dir, { recursive: true });
		folders[name] = await realpath(dir);
	}
	return { root, folders };
}

/** Removes the temp root folder and everything in it. */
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
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: parent,
				name,
				input: { location: { kind: "folder", location: { machine: machine as MachineId, folder } } },
				by: { kind: "person", person },
			},
			ctx,
		);
		return workspace;
	}, context);
}

/** Appends raw entries to session `session`'s main conversation as the server (through `FixSession.importEntries`). */
export async function seedEntries(session: string, entries: readonly unknown[]): Promise<number> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const worker = await ctx.get(FixSession, { session: session as SessionId });
		if (worker.importEntries === undefined) throw new Error("pi-fix: FixSession.importEntries is not served");
		const result = await worker.importEntries({ conversation: "1" as ConversationKey, entries: [...entries] }, ctx);
		return result.count;
	}, context);
}

/** Session `session`'s main conversation entries as the feed gives them (newest last), through `AgentConversation`. */
export async function conversationEntries(session: string): Promise<readonly unknown[]> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const feed = await ctx.get(AgentConversation, {
			session: session as SessionId,
			conversation: "1" as ConversationKey,
		});
		if (feed.entries === undefined) throw new Error("pi-fix: AgentConversation.entries is not readable");
		const page = await feed.entries({ order: "ascending", limit: 100 }, ctx);
		return page.items;
	}, context);
}

/** Session `session`'s workspace info (name, parent, kind, privacy). */
export async function workspaceInfo(session: string): Promise<unknown> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace: session as WorkspaceId });
		try {
			return await until(place.info, (value) => value !== undefined, ctx);
		} finally {
			place.release();
		}
	}, context);
}
