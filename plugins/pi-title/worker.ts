// The VK Title plugin on a session's worker: the session's automatic title.
//
// The worker names the session once with a model: the built-in first-message name is replaced by a short title
// (`naming.ts`, `model-call.ts`). The rules:
//
// - Trigger: the first request attempt of the main conversation (`GenerationTask`'s `beforeRequest` hook, from the
//   always-installed extension this plugin contributes). It carries the harness's `Models` (`HookApi.models`) and
//   proves a run started (the first input is committed): the first input entry is read from Durable then, once — no
//   polling. A session never run (opened only) is named at its next run.
// - Only a session whose name is still the built-in first-message name (`nameFrom(said)`) is named. A name someone
//   chose is never replaced: the run waits for the built-in naming to land only while the name is still the one seen
//   with the first input (`settleRawName`), and drops the title when the name changed meanwhile.
// - The settings in effect along the session's path (`vksir.title.settings`, held through `HeldThings`): `enabled`
//   (off: no model call, checked before anything else).
// - The title model is the session's own model (`SessionSettings.model`). The request goes through the harness's
//   `Models`: the providers plugin authorizes each request against the model definition's revision at dispatch, as for
//   the agent's own requests, so every kind of provider (signed in, a models.json entry, a compatible endpoint) works.
//   Nothing is placed in any conversation's transcript or written to Durable.
// - Up to 3 attempts (0/1s/3s); every failure is silent and leaves the built-in name; a request in flight counts in
//   `WorkerBusy` so an idle worker is not stopped midway.
//
// The plugin contributes an empty part for its settings kind (so the holding lists the settings things).

import {
	awaitWithContext,
	type Ctx,
	contribute,
	defineFacet,
	type Reference,
	type RegistryValue,
	until,
	type Workspace,
	type Writable,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	type Api,
	type Conversation,
	defineExtension,
	type EntryRecord,
	GenerationTask,
	hook,
	type Model,
	type Models,
	WorkerBusy,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type HeldThing,
	HeldThings,
	type Holding,
	type KnownSettings,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	type SessionSettings as SessionSettingsValue,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { piTitlePrompt } from "../prompt/pi-title.ts";
import { TitleSettingsKind } from "./contract.ts";
import { completeTitle } from "./model-call.ts";
import { nameFrom, runAutoTitle, settleRawName, truncateInput } from "./naming.ts";
import { titlePlugin } from "./plugin.ts";

/** How many entries one read of the main conversation takes. */
const PAGE = 20;

/** A cursor of a conversation's entries (Durable's). */
type Cursor = Parameters<Conversation["entries"]>[2];

/** What a worker's naming run reads: the registries of its contribution and the first run's `Models`. */
interface NamingSources {
	readonly held: RegistryValue<Holding | undefined | null>;
	readonly settings: RegistryValue<SessionSettingsValue | undefined | null>;
	readonly harnesses: RegistryValue<OpenHarness | undefined>;
	/** Resolves at the first request attempt of the main conversation with the harness's `Models` collection. */
	readonly firstRequest: Promise<Models>;
}

export default defineFacet((host, self) => {
	// The settings kind's empty part: the agents hold its things, so the holding gives them to this plugin's worker.
	thingHarness(self, TitleSettingsKind, () => ({}));

	contribute(host, titlePlugin.id("worker"), (object) => {
		const held = object.registry(HeldThings);
		const settings = object.registry(SessionSettings);
		const harnesses = object.registry(SessionHarness);
		const busy = object.writable(0);
		object.contribute(WorkerBusy, busy);
		let resolveFirstRequest: (models: Models) => void = () => {};
		const firstRequest = new Promise<Models>((resolve) => {
			resolveFirstRequest = resolve;
		});
		// The harness gives its `Models` to hooks only: the first request attempt of the main conversation (the run the
		// first input started) resolves it. Requests of other conversations (subagents) are ignored once settings say
		// which conversation is main.
		object.contribute(HarnessPlugins, [
			defineExtension({
				name: titlePlugin.id("agent"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: (_request, api) => {
							const current = settings.value;
							if (
								current != null &&
								current.known === true &&
								api.conversationId !== conversationId(current.main)
							) {
								return undefined;
							}
							resolveFirstRequest(api.models);
							return undefined;
						},
					}),
				],
			}),
		]);
		object.onLive(async (ctx) => {
			try {
				await nameSession({ held, settings, harnesses, firstRequest, busy }, ctx);
			} catch {
				// Naming is icing: a failed wait or request leaves the session with the built-in name.
			}
		});
	});
});

/** Waits for what the run needs and names the session once (see the file's head). */
async function nameSession(sources: NamingSources & { readonly busy: Writable<number> }, ctx: Ctx): Promise<void> {
	// The holding gives the session's Workspace (as its agents) and its settings things; settings and the harness come
	// from their registries.
	const holding = (await until(
		sources.held,
		(now) => now != null && now.here.state.value.kind === "live",
		ctx,
	)) as Holding;
	if (!titlesEnabled(holding)) return;

	// Wait for the session's settings and the open harness.
	const known = (await until(sources.settings, (now) => now != null && now.known === true, ctx)) as KnownSettings;
	const open = (await until(sources.harnesses, (now) => now !== undefined && !now.closing, ctx)) as OpenHarness;

	// The run the first input started: its first request attempt carries the harness's `Models`.
	const models = await awaitWithContext(sources.firstRequest, ctx);

	// Read the main conversation's first input entry once (now committed: a run is under way).
	const said = await firstInputSaid(open, known.main, ctx);
	if (said === undefined) return;
	const rawName = nameFrom(said);
	if (rawName === "") return;

	const here = holding.here;
	const startName = here.info.value.name;
	// Wait for the built-in naming to land (no model call when the session's name was chosen).
	const raw = await settleRawName({
		currentName: () => here.info.value.name,
		startName,
		rawName,
		waitForNameChange: (ms) => waitForNameChange(here, startName, ms, ctx),
	});
	if (!raw) return;

	const target = resolveModel(models, known);
	if (target === undefined) return;

	const user = truncateInput(said);
	sources.busy.set(sources.busy.value + 1);
	try {
		await runAutoTitle({
			attempt: () =>
				completeTitle({
					models: target.models,
					model: target.model,
					system: piTitlePrompt.sessionTitle.system,
					user,
					context: ctx,
				}),
			currentName: () => here.info.value.name,
			rawName,
			apply: async (title) => {
				const rename = withTicks(here, "rename");
				if (rename === undefined) return;
				await rename.setName({ name: title }, ctx);
			},
		});
	} finally {
		sources.busy.set(sources.busy.value - 1);
	}
}

/** The title settings in effect along the session's path (nearest settings thing), or the default (on). */
function titlesEnabled(holding: Holding): boolean {
	const nearest = holding.things.get(TitleSettingsKind.name)?.at(-1) as
		| HeldThing<typeof TitleSettingsKind>
		| undefined;
	if (nearest === undefined) return true;
	const read = withTicks(nearest.ref, "read");
	return read === undefined ? true : read.enabled.value;
}

/**
 * The session's model in the harness's `Models` collection; undefined when the session has none or the collection
 * doesn't offer it.
 */
function resolveModel(
	models: Models,
	known: KnownSettings,
): { readonly models: Models; readonly model: Model<Api> } | undefined {
	const choice = known.model;
	if (choice === null) return undefined;
	const found = models.getModel(choice.provider, choice.model) as Model<Api> | undefined;
	if (found === undefined) return undefined;
	// The model under its model provider's own id (the thing id a choice names).
	return { models, model: { ...found, provider: choice.provider as Model<Api>["provider"] } };
}

/** The said text of the main conversation's first input entry; undefined when it has none. */
async function firstInputSaid(open: OpenHarness, main: KnownSettings["main"], ctx: Ctx): Promise<string | undefined> {
	const conversation = await open.durable.conversation(conversationId(main), ctx);
	if (conversation === undefined) return undefined;
	let cursor: Cursor;
	do {
		const page = await conversation.entries({ order: "ascending" }, PAGE, cursor, ctx);
		for (const entry of page.items) {
			if (inputAuthor(entry) !== undefined) return saidOf(entry);
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return undefined;
}

/** Input entry `entry`'s said text: its user message's said block (`saidParts`), as the built-in naming reads it. */
function saidOf(entry: EntryRecord): string {
	const content = entry.model?.[0]?.content;
	if (content === undefined || typeof content === "string") return "";
	return saidParts<{ readonly type: string; readonly text?: string }>(content, entry)[0]?.text ?? "";
}

/** Waits for the session's name to leave `startName` (at most `ms`); its new name, or undefined on timeout. */
async function waitForNameChange(
	here: Reference<typeof Workspace>,
	startName: string,
	ms: number,
	ctx: Ctx,
): Promise<string | undefined> {
	const child = withCancel(ctx);
	const timer = setTimeout(() => child.cancel(new Error("title: the name did not change in time")), ms);
	try {
		const info = await until(here.info, (value) => value.name !== startName, child.context);
		return info.name;
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
		child.cancel(new Error("title: done waiting"));
	}
}
