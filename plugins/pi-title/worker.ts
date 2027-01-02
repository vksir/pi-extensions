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
//   (off: no model call) and `model` (null: the session's own model).
// - A title follows the configured model choice when the session's providers offer it, else the session's model.
//   Requests go straight through pi-ai (`model-call.ts`), never through the harness: the transcript stays untouched.
// - Up to 3 attempts (0/1s/3s); every failure is silent and leaves the built-in name; a request in flight counts in
//   `WorkerBusy` so an idle worker is not stopped midway.
//
// The plugin contributes an empty part for its settings kind (so the holding lists the settings things) and an
// interface-wide part over `ModelProvider` (so the holding lists the held providers at this plugin's own slot).

import {
	type Ctx,
	contribute,
	defineFacet,
	type KindName,
	type Reference,
	type RegistryValue,
	type SessionId,
	sleep,
	type TableItem,
	until,
	type Workspace,
	type Writable,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputAuthor, type ModelChoice, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	type Api,
	type Conversation,
	type EntryRecord,
	type Model,
	type Provider,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type HeldThing,
	HeldThings,
	type Holding,
	type InterfaceHeld,
	interfaceSlot,
	type KnownSettings,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	type SessionSettings as SessionSettingsValue,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode, type ModelProviderRequests } from "@earendil-works/pi-roam/v1/worker/providers";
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

/** What a worker's naming run reads: the registries of its contribution. */
interface NamingSources {
	readonly session: SessionId;
	readonly held: RegistryValue<Holding | undefined | null>;
	readonly settings: RegistryValue<SessionSettingsValue | undefined | null>;
	readonly harnesses: RegistryValue<OpenHarness | undefined>;
	readonly code: RegistryValue<ReadonlyMap<KindName, TableItem<ModelProviderRequests>>>;
	readonly loaded: Map<string, Promise<Provider | undefined>>;
}

export default defineFacet((host, self) => {
	// The settings kind's empty part: the agents hold its things, so the holding gives them to this plugin's worker.
	thingHarness(self, TitleSettingsKind, () => ({}));
	// This plugin's interface-wide part over model providers: an empty part (no tools, no prompt), so the holding lists
	// the held providers at this plugin's own slot.
	thingHarness(self, ModelProvider, () => ({}));

	contribute(host, titlePlugin.id("worker"), (object) => {
		const runtime = object.registry(WorkerRuntime);
		const held = object.registry(HeldThings);
		const settings = object.registry(SessionSettings);
		const harnesses = object.registry(SessionHarness);
		const code = object.registry(ModelProviderCode);
		const busy = object.writable(0);
		object.contribute(WorkerBusy, busy);
		const loaded = new Map<string, Promise<Provider | undefined>>();
		object.onLive(async (ctx) => {
			try {
				await nameSession({ session: runtime.value.session, held, settings, harnesses, code, loaded, busy }, ctx);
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
	const effective = settingsInEffect(holding);
	if (!effective.enabled) return;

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

	const providers = heldProviders(holding);
	const target = await resolveModel(sources, known, effective.model, providers, ctx);
	if (target === undefined) return;

	const user = truncateInput(said);
	sources.busy.set(sources.busy.value + 1);
	try {
		await runAutoTitle({
			attempt: () =>
				completeTitle({
					provider: target.held,
					code: target.code,
					model: target.definition,
					thinking: target.thinking,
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

/** The title settings in effect along the session's path (nearest settings thing), or the defaults (on, session model). */
function settingsInEffect(holding: Holding): { readonly enabled: boolean; readonly model: ModelChoice | null } {
	const nearest = holding.things.get(TitleSettingsKind.name)?.at(-1) as
		| HeldThing<typeof TitleSettingsKind>
		| undefined;
	if (nearest === undefined) return { enabled: true, model: null };
	const read = withTicks(nearest.ref, "read");
	if (read === undefined) return { enabled: true, model: null };
	return { enabled: read.enabled.value, model: read.model.value };
}

/** The model providers the session's agent holds, through this plugin's interface-wide part slot. */
function heldProviders(holding: Holding): readonly InterfaceHeld<typeof ModelProvider>[] {
	const slot = holding.things.get(interfaceSlot(ModelProvider.name, titlePlugin.name));
	if (slot !== undefined) return slot as unknown as readonly InterfaceHeld<typeof ModelProvider>[];
	// Fallback: whatever the holding lists that implements the interface (deduplicated by thing).
	const found = new Map<string, HeldThing>();
	for (const list of holding.things.values()) {
		for (const held of list) {
			if (held.implements === ModelProvider.name) found.set(held.thing, held);
		}
	}
	return [...found.values()] as unknown as readonly InterfaceHeld<typeof ModelProvider>[];
}

/** The title model: the configured choice when offered, else the session's model; undefined when neither can be used. */
async function resolveModel(
	sources: NamingSources,
	known: KnownSettings,
	configured: ModelChoice | null,
	providers: readonly InterfaceHeld<typeof ModelProvider>[],
	ctx: Ctx,
): Promise<
	| {
			readonly held: InterfaceHeld<typeof ModelProvider>;
			readonly code: Provider;
			readonly definition: Model<Api>;
			readonly thinking: string | undefined;
	  }
	| undefined
> {
	const choices: readonly { readonly choice: ModelChoice; readonly thinking: string | undefined }[] = [
		...(configured === null ? [] : [{ choice: configured, thinking: configured.thinking }]),
		// The session's own model: no reasoning options (the model itself, never its thinking level).
		...(known.model === null ? [] : [{ choice: known.model, thinking: undefined }]),
	];
	if (choices.length === 0) return undefined;

	const models = withTicks(await ctx.get(SessionModels, { workspace: sources.session, agents: "own" }), "worker");
	if (models === undefined) return undefined;
	try {
		await until(models.complete, (complete) => complete === true, ctx);
	} catch {
		return undefined;
	}

	const seen = new Set<string>();
	for (const { choice, thinking } of choices) {
		const key = `${choice.provider}\u0000${choice.model}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const held = providers.find((provider) => provider.thing === choice.provider && provider.granted.has("use"));
		if (held === undefined) continue;
		let definition: Model<Api>;
		try {
			definition = (await models.definition({ provider: choice.provider, model: choice.model }, ctx)) as Model<Api>;
		} catch {
			continue; // not offered here
		}
		const code = await codeFor(sources, held.kind);
		if (code === undefined) continue;
		return { held, code, definition, thinking };
	}
	return undefined;
}

/** The pi-ai request code of provider kind `kind`, loaded once (undefined when the kind gives none or loading fails). */
function codeFor(sources: NamingSources, kind: KindName): Promise<Provider | undefined> {
	let made = sources.loaded.get(kind);
	if (made === undefined) {
		const entry = sources.code.value.get(kind)?.value;
		made = entry === undefined ? Promise.resolve(undefined) : entry.load().catch(() => undefined);
		sources.loaded.set(kind, made);
	}
	return made;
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
