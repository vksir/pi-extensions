// The plugin on a session's worker: records every terminal model response (usage, model, duration)
// through the server's SQLite store.

import { contribute, defineFacet, reportError, Workspace } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { TokenUsageFeed, type TurnUsage } from "./own.ts";
import { tokenStatsPlugin } from "./plugin.ts";

/** 非负有限数取整；其他一律按 0。 */
function counter(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** 非负有限数原样（cost 等浮点）；其他按 0。 */
function amount(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export default defineFacet((host, _self) => {
	// 记录器：挂在 session 的 worker 上，持有到 server 的用量上报引用与当前会话 workspace 引用。
	contribute(host, tokenStatsPlugin.id("recorder"), (part) => {
		const runtime = part.registry(WorkerRuntime);
		const session = runtime.value.session;

		const opened = part.open(
			async (context) => ({
				feed: runtime.value.host.hold(TokenUsageFeed, {}, context),
				here: runtime.value.host.hold(Workspace, { workspace: session }, context),
			}),
			({ feed, here }) => {
				feed.release();
				here.release();
			},
		);

		part.contribute(HarnessPlugins, [
			defineExtension({
				name: tokenStatsPlugin.id("recorder"),
				hooks: [
					hook(GenerationTask, {
						// Durable 的 afterResponse 拿到每个终态 provider 消息（重试、失败、成功都算一次响应）。
						afterResponse: async (message, api, context) => {
							try {
								const usage = message.usage;
								if (usage === undefined) return;
								const input = counter(usage.input);
								const output = counter(usage.output);
								const cacheRead = counter(usage.cacheRead);
								const cacheWrite = counter(usage.cacheWrite);
								const cost = amount(usage.cost?.total);
								// 失败/中止且没有任何计费的响应不记，避免把空错误尝试算成 turn。
								if (
									input === 0 &&
									output === 0 &&
									cacheRead === 0 &&
									cacheWrite === 0 &&
									cost === 0 &&
									(message.stopReason === "error" || message.stopReason === "aborted")
								)
									return;

								const at = api.now();
								const provider = message.provider?.trim() || "unknown";
								const model =
									message.provider && message.model
										? `${message.provider}/${message.model}`
										: message.model?.trim() || "unknown";
								const durationMs =
									typeof message.durationMs === "number" &&
									Number.isFinite(message.durationMs) &&
									message.durationMs >= 0
										? Math.round(message.durationMs)
										: undefined;

								const { feed, here } = opened.value;
								let sessionName: string | undefined;
								try {
									if (here.state.value.kind === "live") {
										const name = here.info.value.name.trim();
										if (name.length > 0) sessionName = name;
									}
								} catch {
									/* 会话引用还没 live：省略会话名 */
								}

								const turn: TurnUsage = {
									at,
									provider,
									model,
									input,
									output,
									cacheRead,
									cacheWrite,
									cost,
									...(durationMs === undefined ? {} : { durationMs }),
									...(sessionName === undefined ? {} : { sessionName }),
								};
								await feed.record(turn, context);
							} catch (error) {
								// 落库失败不能影响模型响应本身
								reportError("token-stats: recording usage", error);
							}
						},
					}),
				],
			}),
		]);
	});
});
