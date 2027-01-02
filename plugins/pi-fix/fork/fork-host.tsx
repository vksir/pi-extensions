// The page's one fork runner (`pageHold`): when `ForkButton` asks, it makes the new session in the source's parent
// place as the person (the same `Workspace.make.makeWorkspace` a start screen uses), copies the source conversation's
// entries up to the answer into it through the server (`FixFork.copy`), and opens the new session.

import { sessionOf } from "@earendil-works/pi-roam/v1";
import { ConversationChoice, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useHeld, useLinks, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { FixFork } from "../contract.ts";
import { messages } from "../messages.ts";
import { currentFork, type ForkRequest, settleFork, subscribeFork } from "./fork-state.ts";

/** The page's fork runner: draws nothing, runs the one request the buttons asked for. */
export function ForkHost() {
	const request = useSyncExternalStore(subscribeFork, currentFork);
	return request === undefined ? null : <ForkRun key={request.id} request={request} />;
}

/** One fork request: waits for what it needs, then makes the session and copies the entries. */
function ForkRun({ request }: { readonly request: ForkRequest }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { session, conversation } = request;
	const source = useWorkspace(session, ["info"]);
	const info = source.kind === "ready" && source.held.data.info.present ? source.held.data.info : undefined;
	const parent = info?.parent ?? undefined;
	const place = useWorkspace(parent, []);
	const make = place.kind === "ready" ? place.held.can.make : undefined;
	const location = useConversationLocation(session, conversation);
	const choice = useHeld(ConversationChoice, { session, conversation }, ["model"]);
	const fix = useHeld(FixFork, {}, []);
	const fixer = fix.kind === "ready" ? fix.held.plain : undefined;
	const action = useAction(fix.kind === "ready" ? fix.held.plain : undefined);
	const started = useRef(false);
	const settle = useEffectEvent((error: string | undefined) => settleFork(request, error));
	const openSession = useEffectEvent((target: ReturnType<typeof sessionOf>) =>
		links.open({ kind: "workspace", workspace: target }),
	);

	// A refusal or an unavailable hold settles the request at once; else it waits for every answer it needs.
	let failure: string | undefined;
	if (source.kind === "failed") failure = source.error;
	else if (source.kind === "unavailable") failure = source.why ?? t("forkUnavailable");
	else if (source.kind === "ready" && info === undefined) failure = t("forkUnavailable");
	else if (info !== undefined) {
		if (info.parent === null) failure = t("forkUnavailable");
		else if (place.kind === "failed") failure = place.error;
		else if (place.kind === "unavailable") failure = place.why ?? t("noMake");
		else if (place.kind === "ready" && make === undefined) failure = t("noMake");
		else if (fix.kind === "failed") failure = fix.error;
		else if (fix.kind === "unavailable") failure = fix.why ?? t("forkUnavailable");
	}
	const ready =
		failure === undefined &&
		info !== undefined &&
		info.parent !== null &&
		make !== undefined &&
		fixer !== undefined &&
		location.kind !== "loading" &&
		choice.kind !== "loading";
	useEffect(() => {
		if (started.current) return;
		if (failure !== undefined) {
			started.current = true;
			settle(failure);
			return;
		}
		if (!ready || info === undefined || make === undefined || fixer === undefined) return;
		started.current = true;
		const chosen = location.kind === "ready" && location.chosen !== null ? location.chosen : undefined;
		const model = choice.kind === "ready" ? choice.held.data.model : undefined;
		void (async () => {
			const result = await action.run(async (ctx) => {
				const made = await make.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						name: t("forkName", info.name),
						input: {
							shared: !info.private,
							...(model === undefined ? {} : { model }),
							...(chosen === undefined
								? {}
								: {
										location: {
											kind: "folder" as const,
											location: { machine: chosen.machine, folder: chosen.folder },
										},
									}),
						},
					},
					ctx,
				);
				const target = sessionOf(made.workspace);
				await fixer.copy({ source: { session, conversation }, answer: request.answer, target }, ctx);
				return target;
			});
			if (result.kind === "done") {
				settle(undefined);
				openSession(result.value);
			} else if (result.kind === "failed") settle(result.error);
			else settle(t("forkUnavailable"));
		})();
	}, [failure, ready, info, make, fixer, location, choice, action.run, request.answer, session, conversation, t]);
	return null;
}
