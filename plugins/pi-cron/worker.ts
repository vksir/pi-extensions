// The cron plugin on a session's worker: the `cron` tool (one tool, the pi extension's own interface), behind code mode
// in the kind's namespace `vksir__cron__tools`, the main conversation's only (`scope: "main"`: a subagent schedules
// nothing), while its one switch is on (`switchedTools`), in the kind's namespace with its own make, config and switch
// (`switchesTools`). Each call goes to the server's `Cron` object for this session (its admission's session, never an
// argument); the server decides, and this tool answers the pi extension's own English words (piCronPrompt), with the
// facts Pi Roam keeps: the job belongs to this session and outlives a restart.

import {
	agentTool,
	bool,
	defineFacet,
	described,
	isChordError,
	obj,
	oneOf,
	opt,
	str,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { truncate } from "../lib/text.ts";
import { ERROR_PREFIX, piCronPrompt } from "../prompt/pi-cron.ts";
import { CRON_SWITCHES, CronJobId, CronToolsKind, type JobView, PROMPT_MAX, SCHEDULE_MAX } from "./contract.ts";
import { relative } from "./cron.ts";
import { Cron } from "./own.server.ts";

/** How much of a job's prompt the list shows. */
const PROMPT_PREVIEW = 80;

/** A job as the tool's list shows it. */
function listRow(job: JobView, now: number): string {
	const w = piCronPrompt.results;
	const next = w.nextIn(relative(job.nextFireAt - now));
	const fired = job.fireCount > 0 ? w.firedCount(job.fireCount) : "";
	const missed = job.missed > 0 ? w.missedCount(job.missed) : "";
	const kind = job.recurring ? "" : w.oneShot;
	return w.listRow(job.id, job.human, job.cron, next, fired + missed + kind, truncate(job.prompt, PROMPT_PREVIEW));
}

/** The refused call's words: an invalid call or state as the pi extension's `Error: …` result; anything else rethrown. */
function failure(error: unknown): string {
	if (isChordError(error, "invalid")) return ERROR_PREFIX + error.message;
	throw error;
}

/** The `cron` tool's one definition (its switch is `cron`). */
function cronTool() {
	return defineTool({
		name: agentTool(CronToolsKind.name, "cron"),
		description: piCronPrompt.declarations.cron.description,
		parameters: obj({
			action: described(oneOf("create", "list", "delete"), piCronPrompt.declarations.cron.parameters.action),
			cron: opt(described(str({ max: SCHEDULE_MAX }), piCronPrompt.declarations.cron.parameters.cron)),
			prompt: opt(described(str({ max: PROMPT_MAX }), piCronPrompt.declarations.cron.parameters.prompt)),
			recurring: opt(described(bool(), piCronPrompt.declarations.cron.parameters.recurring)),
			id: opt(described(CronJobId, piCronPrompt.declarations.cron.parameters.id)),
		}),
		structuredOutputSchema: str(),
		scope: "main",
		execute: async (params, _api, context) => {
			const text = await chord(async (ctx): Promise<string> => {
				const cron = await ctx.get(Cron, {});
				switch (params.action) {
					case "create": {
						if (!params.cron || !params.prompt) return ERROR_PREFIX + piCronPrompt.results.errors.createMissing();
						try {
							const job = await cron.create(
								{ cron: params.cron, prompt: params.prompt, recurring: params.recurring !== false },
								ctx,
							);
							const when = new Date(job.nextFireAt).toLocaleString();
							return job.recurring
								? piCronPrompt.results.createdRecurring(job.id, job.human, when)
								: piCronPrompt.results.createdOnce(job.id, job.human, when);
						} catch (error) {
							return failure(error);
						}
					}
					case "list": {
						const { jobs } = await cron.list({}, ctx);
						if (jobs.length === 0) return piCronPrompt.results.listEmpty();
						const now = Date.now();
						return jobs.map((job) => listRow(job, now)).join("\n");
					}
					case "delete": {
						if (!params.id) return ERROR_PREFIX + piCronPrompt.results.errors.idRequired();
						const { deleted } = await cron.delete({ id: params.id }, ctx);
						return deleted
							? piCronPrompt.results.deleted(params.id)
							: ERROR_PREFIX + piCronPrompt.results.errors.unknownJob(params.id);
					}
					default:
						return ERROR_PREFIX + piCronPrompt.results.errors.unknownAction(String(params.action));
				}
			}, context);
			return answered(text);
		},
	});
}

export default defineFacet((_host, self) => {
	switchedTools(self, CronToolsKind, [cronTool()]);
	switchesTools(self, CronToolsKind, {
		description: piCronPrompt.declarations.cron.description,
		instructions: piCronPrompt.system.namespace.instructions,
		names: CRON_SWITCHES,
		seed: "VK Cron",
		scope: "main",
	});
});
