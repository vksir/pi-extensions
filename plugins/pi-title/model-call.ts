// One title request through the session's own pi-ai `Models` (the harness's), outside any conversation's transcript:
// the model comes from the `Models` collection the harness composed from the session's held model providers
// (`HookApi.models`), so a bound provider authorizes the request at dispatch exactly as the agent's own requests do
// (the providers plugin pairs each request's auth with the model definition's revision). Nothing is written to the
// transcript or to Durable. Every failure answers `undefined`: naming is icing, never an error in the session.

import { type Context as ChordContext, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { Api, Model, Models } from "@earendil-works/pi-roam/v1/worker";
import { AUTO_NAME_MAX_TOKENS, fitTitle, sanitizeTitle } from "./naming.ts";

/** One title request: what it needs, already resolved by the worker. */
export interface TitleCall {
	/** The harness's `Models` collection for this session's worker (`HookApi.models`). */
	readonly models: Models;
	/** The model to call, from `models.getModel(provider, id)` under the model provider's own id. */
	readonly model: Model<Api>;
	/** The system prompt (`plugins/prompt/pi-title.ts`). */
	readonly system: string;
	/** The first message's text, cleaned and bounded by the caller. */
	readonly user: string;
	/** The worker routine's context: cancels the request. */
	readonly context: ChordContext;
}

/**
 * Asks the model for a title (2-6 words); answers the cleaned title or undefined when no title could be had (no
 * request code, authorize refused, a request error, empty output). Never throws.
 */
export async function completeTitle(call: TitleCall): Promise<string | undefined> {
	try {
		// No reasoning options: the provider wrapper clamps an absent level to "off" (no thinking), as the terminal
		// extension's title call does.
		const message = await call.models.completeSimple(
			call.model,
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
			{
				maxTokens: AUTO_NAME_MAX_TOKENS,
				cacheRetention: "none",
				sessionId: uuidv7(),
				signal: call.context.abortSignal,
			},
		);
		if (message.stopReason === "aborted") return undefined;
		const text = message.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		const title = sanitizeTitle(text);
		// Keep it within the rail's width: 32 display columns (16 CJK / 32 ASCII), broken at punctuation when possible.
		return title === undefined ? undefined : fitTitle(title);
	} catch {
		return undefined;
	}
}
