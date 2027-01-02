// Node-side helpers for the location tests (`test/location.test.tsx`), running in the test process on the case's real
// server (`caseServer()`): this server's setup leaves out the SSH built-in (its daemon is not set up for a plugin's own
// run on Windows, and this plugin never uses it); the helpers create real folders under the test server's home, make
// sessions at them so the sessions plugin records the maker's recent folders, and set Pi's session defaults location.

import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type SessionDefaultsId, SessionDefaultsKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer, owner, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";

export function server() {
	return {
		// The SSH hosts' plugin needs the pi-env daemon, not set up for a plugin's own run on Windows; unused here.
		options: { leaveOut: ["ssh"] },
	};
}

/** This device's machine id on the case's server. */
export async function device(): Promise<string> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return await until(one.thing, (thing) => thing !== "", within("This device", ctx));
	}, context);
}

/** Creates `segments` under the test server's home; answers its real path. */
export async function createHomeFolder(...segments: string[]): Promise<string> {
	const server = caseServer();
	const folder = join(server.home, ...segments);
	await mkdir(folder, { recursive: true });
	return await realpath(folder);
}

/**
 * Makes a real folder `name` under the test server's home and a session for `person` in `parent` working in it, so the
 * sessions plugin records `person`'s recent folder there (newest first as made); answers the machine and the folder.
 */
export async function seedRecent(
	person: string,
	parent: string,
	names: readonly string[],
): Promise<{ readonly machine: string; readonly folders: readonly string[] }> {
	const server = caseServer();
	const folders: string[] = [];
	for (const name of names) {
		const folder = join(server.home, name);
		await mkdir(folder, { recursive: true });
		folders.push(await realpath(folder));
	}
	const machine = await server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		const device = await until(one.thing, (thing) => thing !== "", within("This device", ctx));
		const store = await thingsStore(server.host, ctx);
		for (const [at, folder] of folders.entries()) {
			await store.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					workspace: parent as WorkspaceId,
					name: `Recent ${names[at]}`,
					input: {
						shared: true,
						location: { kind: "folder", location: { machine: device, folder } },
					},
					by: { kind: "person", person: person as PersonId },
				},
				ctx,
			);
		}
		return device;
	}, context);
	return { machine, folders };
}

/**
 * Sets the Session defaults thing `thing`'s location to `machine`'s `folder`, as the machine's owner; answers the
 * folder as the server placed it (the spelling the pages show).
 */
export async function setDefaultsLocation(
	thing: string,
	workspace: string,
	machine: string,
	folder: string,
): Promise<string> {
	const server = caseServer();
	const who = await owner(server, context);
	return server.host.root(
		async (ctx) => {
			const held = await ctx.get(SessionDefaultsKind.contract, {
				workspace: workspace as WorkspaceId,
				thing: thing as SessionDefaultsId,
			});
			const edit = withTicks(held, "edit");
			if (edit === undefined) throw new Error("Session defaults: the owner may not edit them");
			const saved = await edit.setFields(
				{ location: { kind: "folder", location: { machine, folder } } as never },
				ctx,
			);
			if (saved.location === null || saved.location.kind !== "folder")
				throw new Error("Session defaults: the folder location wasn't stored");
			return saved.location.location.folder;
		},
		context,
		{ principal: who },
	);
}
