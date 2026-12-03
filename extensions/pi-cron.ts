/**
 * pi-cron —— 进程级 cron job
 *
 * 两个入口：
 *   /cron [间隔] [once] <prompt> | /cron list | /cron delete [id]   人工，间隔由代码解析（省略则 15m）
 *   cron(action: create | list | delete)                            模型，自行构造 cron 表达式
 *
 * 存续域为「进程级」：
 *   - cron job 表挂在 globalThis 上，因此活过 `/reload` 与 `/resume`。扩展在 reload
 *     时会被真正重新导入（pi loader 用 jiti 且 moduleCache: false），模块级变量
 *     必丢，globalThis 是唯一能跨 reload 存活又不跨进程的载体。
 *   - 进程退出时 globalThis 随之消失，无需任何清理代码。
 *
 * 常驻上下文只有 `cron` 工具的 description + 参数 schema；人工命令不占常驻。
 * 文案在 `extensions/prompt/pi-cron.ts`：跨调用的规则（进程级存续域）随 description 常驻一次，
 * 单次行为（创建后立即执行、回执）仍在返回文本里，调用后付费。
 */

import { randomUUID } from "node:crypto";
import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { createActivityView, onActivityHello, publishCron } from "./lib/activity.ts";
import { ERROR_PREFIX, piCronPrompt } from "./prompt/pi-cron.ts";
import {
	cronToHuman,
	cronToHumanZh,
	formatWhen,
	framePrompt,
	relative,
	relativeZh,
	unframePrompt,
} from "./lib/cron/presentation.ts";
import {
	expandField,
	intervalToCron,
	nextCronRun,
	oneShotCron,
	parseCron,
	parseInterval,
} from "./lib/cron/schedule.ts";
import { renderLineBox, type EntryLine } from "./lib/render.ts";
import { isExtensionEnabled } from "./lib/settings.ts";
import { truncate } from "./lib/text.ts";

// 纯逻辑拆到 lib/，仍从本模块转出，保持既有导入路径可用。
export {
	cronToHuman,
	cronToHumanZh,
	expandField,
	framePrompt,
	intervalToCron,
	nextCronRun,
	oneShotCron,
	parseCron,
	parseInterval,
	unframePrompt,
};
export type { CronConversion, CronFields } from "./lib/cron/schedule.ts";

// ─── 常量 ───

const MAX_JOBS = 64;
/** setTimeout 的安全分块：2^31-1 ms ≈ 24.8 天，取 6 小时留足余量 */
const TICK_CHUNK_MS = 6 * 60 * 60 * 1000;
const SETTINGS_KEY = "pi-cron";
const STORE_KEY = Symbol.for("vksir.pi-cron.jobs");
const CUSTOM_TYPE = "pi-cron";
const INFO_TYPE = "pi-cron-info";
const PROMPT_PREVIEW = 80;
/** 省略间隔时的默认值：`/cron <prompt>` 即「每 15 分钟」 */
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_INTERVAL_LABEL = "15m";

// ─── 类型 ───

interface CronJob {
	id: string;
	cron: string;
	prompt: string;
	recurring: boolean;
	createdAt: number;
	/** 下一次触发的绝对时间；Infinity 表示「正在等待 agent 空闲」 */
	nextFireAt: number;
	fireCount: number;
	/** 欠跑计数：agent 忙碌期间到期的次数（合并后至多补一次触发） */
	backlog: number;
}

interface CronStore {
	jobs: CronJob[];
}

interface CronMessageDetails {
	id: string;
	cron: string;
	fireCount: number;
	catchUp: boolean;
}

interface CronToolDetails {
	action: "create" | "list" | "delete";
	jobs?: Array<{
		id: string;
		cron: string;
		human: string;
		prompt: string;
		recurring: boolean;
		fireCount: number;
		nextFireAt: number | null;
	}>;
	error?: string;
}

/** 命令结果行：tone 由 registerEntryRenderer 映射到 theme 颜色。 */
type CronInfoLine = EntryLine;

interface CronInfoEntry {
	lines: CronInfoLine[];
}

/** createJob 的结果：错误以代码回报，由调用方渲染各自语言的文案 */
type CreateResult =
	| { ok: true; job: CronJob; next: Date }
	| { ok: false; code: "invalid-cron" | "no-match" | "too-many" };

// ─── 进程级 cron job 表 ───

function store(): CronStore {
	const g = globalThis as unknown as Record<symbol, CronStore | undefined>;
	let s = g[STORE_KEY];
	if (!s) {
		s = { jobs: [] };
		g[STORE_KEY] = s;
	}
	return s;
}

// ─── /cron 命令文案 ───

const USAGE_LINES: CronInfoLine[] = [
	{ text: "用法：", tone: "text" },
	{ text: "/cron [间隔] [once] <prompt>   创建定时任务（省略间隔默认 15m）", tone: "dim" },
	{ text: "/cron list                     列出当前任务", tone: "dim" },
	{ text: "/cron delete [id]              删除任务（省略 id 则弹出选择）", tone: "dim" },
	{ text: "", tone: "dim" },
	{ text: "间隔：Ns / Nm / Nh / Nd，可复合（如 1h30m）；cron 最小粒度 1 分钟，秒级向上取整", tone: "dim" },
	{ text: "once：只触发一次（从现在算起 <间隔> 之后），触发后自动删除", tone: "dim" },
	{ text: "不加 once：循环触发，且创建后立即执行一次", tone: "dim" },
	{ text: `省略间隔时按 ${DEFAULT_INTERVAL_LABEL} 处理，如 /cron 检查构建状态`, tone: "dim" },
];

function jobLines(job: CronJob, now: number): CronInfoLine[] {
	const when = Number.isFinite(job.nextFireAt) ? `${relativeZh(job.nextFireAt - now)}后` : "等待空闲";
	const fired = job.fireCount > 0 ? ` · 已触发 ${job.fireCount} 次` : "";
	const missed = job.backlog > 0 ? ` · 漏跑 ${job.backlog} 次` : "";
	const kind = job.recurring ? "" : " · 一次性";
	return [
		{ text: `${job.id} · ${cronToHumanZh(job.cron)} (${job.cron}) · ${when}${fired}${missed}${kind}`, tone: "text" },
		{ text: `↳ ${truncate(job.prompt, PROMPT_PREVIEW)}`, tone: "dim" },
	];
}

// ─── 扩展 ───

export default function (pi: ExtensionAPI) {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	// 视图在扩展自己的 agent 事件 handler 之前创建：settle 时 `run` 已经先落成 false。
	const activity = createActivityView(pi);

	// ─── 调度器 ───

	let timer: ReturnType<typeof setTimeout> | null = null;
	/** 最近一次的 ctx，用于查询 agent 是否空闲；session_start 时刷新 */
	let currentCtx: ExtensionContext | undefined;

	const jobs = (): CronJob[] => store().jobs;

	/** 把 cron 快照发到活动状态总线：pending 进 working，scheduled 只保活。 */
	const publishActivity = (): void => {
		const now = Date.now();
		const list = jobs();
		publishCron(pi, {
			pending: list.filter((job) => job.backlog > 0 || job.nextFireAt <= now).length,
			scheduled: list.length,
		});
	};

	onActivityHello(pi, publishActivity);
	publishActivity();

	function nextRun(job: CronJob, from: number): number {
		const fields = parseCron(job.cron);
		if (!fields) return Number.POSITIVE_INFINITY;
		const next = nextCronRun(fields, new Date(from));
		return next ? next.getTime() : Number.POSITIVE_INFINITY;
	}

	function removeJob(id: string): boolean {
		const list = jobs();
		const i = list.findIndex((t) => t.id === id);
		if (i < 0) return false;
		list.splice(i, 1);
		return true;
	}

	function earliestFire(): number | null {
		let min: number | null = null;
		for (const t of jobs()) {
			if (!Number.isFinite(t.nextFireAt)) continue;
			if (min === null || t.nextFireAt < min) min = t.nextFireAt;
		}
		return min;
	}

	/** 单一定时器指向最近的 deadline；变更或触发后重算 */
	function arm(): void {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		publishActivity();
		const next = earliestFire();
		if (next === null) return;

		const delay = Math.max(0, next - Date.now());
		const long = delay > TICK_CHUNK_MS;
		timer = setTimeout(
			() => {
				timer = null;
				if (long) arm();
				else tick();
			},
			Math.min(delay, TICK_CHUNK_MS),
		);
		timer.unref?.();
	}

	/** 校验、限量、入表并重新武装定时器；工具与 /cron 命令共用 */
	function createJob(rawCron: string, prompt: string, recurring: boolean): CreateResult {
		const expr = rawCron.trim().replace(/\s+/g, " ");
		const fields = parseCron(expr);
		if (!fields) return { ok: false, code: "invalid-cron" };

		const next = nextCronRun(fields, new Date());
		if (!next) return { ok: false, code: "no-match" };

		if (jobs().length >= MAX_JOBS) return { ok: false, code: "too-many" };

		const job: CronJob = {
			id: randomUUID().slice(0, 8),
			cron: expr,
			prompt,
			recurring,
			createdAt: Date.now(),
			nextFireAt: next.getTime(),
			fireCount: 0,
			backlog: 0,
		};
		jobs().push(job);
		arm();
		return { ok: true, job, next };
	}

	function inject(job: CronJob, catchUp: boolean): void {
		pi.sendMessage(
			{
				customType: CUSTOM_TYPE,
				content: framePrompt(job),
				display: true,
				details: {
					id: job.id,
					cron: job.cron,
					fireCount: job.fireCount,
					catchUp,
				} as CronMessageDetails,
			},
			{ triggerTurn: true },
		);
	}

	function deliver(job: CronJob): void {
		const catchUp = job.backlog > 0;
		job.fireCount += 1;
		job.backlog = 0;

		if (job.recurring) job.nextFireAt = nextRun(job, Date.now());
		else removeJob(job.id);

		inject(job, catchUp);
	}

	/**
	 * 作废欠跑（D51：手动打断不补跑）。
	 * 一次性 job 的唯一那次已过期（nextFireAt 已推成 Infinity），留着只会变成永不触发的僵尸，
	 * 一并删除；循环 job 的排期在 tick 里已推进到未来，删掉欠跑即可照常继续。
	 */
	function discardBacklog(job: CronJob): void {
		if (job.backlog === 0) return;
		job.backlog = 0;
		if (!job.recurring && !Number.isFinite(job.nextFireAt)) removeJob(job.id);
	}

	/** 能插入新消息：本进程没有 run/compaction，且整棵树没有 bg / working 子代理。 */
	const canWake = (): boolean => Boolean(currentCtx?.isIdle() && !activity.state.busyForCron);

	let wakeTimer: ReturnType<typeof setTimeout> | undefined;
	let waking = false;

	/** 等一次事件循环再投递：让 settle 的其它 handler 和活动视图先落定。 */
	function scheduleWake(): void {
		if (wakeTimer !== undefined) return;
		wakeTimer = setTimeout(() => {
			wakeTimer = undefined;
			if (waking || !canWake()) return;
			const waiting = jobs().filter((job) => job.backlog > 0);
			if (waiting.length === 0) return;
			waiting.sort((a, b) => a.createdAt - b.createdAt);
			waking = true;
			try {
				deliver(waiting[0]!);
			} finally {
				waking = false;
			}
			arm();
		}, 0);
		wakeTimer.unref?.();
	}

	// bg 结束、子代理停下、run settle 都会让 busyForCron 变回 false：这时补一次欠跑。
	activity.onChange((state) => {
		if (!state.busyForCron) scheduleWake();
	});

	/**
	 * 创建后的首次执行（D6：创建即执行，仅循环任务）。
	 * 与定期触发同一通道：整棵树空闲才注入；忙碌时记欠跑，等活动状态变空闲后补跑。
	 */
	function runImmediately(job: CronJob): void {
		if (canWake()) {
			deliver(job);
			arm();
			return;
		}
		job.backlog += 1;
		arm();
	}

	function tick(): void {
		const now = Date.now();
		const due = jobs().filter((t) => t.nextFireAt <= now);
		if (due.length === 0) {
			arm();
			return;
		}

		// 整棵树还有活：只记欠跑并推进排期，等 idle 后补一次。
		if (!canWake()) {
			for (const t of due) {
				t.backlog += 1;
				t.nextFireAt = t.recurring ? nextRun(t, now) : Number.POSITIVE_INFINITY;
			}
			arm();
			return;
		}

		due.sort((a, b) => a.nextFireAt - b.nextFireAt);
		const first = due[0]!;
		// 同批其余 cron job 记为欠跑，等空闲后逐个补（serialize 触发，避免并发注入）
		for (const t of due) {
			if (t === first) continue;
			t.backlog += 1;
			t.nextFireAt = t.recurring ? nextRun(t, now) : Number.POSITIVE_INFINITY;
		}
		deliver(first);
		arm();
	}

	// ─── 事件绑定 ───

	pi.on("session_start", (_event, ctx) => {
		currentCtx = ctx;
		publishActivity();
		arm();
	});

	pi.on("session_shutdown", () => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		if (wakeTimer !== undefined) {
			clearTimeout(wakeTimer);
			wakeTimer = undefined;
		}
	});

	// 收工后补欠跑；一次一个，下一次 settle / 活动状态变空闲再补下一个。
	pi.on("agent_settled", (event, ctx) => {
		currentCtx = ctx;
		// 手动打断（Esc）：不补跑。用户按 Esc 是要「停」，此刻再注一条延迟的触发等于无视打断，
		// 且会立刻起一轮新会话；到期的欠跑直接作废（D51）。
		if (event.aborted) {
			for (const t of [...jobs()]) discardBacklog(t);
			arm();
			return;
		}
		scheduleWake();
		arm();
	});

	// ─── 触发消息渲染器 ───

	// 触发时注入的消息。头行让 TUI 一眼认出是 cron job（带 id，便于对应 /cron list）；
	// 正文用 unframePrompt 剥掉给模型看的包装，只显示 prompt 原貌。
	// 展示形式对齐 pi 自己的 [skill] 加载块：Box(1,1) 上下各留一空行 + customMessageBg
	// 底色 + \x1b[1m[..]\x1b[22m 加粗方括号标签。不做折叠——正文总是可见。
	pi.registerMessageRenderer<CronMessageDetails>(CUSTOM_TYPE, (message, _options, theme) => {
		const d = message.details;
		const schedule = d ? cronToHuman(d.cron) : "cron job";
		const id = d?.id ? `${d.id} · ` : "";
		const meta = d ? ` · 第 ${d.fireCount} 次触发${d.catchUp ? " · 补跑" : ""}` : "";
		const raw =
			typeof message.content === "string"
				? message.content
				: message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("");
		const body = unframePrompt(raw);

		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(
			new Text(
				theme.fg("toolTitle", theme.bold("cron")) + theme.fg("muted", ` ${id}${schedule}`) + theme.fg("dim", meta),
				0,
				0,
			),
		);
		box.addChild(new Text(body.split("\n").map((line) => theme.fg("muted", line)).join("\n"), 0, 0));
		return box;
	});

	// ─── /cron 命令（人工入口，间隔由代码解析，不经过 LLM） ───

	const info = (lines: CronInfoLine[]): void => pi.appendEntry<CronInfoEntry>(INFO_TYPE, { lines });

	pi.registerEntryRenderer<CronInfoEntry>(INFO_TYPE, (entry, _options, theme) =>
		renderLineBox(theme, entry.data?.lines ?? []),
	);

	pi.registerCommand("cron", {
		description: "定时任务：/cron [间隔] [once] <prompt>（间隔省略则 15m） | /cron list | /cron delete [id]",
		getArgumentCompletions: (prefix) => {
			if (prefix.trim().includes(" ")) return null;
			const typed = prefix.trim();
			const options = ["list", "delete", "1m", "5m", "15m", "30m", "1h", "6h", "1d"];
			const items = options.filter((o) => o.startsWith(typed)).map((o) => ({ value: o, label: o }));
			return items.length > 0 ? items : null;
		},
		handler: async (rawArgs, ctx) => {
			const args = rawArgs.trim();
			if (!args) {
				info(USAGE_LINES);
				return;
			}

			const [head, ...tail] = args.split(/\s+/);

			if (head === "list") {
				const list = jobs();
				if (list.length === 0) {
					info([{ text: "当前没有定时任务。", tone: "muted" }]);
					return;
				}
				const now = Date.now();
				info([
					{ text: `共 ${list.length} 个定时任务`, tone: "text" },
					{ text: "", tone: "dim" },
					...list.flatMap((job) => jobLines(job, now)),
				]);
				return;
			}

			if (head === "delete") {
				const id = tail[0];
				if (id) {
					if (!removeJob(id)) {
						info([{ text: `✗ 没有 id 为 ${id} 的定时任务，用 /cron list 查看`, tone: "error" }]);
						return;
					}
					arm();
					info([{ text: `✓ 已删除定时任务 ${id}`, tone: "success" }]);
					return;
				}

				const list = jobs();
				if (list.length === 0) {
					info([{ text: "当前没有定时任务。", tone: "muted" }]);
					return;
				}
				if (ctx.mode !== "tui") {
					info([{ text: "✗ 非交互模式需要显式指定 id：/cron delete <id>", tone: "error" }]);
					return;
				}
				const labels = list.map((job) => `${job.id} · ${cronToHumanZh(job.cron)} · ${truncate(job.prompt, 40)}`);
				const chosen = await ctx.ui.select("删除哪个定时任务？", labels);
				if (!chosen) return;
				const target = list[labels.indexOf(chosen)];
				if (!target) return;
				removeJob(target.id);
				arm();
				info([{ text: `✓ 已删除定时任务 ${target.id}`, tone: "success" }]);
				return;
			}

			// 首 token 以数字开头才算间隔（`5m`、`1h30m`）；否则整行都是 prompt，走默认间隔
			const explicitInterval = /^\d/.test(head);
			const interval = explicitInterval ? parseInterval(head) : DEFAULT_INTERVAL_MS;
			if (interval === null) {
				info([{ text: `✗ 无法识别的间隔「${head}」`, tone: "error" }, { text: "", tone: "dim" }, ...USAGE_LINES]);
				return;
			}

			// 首 token 不是间隔时，它会与剩余 token 一起作为 prompt（`/cron once <prompt>` 也走这里）
			const body = explicitInterval ? tail : [head, ...tail];
			const once = body[0]?.toLowerCase() === "once";
			const prompt = (once ? body.slice(1) : body).join(" ").trim();
			if (!prompt) {
				info([{ text: "✗ 缺少 prompt", tone: "error" }, { text: "", tone: "dim" }, ...USAGE_LINES]);
				return;
			}

			const conversion = intervalToCron(interval);
			const result = once
				? createJob(oneShotCron(interval, new Date()).cron, prompt, false)
				: createJob(conversion.cron, prompt, true);

			if (!result.ok) {
				const reason =
					result.code === "too-many"
						? `定时任务数已达上限 ${MAX_JOBS}，请先用 /cron delete 删掉一个`
						: result.code === "invalid-cron"
							? "内部错误：生成了非法的 cron 表达式"
							: "内部错误：该排期在未来一年内没有匹配时刻";
				info([{ text: `✗ 创建失败：${reason}`, tone: "error" }]);
				return;
			}

			const { job, next } = result;
			const now = Date.now();
			const confirmation: CronInfoLine[] = [
				{ text: `✓ 已创建${once ? "一次性" : "循环"}定时任务 ${job.id}`, tone: "success" },
				{
					text: once
						? `触发时刻 ${formatWhen(next.getTime(), now)}`
						: `${cronToHumanZh(job.cron)} · 下次触发 ${formatWhen(next.getTime(), now)}`,
					tone: "text",
				},
			];
			if (!explicitInterval)
				confirmation.push({ text: `未指定间隔，按默认 ${DEFAULT_INTERVAL_LABEL} 处理`, tone: "dim" });
			if (!once && conversion.note) confirmation.push({ text: `⚠ ${conversion.note}`, tone: "warning" });
			if (!once) confirmation.push({ text: `取消：/cron delete ${job.id}`, tone: "dim" });
			info(confirmation);

			// D6：循环任务创建后立即执行一次；一次性任务等它唯一的触发时刻
			if (!once) runImmediately(job);
		},
	});

	// ─── 工具 ───

	const fail = (action: CronToolDetails["action"], message: string) => ({
		content: [{ type: "text" as const, text: `${ERROR_PREFIX}${message}` }],
		details: { action, error: message } as CronToolDetails,
	});

	pi.registerTool({
		name: "cron",
		label: "Cron",
		description: piCronPrompt.declarations.cron.description,
		parameters: Type.Object({
			action: StringEnum(["create", "list", "delete"] as const, {
				description: piCronPrompt.declarations.cron.parameters.action,
			}),
			cron: Type.Optional(Type.String({ description: piCronPrompt.declarations.cron.parameters.cron })),
			prompt: Type.Optional(Type.String({ description: piCronPrompt.declarations.cron.parameters.prompt })),
			recurring: Type.Optional(Type.Boolean({ description: piCronPrompt.declarations.cron.parameters.recurring })),
			id: Type.Optional(Type.String({ description: piCronPrompt.declarations.cron.parameters.id })),
		}),

		async execute(_toolCallId, params) {
			switch (params.action) {
				case "create": {
					if (!params.cron || !params.prompt)
						return fail("create", piCronPrompt.results.errors.createMissing());

					const result = createJob(params.cron, params.prompt, params.recurring !== false);
					if (!result.ok) {
						if (result.code === "invalid-cron") {
							return fail("create", piCronPrompt.results.errors.invalidCron(params.cron));
						}
						if (result.code === "no-match") {
							return fail("create", piCronPrompt.results.errors.noMatch(params.cron));
						}
						return fail("create", piCronPrompt.results.errors.tooMany(MAX_JOBS));
					}

					const { job, next } = result;
					const when = next.toLocaleString();
					const human = cronToHuman(job.cron);
					return {
						content: [
							{
								type: "text" as const,
								text: job.recurring
									? piCronPrompt.results.createdRecurring(job.id, human, when)
									: piCronPrompt.results.createdOnce(job.id, human, when),
							},
						],
						details: { action: "create" } as CronToolDetails,
					};
				}

				case "list": {
					const list = jobs();
					if (list.length === 0) {
						return {
							content: [{ type: "text" as const, text: piCronPrompt.results.listEmpty() }],
							details: { action: "list", jobs: [] } as CronToolDetails,
						};
					}

					const lines = list.map((t) => {
						const next = Number.isFinite(t.nextFireAt)
							? `next in ${relative(t.nextFireAt - Date.now())}`
							: "waiting for idle";
						const fired = t.fireCount > 0 ? ` · fired ${t.fireCount}x` : "";
						const missed = t.backlog > 0 ? ` · ${t.backlog} missed` : "";
						const kind = t.recurring ? "" : " · one-shot";
						return piCronPrompt.results.listRow(
							t.id,
							cronToHuman(t.cron),
							t.cron,
							next,
							`${fired}${missed}${kind}`,
							truncate(t.prompt, PROMPT_PREVIEW),
						);
					});

					return {
						content: [{ type: "text" as const, text: lines.join("\n") }],
						details: {
							action: "list",
							jobs: list.map((t) => ({
								id: t.id,
								cron: t.cron,
								human: cronToHuman(t.cron),
								prompt: t.prompt,
								recurring: t.recurring,
								fireCount: t.fireCount,
								nextFireAt: Number.isFinite(t.nextFireAt) ? t.nextFireAt : null,
							})),
						} as CronToolDetails,
					};
				}

				case "delete": {
					if (!params.id) return fail("delete", piCronPrompt.results.errors.idRequired());
					if (!removeJob(params.id)) return fail("delete", piCronPrompt.results.errors.unknownJob(params.id));
					arm();
					return {
						content: [{ type: "text" as const, text: piCronPrompt.results.deleted(params.id) }],
						details: { action: "delete" } as CronToolDetails,
					};
				}

				default:
					return fail("list", piCronPrompt.results.errors.unknownAction(String(params.action)));
			}
		},

		renderCall(args, theme) {
			let text = `${theme.fg("toolTitle", theme.bold("cron"))} ${theme.fg("muted", args.action)}`;
			if (args.cron) text += ` ${theme.fg("muted", args.cron)}`;
			if (args.id) text += ` ${theme.fg("muted", args.id)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme) {
			const details = result.details as CronToolDetails | undefined;
			if (details?.error) return new Text(theme.fg("error", `Error: ${details.error}`), 0, 0);

			const first = result.content[0];
			const text = first?.type === "text" ? first.text : "";
			if (details?.action === "list" && (details.jobs?.length ?? 0) > 0 && !expanded) {
				const shown = details.jobs!.slice(0, 5);
				const head = theme.fg("muted", `${details.jobs!.length} cron job(s):`);
				const rows = shown.map(
					(t) =>
						`${theme.fg("accent", t.id)} ${theme.fg("muted", t.human)} ${theme.fg("dim", `(${t.cron})`)} ${theme.fg("muted", truncate(t.prompt, 40))}`,
				);
				const more = details.jobs!.length > shown.length
					? `\n${theme.fg("dim", `... ${details.jobs!.length - shown.length} more`)}`
					: "";
				return new Text([head, ...rows].join("\n") + more, 0, 0);
			}
			return new Text(theme.fg("muted", text), 0, 0);
		},
	});
}
