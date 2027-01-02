/**
 * VK Cron 的模型可见文案（唯一来源）。
 *
 * 规则见仓库 prompt 约定（extensions/prompt/README.md、docs/prompt-review.md）：
 * - 只放会进入模型上下文的英文文案，不 import 任何插件代码；
 * - 四段固定顺序：declarations（常驻·工具声明）、system（常驻·系统提示词）、results（每次调用·工具返回）、
 *   messages（每次投递·输入正文/作者）；
 * - 每条注明呈现场景；静态文案是常量，带变量的才是函数。
 *
 * 当前文案与原 pi 扩展 piCronPrompt 一致（只把「process-scoped」换成 Pi Roam 的会话/跨重启事实）。
 */

/** 错误结果的统一前缀。 */
export const ERROR_PREFIX = "Error: ";

export const piCronPrompt = {
	// ─── 常驻·工具声明 ───

	declarations: {
		cron: {
			/** 常驻·工具声明（同时是 code mode 命名空间的一行说明）。 */
			description:
				"Create, list, or delete cron jobs; a cron job delivers a prompt to you on a cron schedule. Cron jobs belong " +
				"to this session and outlive a restart.",
			/** 常驻·工具声明。 */
			parameters: {
				action: "create: schedule a cron job. list: show cron jobs. delete: cancel a cron job by id.",
				cron: "5-field cron (minute hour day-of-month month day-of-week), local time. Required for create.",
				prompt: "Prompt delivered verbatim on every fire. Required for create.",
				recurring: "Default true. false = fire once, then delete the cron job.",
				id: "Cron job id. Required for delete.",
			},
		},
	},

	// ─── 常驻·系统提示词 ───

	system: {
		namespace: {
			/** 常驻·系统提示词（code mode 命名空间按需展开的 instructions）。 */
			instructions:
				"A cron expression is 5 fields (minute hour day-of-month month day-of-week), local time. Each fire delivers a " +
				"job's prompt to this session's agent. Delete a job by its id when its prompt's completion condition is met.",
		},
	},

	// ─── 每次调用·工具返回 ───

	results: {
		/** 每次调用。循环任务创建成功；「立即执行一次」是行为约定，一次调用说一次。 */
		createdRecurring: (id: string, human: string, when: string) =>
			"cron job " +
			id +
			" created (" +
			human +
			", recurring). It fires next at " +
			when +
			"; run its prompt now as the first iteration instead of waiting for it.",

		/** 每次调用。一次性任务创建成功。 */
		createdOnce: (id: string, human: string, when: string) =>
			`cron job ${id} created (${human}, one-shot). It fires once at ${when}, then deletes itself.`,

		/** 每次调用。没有任务。 */
		listEmpty: () => "cron list: no jobs.",

		/** 每次调用。列表行；表格型文本，允许 `·` 与 `—`。 */
		listRow: (id: string, human: string, cron: string, next: string, flags: string, preview: string) =>
			`${id} — ${human} (${cron}) · ${next}${flags}: ${preview}`,

		/** 每次调用。删除成功。 */
		deleted: (id: string) => `cron job ${id} deleted.`,

		/** 每次调用。列表行片段：下次触发在多久之后。 */
		nextIn: (within: string) => `next in ${within}`,
		/** 每次调用。列表行片段：已触发次数。 */
		firedCount: (count: number) => ` · fired ${count}x`,
		/** 每次调用。列表行片段：待补次数。 */
		missedCount: (count: number) => ` · ${count} missed`,
		/** 每次调用。列表行片段：一次性任务。 */
		oneShot: " · one-shot",

		errors: {
			/** 每次调用。 */
			createMissing: () => "create requires both cron and prompt.",
			/** 每次调用。 */
			invalidCron: (cron: string) =>
				`invalid cron expression '${cron}'. Expected 5 fields: minute hour day-of-month month day-of-week.`,
			/** 每次调用。 */
			noMatch: (cron: string) => `cron expression '${cron}' does not match any calendar date in the next year.`,
			/** 每次调用。 */
			tooMany: (max: number) => `too many cron jobs (max ${max}).`,
			/** 每次调用。 */
			idRequired: () => "id is required for delete.",
			/** 每次调用。 */
			unknownJob: (id: string) => `no cron job with id '${id}'.`,
			/** 每次调用。 */
			unknownAction: (action: string) => `unknown action '${action}'.`,
		},
	},

	// ─── 每次投递·输入正文与作者 ───

	messages: {
		/** 每次投递。触发输入的作者名（sender 块里的 name）。 */
		authorName: "Cron",
		/** 每次投递。触发输入的头行。 */
		frameHeader: (id: string, cron: string, fire: number) => `[cron-job ${id} · ${cron} · fire ${fire}]`,
		/** 每次投递。循环任务的说明行。 */
		frameRecurring:
			"Delivered by a scheduled cron job. Cancel this job only when the prompt's stated completion condition is met.",
		/** 每次投递。一次性任务的说明行。 */
		frameOnce: "Delivered by a scheduled cron job. Run the prompt below.",
	},
} as const;
