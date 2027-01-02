// One title request through pi-ai on a session's worker, outside the harness: it writes nothing to the transcript or
// to Durable. The model's definition comes from `SessionModels` (the providers plugin), the request's key, headers
// and address from the held model provider's `authorize` (Use), and the request code from the provider's kind
// (`ModelProviderCode`). Headers and address are laid over the model the way the providers plugin does it; a model
// whose API its kind doesn't stream falls back to pi-ai's lazy request code of that API (the five the worker exports).
// Every failure answers `undefined`: naming is icing, never an error in the session.

import { type Context as ChordContext, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelId, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	type Api,
	anthropicMessagesApi,
	clampThinkingLevel,
	createModels,
	googleGenerativeAIApi,
	type Model,
	mistralConversationsApi,
	openAICompletionsApi,
	openAIResponsesApi,
	type Provider,
	type ProviderStreams,
} from "@earendil-works/pi-roam/v1/worker";
import type { InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { AUTO_NAME_MAX_TOKENS, sanitizeTitle } from "./naming.ts";

/** The pi-ai request code of each API the worker exports lazily (for a model its provider kind doesn't stream). */
const LAZY_APIS: Readonly<Record<string, () => ProviderStreams>> = {
	"anthropic-messages": anthropicMessagesApi,
	"openai-completions": openAICompletionsApi,
	"openai-responses": openAIResponsesApi,
	"google-generative-ai": googleGenerativeAIApi,
	"mistral-conversations": mistralConversationsApi,
};

/** One title request: what it needs, already resolved by the worker. */
export interface TitleCall {
	/** The held model provider (granted Use): `authorize` gives this request's key, headers and address. */
	readonly provider: InterfaceHeld<typeof ModelProvider>;
	/** The pi-ai request code of the provider's kind (`ModelProviderCode`). */
	readonly code: Provider;
	/** The model's definition (`SessionModels.definition`). */
	readonly model: Model<Api>;
	/**
	 * The configured title model's thinking level (clamped to the model's levels; `"off"` sends no reasoning); omitted:
	 * no reasoning options, as when the title follows the session's own model.
	 */
	readonly thinking?: string | undefined;
	/** The system prompt (`plugins/prompt/pi-title.ts`). */
	readonly system: string;
	/** The first message's text, cleaned and bounded by the caller. */
	readonly user: string;
	/** The worker routine's context: cancels the request and bounds `authorize`. */
	readonly context: ChordContext;
}

/**
 * Asks the model for a title (2-6 words); answers the cleaned, width-fitted title or undefined when no title could be
 * had (no Use, authorize refused, unsupported API, a request error, empty output). Never throws.
 */
export async function completeTitle(call: TitleCall): Promise<string | undefined> {
	try {
		const { provider, code, model, context } = call;
		const authorize = withTicks(provider.ref, "use")?.authorize;
		if (authorize === undefined) return undefined;
		const auth = await authorize({ model: model.id as ModelId }, context);
		const streams = streamsFor(code, model);
		if (streams === undefined) return undefined;

		const providerId = provider.thing;
		const modelCopy: Model<Api> = { ...model, provider: providerId as Model<Api>["provider"] };
		const wrapper: Provider = {
			id: providerId,
			name: provider.ref.info.value.providerName,
			auth: {
				apiKey: {
					name: provider.ref.info.value.providerName,
					resolve: async () => ({
						auth: {
							apiKey: auth.auth.apiKey,
							headers: stringHeaders(auth.auth.headers),
							baseUrl: auth.auth.baseUrl,
						},
						env: auth.env,
					}),
				},
			},
			getModels: () => [modelCopy],
			stream: (sent, transcript, options) => streams.stream(sentForCode(code, sent), transcript, options),
			streamSimple: (sent, transcript, options) => {
				const sentModel = sentForCode(code, sent);
				const level = clampThinkingLevel(sentModel, (call.thinking ?? "off") as never);
				return streams.streamSimple(sentModel, transcript, {
					...options,
					reasoning: level === "off" ? undefined : (level as never),
				});
			},
		};

		const models = createModels({ identity: { client: "pi-roam" } });
		models.setProvider(wrapper);
		const message = await models.completeSimple(
			modelCopy,
			{
				systemPrompt: call.system,
				messages: [
					{
						role: "user",
						content: [{ type: "text", text: call.user }],
						timestamp: Date.now(),
					},
				],
			},
			{ maxTokens: AUTO_NAME_MAX_TOKENS, cacheRetention: "none" },
		);
		if (message.stopReason === "aborted") return undefined;
		const text = message.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		return sanitizeTitle(text);
	} catch {
		return undefined;
	}
}

/** The request code for `model`: its kind's provider when it streams the model's API, else pi-ai's lazy code of it. */
function streamsFor(code: Provider, model: Model<Api>): ProviderStreams | undefined {
	const apis = new Set<string>([...(code.chatApis ?? []), ...code.getModels().map((listed) => listed.api)]);
	if (apis.has(model.api)) return toStreams(code);
	// A plain kind (no configuration of its own) streams its own models even when its listed APIs differ; a bound
	// kind's custom model on an API its provider doesn't stream goes through pi-ai's lazy request code of that API.
	return LAZY_APIS[model.api]?.() ?? toStreams(code);
}

/** pi-ai's provider as its two stream calls (what a request needs of it). */
function toStreams(provider: Provider): ProviderStreams {
	return {
		stream: (model, context, options) => provider.stream(model, context, options),
		streamSimple: (model, context, options) => provider.streamSimple(model, context, options),
	};
}

/** `model` as the request code takes it: under the pi-ai provider's own id. */
function sentForCode(code: Provider, model: Model<Api>): Model<Api> {
	return { ...model, provider: code.id as Model<Api>["provider"] };
}

/** A request's auth headers as pi-ai's header map: null values (a header removed) left out. */
function stringHeaders(
	headers: Readonly<Record<string, string | null>> | undefined,
): Readonly<Record<string, string>> | undefined {
	if (headers === undefined) return undefined;
	const kept: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		if (typeof value === "string") kept[name] = value;
	}
	return Object.keys(kept).length === 0 ? undefined : kept;
}
