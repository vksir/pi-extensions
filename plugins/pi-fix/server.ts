// Pi Fix on the server: `FixFork.copy`, reached by the page after it made the new session.
// roam-test: keeps no state
//
// The caller is a person, checked through the server's own session access: they must read the source session's agent
// thing (else the fork would leak a transcript) and configure the target's (they just made it). The copy itself runs
// between the two session workers: `FixSession.exportAnswer` reads the source's raw entries up to the answer, and
// `FixSession.importEntries` appends them to the target's main conversation.

import {
	type Admit,
	allow,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { FixFork, FixSession, type ForkCopyArgs } from "./contract.ts";

/** Only a person forks a session; the method checks their access to both sessions. */
const PERSON_ONLY: Admit<typeof FixFork, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "person" ? allow({}) : deny("pi-fix: only a person forks a session"));

export default defineFacet((host) => {
	// No state of its own: nothing kept between calls (the entries live in the sessions' workers).
	host.serve(
		FixFork,
		(_params, principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				copy: (args: ForkCopyArgs, ctx) =>
					runtime.value.host.root(async (root) => {
						if (principal.kind !== "person") throw forbidden("pi-fix: only a person forks a session");
						if (args.target === args.source.session)
							throw invalid("args", "pi-fix: a session cannot fork into itself");
						const caller = callerKey(principal);
						const source = await root.get(SessionAccess, {
							session: args.source.session,
							callerKey: caller,
						});
						const reading = await until(source.answer, (answer) => answer !== undefined, root);
						if (reading === null || !reading.ticks.includes("read"))
							throw forbidden("pi-fix: you may not read this session's transcript");
						const target = await root.get(SessionAccess, { session: args.target, callerKey: caller });
						const writing = await until(target.answer, (answer) => answer !== undefined, root);
						if (writing === null || !writing.ticks.includes("configure"))
							throw forbidden("pi-fix: you may not write to the new session");
						const from = await root.get(FixSession, { session: args.source.session });
						if (from.exportAnswer === undefined)
							throw forbidden("pi-fix: the source worker cannot export its conversation");
						const exported = await from.exportAnswer(
							{ conversation: args.source.conversation, answer: args.answer },
							root,
						);
						const into = await root.get(FixSession, { session: args.target });
						if (into.importEntries === undefined)
							throw forbidden("pi-fix: the new session's worker cannot import the conversation");
						return into.importEntries({ conversation: ROOT_MAIN, entries: exported.entries }, root);
					}, ctx),
			};
		},
		{ admit: PERSON_ONLY },
	);
});
