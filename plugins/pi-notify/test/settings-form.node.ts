// Node-side helpers for the component test (`// roam-test: server test/settings-form.node.ts`): the `server()` hook
// leaves the ssh built-in out (its `pi.ssh.access` fails to activate on Windows without the pi-env daemon, and this
// plugin never uses it); `settingsInTeam` makes a settings thing for the case.

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { caseServer, owner } from "@earendil-works/pi-roam/v1/testing";
import { NotifySettingsKind } from "../contract.ts";

export function server() {
	return {
		// The SSH hosts' `pi.ssh.access` fails to activate without the pi-env daemon (Windows); this plugin never uses it.
		options: { leaveOut: ["ssh"] },
	};
}

/** A Pi Notify settings thing in Team, made by the machine's owner; its id. */
export async function settingsInTeam(team: string): Promise<string> {
	const server = caseServer();
	const who = await owner(server, context);
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeThing(
			things,
			NotifySettingsKind,
			{
				workspace: team as never,
				name: "Pi Notify",
				input: {},
				by: { kind: "person", person: who.person },
			},
			ctx,
		);
		return made.thing;
	}, context);
}
