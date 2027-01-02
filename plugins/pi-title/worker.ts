// The VK Title plugin on a session's worker: the session's automatic title.
//
// The worker follows the main conversation's first input (the built-in naming's own source: any input entry, its said
// text), and names the session once with a model: the first-message name the built-in naming gave it is replaced by a
// short title (`naming.ts`, `model-call.ts`). The rules:
//
// - Only a session whose name is still the built-in first-message name (`nameFrom(said)`) is named. A name someone
//   chose is never replaced: the run waits for the built-in naming to land only while the name is still the one seen
//   with the first input (`settleRawName`), and drops the title when the name changed meanwhile.
// - The settings in effect along the session's path (`vksir.title.settings`, held through `HeldThings`): `enabled`
//   (off: no model call).
// - The title model is the session's own model (`SessionSettings.model`). The request goes through the harness's
//   `Models` (grabbed from a `GenerationTask` `beforeRequest` hook): the providers plugin authorizes each request
//   against the model definition's revision at dispatch, as for the agent's own requests, so every kind of provider
//   (signed in, a models.json entry, a compatible endpoint) works; no configured title model would be in the harness's
//   `Models`, whose definitions are fetched for the session's models in use alone. Nothing is placed in any
//   conversation's transcript.
// - Up to 3 attempts (0/1s/3s); every failure is silent and leaves the built-in name; a request in flight counts in
//   `WorkerBusy` so an idle worker is not stopped midway.
//
// The plugin contributes an empty part for its settings kind (so the holding lists the settings things) and an
// always-installed extension whose `beforeRequest` hook hands this worker's naming run the harness's `Models`.

import {
	awaitWithContext,
	type Ctx,
	contribute,
	defineFacet,
	type Reference,
	type RegistryValue,
	sleep,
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

/** How often the main conversation is looked at while it has no input yet. */
const INPUT_POLL_MS = 200;

/** What a worker's naming run reads: the registries of its contribution and the harness's `Models` once seen. */
interface NamingSources {
	readonly held: RegistryValue<Holding | undefined | null>;
	readonly settings: RegistryValue<SessionSettingsValue | undefined | null>;
	readonly harnesses: RegistryValue<OpenHarness | undefined>;
	/** Resolves at the first request attempt of any run with the harness's `Models` collection. */
	readonly models: Promise<Models>;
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
		let resolveModels: (models: Models) => void = () => {};
		const firstModels = new Promise<Models>((resolve) => {
			resolveModels = resolve;
		});
		// The harness gives its `Models` to hooks only: capture it at the first request attempt (of any conversation).
		object.contribute(HarnessPlugins, [
			defineExtension({
				name: titlePlugin.id("agent"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: (_request, api) => {
							resolveModels(api.models);
							return undefined;
						},
					}),
				],
			}),
		]);
		object.onLive(async (ctx) => {
			try {
				await nameSession({ held, settings, harnesses, models: firstModels, busy }, ctx);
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

	// Wait for the session's settings, the main conversation, and the open harness.
	const known = (await until(sources.settings, (now) => now != null && now.known === true, ctx)) as KnownSettings;
	const open = (await until(sources.harnesses, (now) => now !== undefined && !now.closing, ctx)) as OpenHarness;

	// The main conversation's first input (any author, its said text — the built-in naming's own source).
	const said = await waitForFirstInput(open, known.main, ctx);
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

	const target = await resolveModel(sources.models, known, ctx);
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
 * doesn't offer it. Waits for the collection (the first request attempt of a run resolves it).
 */
async function resolveModel(
	pending: Promise<Models>,
	known: KnownSettings,
	ctx: Ctx,
): Promise<{ readonly models: Models; readonly model: Model<Api> } | undefined> {
	const choice = known.model;
	if (choice === null) return undefined;
	const models = await awaitWithContext(pending, ctx);
	const found = models.getModel(choice.provider, choice.model) as Model<Api> | undefined;
	if (found === undefined) return undefined;
	// The model under its model provider's own id (the thing id a choice names).
	return { models, model: { ...found, provider: choice.provider as Model<Api>["provider"] } };
}

/** Waits for the main conversation's first input entry; its said text ("" for an input with nothing to say). */
async function waitForFirstInput(open: OpenHarness, main: KnownSettings["main"], ctx: Ctx): Promise<string> {
	const id = conversationId(main);
	for (;;) {
		const conversation = await open.durable.conversation(id, ctx);
		if (conversation !== undefined) {
			const said = await firstSaidOf(conversation, ctx);
			if (said !== undefined) return said;
		}
		await sleep(INPUT_POLL_MS, ctx);
	}
}

/** The said text of the conversation's first input entry: entries read oldest first, each page once. */
async function firstSaidOf(conversation: Conversation, ctx: Ctx): Promise<string | undefined> {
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
