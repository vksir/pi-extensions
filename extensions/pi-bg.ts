/**
 * pi-bg —— 后台运行的 bash 与 codemode
 *
 * 三个工具 + 一个人工入口，全部与内置工具的启用状态联动：
 *   bash_bg {command, timeout?}                    bash 的后台版本
 *   codemode_bg {code}                             codemode 的后台版本
 *   bg_ops {action: list | show | kill, id?}           查看 / 终止
 *   /bg [all | show <id> | kill <id>]               人工入口，0 常驻
 *
 * 任务 id 在一切文本里都写成 `bg_job <id>`（`jobRef`）：裸 8 位十六进制 id 与子 Agent 的
 * id 同形，模型会误调 `get_subagent_result`。模型可见文案统一在 `extensions/prompt/pi-bg.ts`；
 * 两条跨调用的守则都挂在 `bg_ops` 上——守则平铺进 rules 段本来就不分工具，而工具叫 `bg_ops`、
 * 任务本体叫 bg job（引用写作 `bg_job <id>`），挂一处就盖全。
 *
 * 两个后台工具都是**薄壳**，执行一律委托内置实现（ADR-0006）：
 *   - bash_bg 走 `ctx.executeTool("bash", ...)`；
 *   - codemode_bg 走 `createCodemodeExtension()` 造出的工具定义——`codemode` 的暴露是
 *     `model-only`，`ctx.executeTool` 根本调不到它（只认 direct / codemode / deferred），
 *     而 pi 只导出工厂、不导出沙箱，所以用一个吞掉 `registerTool` 的 shim 把真定义接住。
 *
 * 前台 bash / codemode 有**等待预算**（`extensionSetting.pi-bg.promoteAfterSeconds`，默认 180 秒，<= 0 关闭）：
 * 到点还没结束就把执行中的命令/脚本转成后台任务，立刻把控制权交还模型，进程/沙箱不重启
 * （ADR-0010）。实现方式是用同名注册覆盖内置工具，只换 `execute` 与 `renderResult`：
 *   - 传给它的是**自己的** AbortController，晋升前把父轮 Esc 转发下去，晋升时摘掉监听；
 *   - 晋升只发生在**模型直接调用**的那一层：嵌套调用（脚本里的 `tools.bash`、
 *     `bash_bg` 的委托）用 `tool_call` 事件的 `parentToolCallId` 与 id 形状判定，一律直通。
 *
 * 启用联动：三个工具都在 `session_start` 里注册，注册前读 `getActiveTools()`——bash /
 * codemode 未启用就根本不注册；schema 直接复用 `getAllTools()` 里内置工具的那一份，所以
 * pi 给内置工具加参数时这里不用跟。`prepareLoadout` 只兜「会话中途被 setActiveTools 关掉」
 * 这条 `session_start` 快照覆盖不到的路径。
 *
 * 完成回传走 `pi.sendMessage(..., { deliverAs: "steer", triggerTurn: true })`，
 * 与 Agent 后台模式同一通道：当前 turn 的工具跑完、下次 LLM 调用前投递；agent 空闲时立刻起一轮。
 * 绝不把工具入参的 signal 传给后台任务——父轮 Esc 会连坐。结果只有一条出口：
 * 结束后作为 `pi-bg` 消息回传；`bg_ops` 不再兼任「等」。
 *
 * TUI 回显与内置 bash 工具的结果卡片同一套折叠：完成消息、`bg_ops show`、`/bg show` 折叠时
 * 只画最后 5 个视觉行（`lib/tui/visual-tail.ts`），被截断时把正文脚注换成一行
 * `[Full output: … Truncated: showing X of Y lines]`。模型看到的正文不变，仍由内置工具截断。
 *
 * 在跑的任务另有一块常驻清单：编辑器下方的 widget（`lib/tui/bg-widget.ts`）按启动序列出普通
 * 任务与 `service` 两段，耗时 5 分钟内每秒、5–60 分钟每 15 秒、1 小时以上每 1 分钟刷新；
 * 0 个在跑时整块撤掉。`settings.json` 的 `extensionSetting.pi-bg.hud` 是它的开关，`/bg` 仍是完整列表。
 *
 * 存续域与会话绑定：`/new`、`/reload`、`/resume`、`/fork`、退出都会触发 `session_shutdown`，
 * 一律 abort 在跑任务；`/new` 与 `/reload` 还会重建扩展实例，任务表随之清空。唯一不伴随
 * shutdown 的 `session_start` 来自 `rebindCurrentSession`（同一会话内重绑定），那里保留在跑
 * 任务才是对的。
 */

import { StringEnum } from "@earendil-works/pi-ai";
import {
	createBashToolDefinition,
	createCodemodeExtension,
	type AgentToolResult,
	type AgentToolUpdateCallback,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionToolContext,
	type ToolDefinition,
	type ToolLoadout,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { onActivityHello, publishBg } from "./lib/activity.ts";
import { piBgPrompt } from "./prompt/pi-bg.ts";
import {
	type BgJob,
	type BgKind,
	type BgOrigin,
	type BgTruncation,
	KEEP_FINISHED,
	MAX_RUNNING,
	findJob,
	newJobId,
	originLabel,
	pruneFinished,
	runningJobs,
	summarizeLabel,
} from "./lib/bg/jobs.ts";
import {
	bgInfoJobs,
	bgWidgetData,
	budgetText,
	deliveryContent,
	elapsedText,
	errorText,
	listText,
	promoteText,
	startText,
	statusText,
} from "./lib/bg/format.ts";
import { BG_INFO_ENTRY, bgInfoEntryRenderer, type BgInfoEntry } from "./lib/tui/bg-info.ts";
import { BG_MESSAGE, bgMessageRenderer, type BgMessageDetails } from "./lib/tui/bg-message.ts";
import { BG_WIDGET_KEY, createBgWidget, type BgWidgetHandle } from "./lib/tui/bg-widget.ts";
import {
	backgroundCallRenderer,
	backgroundResultRenderer,
	bgOpsCallRenderer,
	bgOpsResultRenderer,
	promotingRenderResult,
	type BgJobSnapshot,
	type BgToolDetails,
} from "./lib/tui/bg-tools.ts";
import { type EntryLine } from "./lib/render.ts";
import { isExtensionEnabled, readExtensionSettings } from "./lib/settings.ts";
import { truncate } from "./lib/text.ts";

const INFO_TYPE = BG_INFO_ENTRY;
const SETTINGS_KEY = "pi-bg";
/** 不配置时前台工具的等待预算：3 分钟。 */
const DEFAULT_PROMOTE_SECONDS = 180;
/** 嵌套调用的 toolCallId 形状：`<调用方 id>/<n>`。 */
const NESTED_ID = /\//;

interface PiBgSettings {
	/** 总开关；默认 true，显式 false 时不注册任何工具、命令与事件。 */
	enabled?: boolean;
	promoteAfterSeconds?: number;
	/** 编辑器下方的在跑任务清单；默认 true，显式 false 关闭。 */
	hud?: boolean;
}

/** 有限后台任务的硬上限：1 小时。service 任务不受这个限制。 */
const TASK_MAX_RUNTIME_MS = 60 * 60 * 1000;

/** 后台执行的最小结果契约；两种后端（executeTool / 接住的内置定义）都归一到这里。 */
interface JobOutcome {
	result: ToolOutcome["result"];
	isError: boolean;
}

type ToolOutcome = Awaited<ReturnType<ExtensionToolContext["executeTool"]>>;

/** 在跑任务额外握着中止句柄；`bg_ops kill` 与 `session_shutdown` 都走它。 */
interface LiveJob extends BgJob {
	controller: AbortController;
}

/** 测试缝：让单测替换内置 bash 的构造，不真的起进程。 */
export interface RegisterPiBgOptions {
	createBash?: (cwd: string) => ToolDefinition;
	/** 测试缝：缩短 1 小时硬上限；生产不传。 */
	maxTaskRuntimeMs?: number;
}

export default function piBg(pi: ExtensionAPI): void {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;
	registerPiBg(pi, captureCodemodeTool(pi));
}

/**
 * 造一个用完就丢的 codemode 扩展实例，只为接住它注册的工具定义。
 * 只依赖根导出 `createCodemodeExtension`（SDK 用户本来就用它自己加 codemode），
 * 其余 PI 方法原样转给真实实例，因此接住的定义与内置逐字一致。
 */
export function captureCodemodeTool(pi: ExtensionAPI): ToolDefinition | null {
	try {
		let captured: ToolDefinition | undefined;
		const shim = new Proxy(pi, {
			get(target, property) {
				if (property === "registerTool") {
					return (definition: ToolDefinition) => {
						captured = definition;
					};
				}
				const value = Reflect.get(target, property, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		createCodemodeExtension()(shim);
		return captured?.name === "codemode" ? captured : null;
	} catch {
		return null;
	}
}

export function registerPiBg(pi: ExtensionAPI, codemode: ToolDefinition | null, options: RegisterPiBgOptions = {}): void {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	const jobs: LiveJob[] = [];
	/** 会话已关闭：此后不再回传（任务本身在此期间被 kill） */
	let closed = false;
	/** 工具是否已经注册过；`bindExtensions()` 可在同一 runner 上二次触发 session_start。 */
	let registered = false;
	/** 前台工具的等待预算（毫秒）；0 表示关闭，不注册覆盖版。 */
	let budgetMs = 0;
	/** 当前会话的工作目录；重建内置 bash 时用它绑定 cwd。 */
	let sessionCwd = process.cwd();
	/** 编辑器下方清单的开关（settings `extensionSetting.pi-bg.hud`）；默认开。 */
	let hudOn = true;
	/** 有 UI 的上下文；非交互模式下 `hasUI` 为假，清单静默跳过。 */
	let uiCtx: ExtensionContext | undefined;
	/** 已挂到 UI 的清单组件；生命周期变化只调 refresh，不换新组件和定时器。 */
	let hudWidget: BgWidgetHandle | undefined;
	/** 清单当前是否挂在 UI 上；无变化的 setWidget 调用直接跳过。 */
	let hudMounted = false;
	/** 嵌套调用的 toolCallId：脚本或其它工具发起的调用永不晋升。 */
	const nestedCalls = new Set<string>();
	/** 晋升那一行的原始 partial 结果，只给 TUI 渲染用，不进 transcript。 */
	const promotedRows = new Map<string, AgentToolResult<any>>();
	/** 有限任务的硬上限；service 任务不受影响。 */
	const maxTaskRuntimeMs = options.maxTaskRuntimeMs ?? TASK_MAX_RUNTIME_MS;

	/**
	 * 把当前 bg 快照发到活动状态总线；service 不计入 working，但仍算保活。
	 * `force` 只给 session_shutdown 用：先发一次归零快照，再拒绝所有异步回调的迟到发布。
	 */
	const publishActivity = (force = false): void => {
		if (closed && !force) return;
		const running = runningJobs(jobs);
		publishBg(pi, {
			running: running.filter((job) => job.service !== true).length,
			services: running.filter((job) => job.service === true).length,
		});
		syncHud();
	};

	/** 撤掉当前清单并停表；pi 的 setWidget(undefined) 也会 dispose，这里重复调用是幂等的。 */
	function clearHud(): void {
		hudWidget?.dispose();
		hudWidget = undefined;
		hudMounted = false;
	}

	/**
	 * 把在跑清单同步到编辑器下方的 widget。任务表的所有生命周期变化（新建 / 晋升 /
	 * kill / 结束 / 重绑定）都要经过 `publishActivity()`，所以这里只管「现在画什么」：
	 * 没有 UI、开关关掉、会话已关闭或 0 个在跑时一律撤掉。
	 *
	 * 组件只挂一次：任务表变化时调 `refresh()` 重采样，不重建组件和定时器；
	 * 只有挂载状态真的变化才调 `setWidget`。
	 */
	function syncHud(): void {
		const ctx = uiCtx;
		if (!ctx?.hasUI) return;
		try {
			if (!hudOn || closed || runningJobs(jobs).length === 0) {
				if (hudMounted) ctx.ui.setWidget(BG_WIDGET_KEY, undefined);
				clearHud();
				return;
			}
			if (hudMounted && hudWidget) {
				hudWidget.refresh();
				return;
			}
			hudMounted = true;
			let created: BgWidgetHandle | undefined;
			ctx.ui.setWidget(
				BG_WIDGET_KEY,
				(tui, theme) => {
					created = createBgWidget(tui, () => bgWidgetData(jobs), theme);
					hudWidget = created;
					return created;
				},
				{ placement: "belowEditor" },
			);
			// 真实 pi 在 setWidget 内同步调用工厂；没调用（假 UI 或异常路径）时恢复未挂载状态。
			if (!created) clearHud();
		} catch {
			// UI 已经拆掉（shutdown / 非交互）：没有需要显示的，也不必报错。
			clearHud();
		}
	}

	// 消费者用 hello 请求快照；来源变化时主动发布。
	onActivityHello(pi, publishActivity);
	publishActivity();

	// 嵌套判定：`tool_call` 的 parentToolCallId 是权威来源，id 形状是兜底。
	pi.on("tool_call", (event) => {
		if (event.parentToolCallId) nestedCalls.add(event.toolCallId);
	});
	pi.on("tool_execution_end", (event) => {
		nestedCalls.delete(event.toolCallId);
	});

	pi.on("session_start", (_event, ctx) => {
		closed = false;
		// 重绑定会重建 UI 上下文，旧组件已经由 pi 清掉；这里停表后按当前任务表重挂。
		clearHud();
		sessionCwd = ctx.cwd || process.cwd();
		uiCtx = ctx;
		const settings = readExtensionSettings<PiBgSettings>(pi, SETTINGS_KEY);
		budgetMs = readBudgetMs(settings);
		hudOn = settings.hud !== false;
		// 只在「不伴随 session_shutdown 的重绑定」路径上有意义（rebindCurrentSession）：
		// 真正的会话切换会重建扩展实例，任务表本来就是空的。
		for (let index = jobs.length - 1; index >= 0; index -= 1) {
			if (jobs[index]!.status !== "running") jobs.splice(index, 1);
		}
		publishActivity();
		if (registered) return;
		registered = true;
		registerTools();
	});

	// 五种 reason 都是「离开这个会话」：/new、/reload、/resume、/fork、quit。
	// 一律尽力中止在跑任务（Windows 上 MSYS 子里程可能残留，与前台 bash 按 Esc 同一行为）。
	pi.on("session_shutdown", () => {
		closed = true;
		for (const job of jobs) {
			if (job.status !== "running") continue;
			job.status = "killed";
			job.controller.abort();
		}
		// closed 为真，publishActivity(true) 仍会发一次归零快照并撑掉 widget。
		publishActivity(true);
		clearHud();
		uiCtx = undefined;
	});

	function readBudgetMs(settings: PiBgSettings): number {
		const seconds = settings.promoteAfterSeconds;
		if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
			return typeof seconds === "number" && seconds <= 0 ? 0 : DEFAULT_PROMOTE_SECONDS * 1000;
		}
		return seconds * 1000;
	}

	function kill(job: LiveJob, reason: "killed"): void {
		if (job.status !== "running") return;
		job.status = reason;
		job.controller.abort();
		publishActivity();
	}

	function deliver(job: LiveJob): void {
		if (closed) return;
		pi.sendMessage<BgMessageDetails>(
			{
				customType: BG_MESSAGE,
				content: deliveryContent(job),
				display: true,
				details: {
					id: job.id,
					kind: job.kind,
					origin: job.origin,
					label: job.label,
					status: job.status,
					text: statusText(job),
					fullOutputPath: job.fullOutputPath,
					truncation: job.truncation,
				},
			},
			// 与 Agent 后台模式一致：不打断当前 LLM 调用，工具跑完、下次调用前投递；空闲则立刻起一轮
			{ deliverAs: "steer", triggerTurn: true },
		);
	}

	function newJob(
		kind: BgKind,
		origin: BgOrigin,
		label: string,
		input: Record<string, unknown>,
		startedAt: number,
		controller: AbortController = new AbortController(),
		service = false,
	): LiveJob {
		const job: LiveJob = {
			id: newJobId((id) => jobs.some((candidate) => candidate.id === id)),
			kind,
			origin,
			label,
			input,
			startedAt,
			status: "running",
			controller,
			service,
		};
		jobs.push(job);
		pruneFinished(jobs, KEEP_FINISHED);
		publishActivity();
		return job;
	}

	/** 把一次执行挂到任务上：结束时落状态、叫醒等待者或回传。 */
	function launch(job: LiveJob, run: () => Promise<JobOutcome>, maxRuntimeMs = 0): LiveJob {
		let timer: ReturnType<typeof setTimeout> | undefined;
		if (maxRuntimeMs > 0) {
			timer = setTimeout(() => {
				if (job.status !== "running") return;
				job.timedOut = true;
				job.controller.abort();
			}, Math.max(1, maxRuntimeMs));
			timer.unref?.();
		}
		void (async () => {
			try {
				const outcome = await run();
				if (job.status === "killed") return;
				if (job.timedOut) {
					job.status = "failed";
					job.output = piBgPrompt.results.hardTimeout();
					return;
				}
				job.output = resultText(outcome.result) || job.output;
				job.exitCode = exitCodeOf(outcome.result);
				job.fullOutputPath = job.fullOutputPath ?? fullOutputPathOf(outcome.result);
				job.truncation = job.truncation ?? truncationOf(outcome.result);
				job.status = outcome.isError ? "failed" : "done";
			} catch (error) {
				if (job.status === "killed") return;
				job.status = "failed";
				job.output = job.timedOut ? piBgPrompt.results.hardTimeout() : errorMessage(error);
			} finally {
				if (timer !== undefined) clearTimeout(timer);
				job.durationMs = Date.now() - job.startedAt;
				publishActivity();
				// 被 kill 的任务不回传：动手的人已经拿到 bg_ops kill 的结果
				if (job.status === "done" || job.status === "failed") deliver(job);
			}
		})();
		return job;
	}

	/**
	 * 起一个后台任务并立刻返回。`run` 只受我们自己的 controller 约束，
	 * 与发起它的 tool call 的生命周期无关（父轮 Esc 不会连坐）。
	 *
	 * `service` 任务不受 1 小时硬上限约束，也不计入 working；它仍然占用并发名额，
	 * 结束后同样回传结果。
	 */
	function start(
		kind: BgKind,
		label: string,
		input: Record<string, unknown>,
		run: (signal: AbortSignal) => Promise<JobOutcome>,
		service = false,
	): LiveJob | null {
		if (runningJobs(jobs).length >= MAX_RUNNING) return null;
		const job = newJob(kind, "start", label, input, Date.now(), new AbortController(), service);
		return launch(job, () => run(job.controller.signal), service ? 0 : maxTaskRuntimeMs);
	}

	/**
	 * 前台执行：先等到点，到点就转后台。
	 *
	 * 传给自己 controller 的信号与父轮解耦，晋升时摘掉父轮的 Esc 转发，
	 * 于是「转后台」之后这一轮怎么结束都不再连坐。
	 */
	async function watch(spec: {
		kind: BgKind;
		label: string;
		input: Record<string, unknown>;
		toolCallId: string;
		signal: AbortSignal | undefined;
		onUpdate: AgentToolUpdateCallback<any> | undefined;
		run: (signal: AbortSignal, onUpdate: AgentToolUpdateCallback<any>) => Promise<AgentToolResult<any>>;
	}): Promise<AgentToolResult<any>> {
		const startedAt = Date.now();
		const controller = new AbortController();
		const forwardAbort = (): void => controller.abort();
		if (spec.signal?.aborted) controller.abort();
		else spec.signal?.addEventListener("abort", forwardAbort, { once: true });

		let partial: AgentToolResult<any> | undefined;
		let lastOutputAt: number | undefined;
		let callCount = 0;
		let currentCall: { key: number; name: string; since: number } | undefined;

		const onUpdate = (update: AgentToolResult<any>): void => {
			partial = update;
			const now = Date.now();
			const text = resultText(update);
			if (text.trim().length > 0) lastOutputAt = now;
			const calls = Array.isArray((update.details as { calls?: unknown } | undefined)?.calls)
				? ((update.details as { calls: Array<{ name: string; status: string }> }).calls ?? [])
				: undefined;
			if (calls) {
				callCount = calls.length;
				const index = calls.findIndex((call) => call.status === "running");
				if (index < 0) currentCall = undefined;
				else if (currentCall?.key !== index) currentCall = { key: index, name: calls[index]!.name, since: now };
			}
			spec.onUpdate?.(update);
		};

		let settled: { outcome: JobOutcome } | { error: unknown } | undefined;
		const runPromise = spec.run(controller.signal, onUpdate).then(
			(result) => {
				settled = { outcome: { result, isError: result.isError === true } };
				return settled;
			},
			(error: unknown) => {
				settled = { error };
				return settled;
			},
		);

		const budget = budgetMs > 0 ? budgetMs : 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const budgetHit = new Promise<"budget">((resolve) => {
			if (budget <= 0) return;
			timer = setTimeout(() => resolve("budget"), budget);
		});

		const first = await Promise.race([runPromise, budgetHit]);
		if (first !== "budget") return finishDirect(first);
		// 定时器先到：再看一眼是否刚好已经结束（避免把已完成的结果说成「还在跑」）。
		const already = settled;
		if (already) return finishDirect(already);
		return promote();

		function finishDirect(value: { outcome: JobOutcome } | { error: unknown }): AgentToolResult<any> {
			if (timer !== undefined) clearTimeout(timer);
			spec.signal?.removeEventListener("abort", forwardAbort);
			if ("error" in value) throw value.error;
			return value.outcome.result;
		}

		function promote(): AgentToolResult<any> {
			if (timer !== undefined) clearTimeout(timer);
			// 晋升即与父轮解绑：之后 Esc 不再杀这条命令
			spec.signal?.removeEventListener("abort", forwardAbort);

			const job = newJob(spec.kind, "promote", spec.label, spec.input, startedAt, controller);
			job.output = resultText(partial) || undefined;
			job.fullOutputPath = fullOutputPathOf(partial);
			job.truncation = truncationOf(partial);
			// 晋升出来的任务同样是有限任务；1 小时从原始调用开始算，不是从晋升开始。
			launch(
				job,
				async () => {
					const value = await runPromise;
					if ("error" in value) throw value.error;
					return value.outcome;
				},
				Math.max(1, maxTaskRuntimeMs - (Date.now() - startedAt)),
			);

			const ran = elapsedText(Date.now() - startedAt);
			const activity =
				spec.kind === "bash"
					? lastOutputAt === undefined
						? piBgPrompt.results.activityNoOutput()
						: piBgPrompt.results.activityLastOutput(elapsedText(Date.now() - lastOutputAt))
					: piBgPrompt.results.activityCalls(
							callCount,
							currentCall ? `${currentCall.name} (${elapsedText(Date.now() - currentCall.since)})` : undefined,
						);

			if (partial) {
				promotedRows.set(spec.toolCallId, partial);
				// 只为渲染保留最近几次晋升的画面，避免长会话里累积大输出
				while (promotedRows.size > 16) {
					const oldest = promotedRows.keys().next().value;
					if (oldest === undefined) break;
					promotedRows.delete(oldest);
				}
			}
			return {
				content: [{ type: "text" as const, text: promoteText(job, ran, activity) }],
				details: { promoted: job.id },
			};
		}
	}

	const fail = (action: BgToolDetails["action"], clause: string) => ({
		content: [{ type: "text" as const, text: errorText(clause) }],
		details: { action, error: clause } as BgToolDetails,
	});

	const limited = () => fail("list", piBgPrompt.results.tooMany(MAX_RUNNING));

	const startedReply = (job: LiveJob) => ({
		content: [{ type: "text" as const, text: startText(job) }],
		details: { action: "list" as const, jobs: [snapshot(job)] },
	});

	// ─── 工具注册（session_start，跟着启用状态走） ───

	function registerTools(): void {
		const all = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
		const active = new Set(pi.getActiveTools());

		// bash 的 schema 与执行都来自注册表；codemode 的 execute 只有 shim 有，所以 schema
		// 也用 shim 那份，保证同源（`ctx.executeTool` 调不到 model-only 的 codemode）。
		const bash = active.has("bash") ? all.get("bash") : undefined;
		const codemodeBackend = active.has("codemode") ? codemode : undefined;

		// 等待预算只作用于模型直接调用的那一层；关闭时（<= 0）连覆盖都不注册。
		if (budgetMs > 0) {
			if (bash) registerPromotingBash();
			if (codemodeBackend) registerPromotingCodemode(codemodeBackend);
		}

		// 守则里的阈值取预算；关闭时退回默认值——「长命令用后台工具」这条建议不依赖兜底是否开启。
		const guidelineThreshold = budgetText((budgetMs > 0 ? budgetMs : DEFAULT_PROMOTE_SECONDS * 1000) / 1000);

		if (bash) {
			pi.registerTool({
				name: "bash_bg",
				label: "Bash (background)",
				description: piBgPrompt.declarations.bashBg.description,
				// 守则不挂在这里：守则不分工具，统一挂在 bg_ops 上（见下方 bg_ops 注册）。
				promptSnippet: piBgPrompt.system.snippets.bashBg,
				// 直接复用内置工具的 schema，再补一个 service 参数：pi 给 bash 加参数时这里自动跟上
				parameters: withServiceParameter(bash.parameters),
				prepareLoadout: hideWhenUnavailable("bash", "bash_bg"),

				async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
					const input = params as { command: string; timeout?: number; service?: boolean };
					const { service, ...commandInput } = input;
					const job = start("bash", summarizeLabel(input.command), { ...commandInput }, async (signal) => {
						const outcome = await ctx.executeTool("bash", commandInput, { signal });
						return { result: outcome.result, isError: outcome.isError };
					}, service === true);
					if (!job) return limited();
					return startedReply(job);
				},

				renderCall: backgroundCallRenderer("bash_bg", "command"),

				renderResult: backgroundResultRenderer,
			});
		}

		if (codemodeBackend) {
			pi.registerTool({
				name: "codemode_bg",
				label: "Codemode (background)",
				description: piBgPrompt.declarations.codemodeBg.description,
				// 守则同样统一挂在 bg_ops 上。
				promptSnippet: piBgPrompt.system.snippets.codemodeBg,
				parameters: withServiceParameter(codemodeBackend.parameters),
				prepareLoadout: hideWhenUnavailable("codemode", "codemode_bg"),

				async execute(toolCallId, params, _signal, _onUpdate, ctx) {
					const input = params as { code: string; service?: boolean };
					const { service, ...scriptInput } = input;
					const job = start("codemode", summarizeLabel(input.code), { ...scriptInput }, async (signal) => {
						const result = await codemodeBackend.execute(toolCallId, scriptInput, signal, undefined, ctx);
						return { result, isError: result.isError === true };
					}, service === true);
					if (!job) return limited();
					return startedReply(job);
				},

				renderCall: backgroundCallRenderer("codemode_bg", "code"),

				renderResult: backgroundResultRenderer,
			});
		}

		// 没有任何后端可用时它毫无意义，所以一起联动。
		if (!bash && !codemodeBackend) return;

		pi.registerTool({
			name: "bg_ops",
			label: "Background jobs",
			description: piBgPrompt.declarations.bgOps.description,
			promptSnippet: piBgPrompt.system.snippets.bgOps,
			// 两条守则集中在这里：一条管「长活先转后台」（按可用后端点名），
			// 一条管「转后台后不许原地等」（bash_bg / codemode_bg / 晋升出来的任务都叫 bg job）。
			promptGuidelines: [
				piBgPrompt.system.guidelines.backgroundTools(
					bash !== undefined,
					codemodeBackend !== undefined,
					guidelineThreshold,
				),
				piBgPrompt.system.guidelines.service,
				piBgPrompt.system.guidelines.bgOpsWait,
			],
			parameters: Type.Object({
				action: StringEnum(["list", "show", "kill"] as const, {
					description: piBgPrompt.declarations.bgOps.parameters.action,
				}),
				id: Type.Optional(Type.String({ description: piBgPrompt.declarations.bgOps.parameters.id })),
			}),
			prepareLoadout: hideWhenUnavailable(["bash", "codemode"], "bg_ops", "any"),

			async execute(_toolCallId, params, _signal) {
				if (params.action === "show") {
					if (!params.id) return fail("show", piBgPrompt.results.idRequired("show"));
					const job = findJob(jobs, params.id);
					if (!job) return fail("show", piBgPrompt.results.unknownJob(params.id));
					return {
						content: [{ type: "text" as const, text: showText(job) }],
						details: { action: "show" as const, jobs: [snapshot(job)] },
					};
				}

				if (params.action === "kill") {
					if (!params.id) return fail("kill", piBgPrompt.results.idRequired("kill"));
					const job = findJob(jobs, params.id);
					if (!job) return fail("kill", piBgPrompt.results.unknownJob(params.id));
					if (job.status !== "running") {
						return {
							content: [
								{
									type: "text" as const,
									text: piBgPrompt.results.alreadyFinished(
										job.id,
										job.exitCode,
										job.durationMs === undefined ? undefined : elapsedText(job.durationMs),
									),
								},
							],
							details: { action: "kill" as const },
						};
					}
					kill(job, "killed");
					return {
						content: [{ type: "text" as const, text: piBgPrompt.results.killed(job.id) }],
						details: { action: "kill" as const },
					};
				}

				return {
					content: [{ type: "text" as const, text: listText(jobs) }],
					details: { action: "list" as const, jobs: jobs.map(snapshot) },
				};
			},

				renderCall: bgOpsCallRenderer,

				renderResult: bgOpsResultRenderer,
		});
	}

	/**
	 * 覆盖内置 `bash`：只换 `execute` 与 `renderResult`，其余字段（description、参数 schema、
	 * outputSchema、renderCall）全部来自内置定义的同一个构造函数，因此随 pi 自动跟。
	 *
	 * 重建用的 `shellPath` / `commandPrefix` 与 pi core 取自同一对设置项（ADR-0010 记了这条
	 * 同源风险，`tests/pi-bg.test.ts` 有金样断言，pi 升级改了 bash 时会在测试里立刻炸出来）。
	 */
	function registerPromotingBash(): void {
		const settings = pi.getSettings() as { shellPath?: string; shellCommandPrefix?: string };
		const base: ToolDefinition<any, any, any> =
			options.createBash?.(sessionCwd) ??
			createBashToolDefinition(sessionCwd, {
				shellPath: settings.shellPath,
				commandPrefix: settings.shellCommandPrefix,
			});

		pi.registerTool({
			...base,
			execute: async (toolCallId: string, params: any, signal: any, onUpdate: any, ctx: any) => {
				const input = params as { command: string; timeout?: number };
				// 嵌套调用不晋升。显式 timeout 仍然照转：timeout 一路透传给内置实现，
				// 到点照样失败，只是不再让整轮陪着它一起卡住（E2E 发现模型常自己加 timeout，
				// 一旦因此跳过晋升，兜底就等于不存在）。
				if (isNested(toolCallId)) {
					return base.execute(toolCallId, params, signal, onUpdate, ctx);
				}
				return watch({
					kind: "bash",
					label: summarizeLabel(input.command),
					input: { ...input },
					toolCallId,
					signal,
					onUpdate,
					run: (inner, forward) => base.execute(toolCallId, params, inner, forward, ctx),
				});
			},
			renderResult: promotingRenderResult(base, "bash", promotedRows),
		});
	}

	/** 覆盖内置 `codemode`：`model-only` 工具，永远在顶层调用，不存在嵌套分支。 */
	function registerPromotingCodemode(backend: ToolDefinition<any, any, any>): void {
		pi.registerTool({
			...backend,
			execute: async (toolCallId: string, params: any, signal: any, onUpdate: any, ctx: any) => {
				const input = params as { code: string };
				return watch({
					kind: "codemode",
					label: summarizeLabel(input.code),
					input: { ...input },
					toolCallId,
					signal,
					onUpdate,
					run: (inner, forward) => backend.execute(toolCallId, params, inner, forward, ctx),
				});
			},
			renderResult: promotingRenderResult(backend, "codemode", promotedRows),
		});
	}

	/**
	 * 嵌套调用（脚本里的 `tools.bash`、`bash_bg` 的委托）永不晋升：
	 * `tool_call` 的 parentToolCallId 是权威来源，id 形状是兜底。
	 */
	function isNested(toolCallId: string): boolean {
		return nestedCalls.has(toolCallId) || NESTED_ID.test(toolCallId);
	}

	/** `bg_ops show` / `/bg show` 的两段：头行块（id、输入、全文路径、在跑提示）与输出正文。 */
	function showParts(job: LiveJob): { head: string[]; body: string } {
		const field = job.kind === "bash" ? "command" : "script";
		const head = [piBgPrompt.results.showHead(job.id, originLabel(job), statusText(job))];
		// 入参的键名是工具自己的（bash 用 command，codemode 用 code），显示的字段名另算
		const input = job.kind === "bash" ? job.input?.command : job.input?.code;
		if (typeof input === "string") head.push(piBgPrompt.results.showInput(field, input));
		if (job.fullOutputPath) head.push(piBgPrompt.results.showFullOutput(job.fullOutputPath));
		const output = job.output && job.output.trim().length > 0 ? job.output : undefined;
		const body =
			output === undefined
				? job.status === "running"
					? piBgPrompt.results.showNoOutputYet()
					: piBgPrompt.results.noOutput()
				: job.status === "running"
					? `${piBgPrompt.results.showOutputSoFar()}\n${output}`
					: output;
		return { head, body };
	}

	/** `bg_ops show` 的模型可见正文：头行块、空行、输出。 */
	function showText(job: LiveJob): string {
		const { head, body } = showParts(job);
		return [...head, "", body].join("\n");
	}

	/** `/bg show` 的 entry：头块与输出分开，输出折叠时只留尾部（与 bash 工具卡片一致）。 */
	function showDetail(job: LiveJob): NonNullable<BgInfoEntry["detail"]> {
		const { head, body } = showParts(job);
		return { head: head.map((text) => ({ text, tone: "text" as const })), body };
	}

	// ─── /bg 命令（人工入口） ───

	const info = (data: BgInfoEntry): void => pi.appendEntry<BgInfoEntry>(INFO_TYPE, data);
	const notice = (lines: EntryLine[]): void => info({ lines });

	pi.registerEntryRenderer<BgInfoEntry>(INFO_TYPE, bgInfoEntryRenderer);

	pi.registerCommand("bg", {
		description: "Background jobs: /bg | /bg all | /bg show <id> | /bg kill <id>",
		getArgumentCompletions: (prefix) => {
			if (prefix.trim().includes(" ")) return null;
			const typed = prefix.trim();
			const options = ["all", "kill", "show", ...runningJobs(jobs).map((job) => job.id)];
			const items = options.filter((option) => option.startsWith(typed)).map((option) => ({ value: option, label: option }));
			return items.length > 0 ? items : null;
		},
		handler: async (rawArgs, ctx) => {
			const args = rawArgs.trim();

			if (!args) {
				info({ jobs: bgInfoJobs(jobs) });
				return;
			}

			if (args === "all") {
				info({ jobs: bgInfoJobs(jobs), all: true });
				return;
			}

			if (args === "show" || args.startsWith("show ")) {
				const target = args.slice(4).trim();
				if (!target) {
					notice([{ text: "✗ missing job id. usage: /bg show <id>", tone: "error" }]);
					return;
				}
				const job = findJob(jobs, target);
				if (!job) {
					notice([{ text: `✗ no background job with id ${target}.`, tone: "error" }]);
					return;
				}
				info({ detail: showDetail(job) });
				return;
			}

			if (args === "kill" || args.startsWith("kill ")) {
				const target = args.slice(4).trim();
				const running = runningJobs(jobs);
				if (running.length === 0) {
					notice([{ text: "no background jobs running.", tone: "muted" }]);
					return;
				}

				if (!target) {
					if (ctx.mode !== "tui") {
						notice([{ text: "✗ non-interactive mode needs an explicit id. usage: /bg kill <id>", tone: "error" }]);
						return;
					}
					const labels = running.map((job) => `${job.id} · ${job.kind} · ${truncate(job.label, 40)}`);
					const chosen = await ctx.ui.select("Kill which background job?", labels);
					if (!chosen) return;
					const picked = running[labels.indexOf(chosen)];
					if (!picked) return;
					kill(picked, "killed");
					notice([{ text: `✓ bg_job ${picked.id} killed.`, tone: "success" }]);
					return;
				}

				const job = findJob(jobs, target);
				if (!job) {
					notice([{ text: `✗ no background job with id ${target}.`, tone: "error" }]);
					return;
				}
				if (job.status !== "running") {
					notice([{ text: `bg_job ${job.id} already finished (${statusText(job)}).`, tone: "warning" }]);
					return;
				}
				kill(job, "killed");
				notice([{ text: `✓ bg_job ${job.id} killed.`, tone: "success" }]);
				return;
			}

			notice([
				{ text: `✗ unknown argument "${args}".`, tone: "error" },
				{ text: "usage: /bg | /bg all | /bg show <id> | /bg kill <id>", tone: "dim" },
			]);
		},
	});

	// ─── 完成消息渲染器 ───

	pi.registerMessageRenderer<BgMessageDetails>(BG_MESSAGE, bgMessageRenderer);
}

// ─── 启用联动 ───

/** 在内置工具 schema 上补一个可选的 service 参数；不改原 schema 对象。 */
function withServiceParameter(schema: any): any {
	if (!schema || typeof schema !== "object") return schema;
	const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
	if (Object.prototype.hasOwnProperty.call(properties, "service")) return schema;
	return {
		...schema,
		properties: {
			...properties,
			service: { type: "boolean", description: piBgPrompt.declarations.service.description },
		},
	};
}

/**
 * 内置工具离开 active 集合时，把本工具从请求的声明里移除。
 *
 * 只是「模型看不见」，工具仍然 active、仍能被 `ctx.executeTool` 与 codemode 脚本调到——
 * 这正好覆盖 `session_start` 快照管不到的那条路径（会话中途被 `setActiveTools` 关掉）。
 * `any` 表示任意一个名字在 declared 里就保留。
 */
function hideWhenUnavailable(
	source: string | readonly string[],
	self: string,
	mode: "all" | "any" = "all",
): (loadout: ToolLoadout) => { hiddenDeclarations: string[] } | undefined {
	const names = typeof source === "string" ? [source] : source;
	return (loadout) => {
		const declared = new Set(loadout.declared.map((tool) => tool.name));
		const available =
			mode === "any" ? names.some((name) => declared.has(name)) : names.every((name) => declared.has(name));
		return available ? undefined : { hiddenDeclarations: [self] };
	};
}

// ─── 结果解析 ───

function snapshot(job: BgJob): BgJobSnapshot {
	return {
		id: job.id,
		kind: job.kind,
		origin: job.origin,
		label: job.label,
		status: job.status,
		service: job.service === true,
		text: statusText(job),
		fullOutputPath: job.fullOutputPath,
		truncation: job.truncation,
	};
}

function resultText(result: AgentToolResult<any> | undefined): string {
	if (!result) return "";
	const parts = (result.content ?? [])
		.filter((block) => block.type === "text")
		.map((block) => (block as { text: string }).text);
	return parts.join("\n").trim();
}

function exitCodeOf(result: AgentToolResult<any>): number | undefined {
	const structured = result.structuredContent;
	if (!structured || typeof structured !== "object") return undefined;
	const value = (structured as { exit_code?: unknown }).exit_code;
	return typeof value === "number" ? value : undefined;
}

function fullOutputPathOf(result: AgentToolResult<any> | undefined): string | undefined {
	const details = result?.details as { fullOutputPath?: unknown } | undefined;
	return typeof details?.fullOutputPath === "string" ? details.fullOutputPath : undefined;
}

/** 内置工具 reported 的尾部截断信息；只留 TUI 画警告行需要的字段。 */
function truncationOf(result: AgentToolResult<any> | undefined): BgTruncation | undefined {
	const raw = (result?.details as { truncation?: unknown } | undefined)?.truncation as
		| { truncated?: unknown; outputLines?: unknown; totalLines?: unknown; truncatedBy?: unknown; maxBytes?: unknown }
		| undefined;
	if (!raw || raw.truncated !== true) return undefined;
	if (typeof raw.outputLines !== "number" || typeof raw.totalLines !== "number") return undefined;
	const by = raw.truncatedBy === "bytes" ? "bytes" : raw.truncatedBy === "lines" ? "lines" : null;
	return {
		outputLines: raw.outputLines,
		totalLines: raw.totalLines,
		truncatedBy: by,
		maxBytes: typeof raw.maxBytes === "number" ? raw.maxBytes : 50 * 1024,
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
