/**
 * Pi Progress Extension
 *
 * 长任务里让模型用一句话报告当前阶段，显示在输入框上方的 widget（`ctx.ui.setWidget`）。
 * widget 显示当前轮次最近 5 条，清空由活动状态机（`lib/activity`）驱动：只有整棵树从
 * 非 working 回到 working（新轮次开始）时才清空，所以它描述的是本次轮次正在做什么，
 * 不是完整日志。轮次结束后仍保留最后一批，方便人回看。
 *
 * 为什么不认 `agent_start`：429 这类报错会结束当前 run 并自动重试，重试会重新触发
 * `agent_start`，但整棵树从未空闲过（没有 `agent_settled`）。按 `agent_start` 清空会
 * 把报错前的进展擦掉，而模型重试时往往不会再报一遍。
 *
 * 每条进展同时以 custom entry 写进会话（`pi.appendEntry`），`/progress` 从会话读回
 * 全部记录（含历史轮次）追加成一张卡片。记录不进模型上下文，resume / fork 后仍在。
 *
 * 会话切换与退出时清空 widget：widget 由扩展自己持有，不清就会把上一个会话的进展
 * 带到新会话。没有 UI 的模式（print）只返回确认，不写 widget。
 *
 * pi-herdr-agent 拉起的子 agent 照常注册：它有自己的终端，进展行显示在它自己的
 * widget 里，记录写进它自己的会话。
 *
 * settings.json 的 `extensionSetting.pi-progress`（改后 `/reload` 生效）：
 *   - `enabled`：功能总开关，默认 true；false 时工具、命令、事件全不注册。
 *   - `maxLines`：widget 显示条数，默认 5，取值 1-10；`/progress` 不受影响。
 */

import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { renderProgressCall, renderProgressResult } from "./lib/tui/progress.ts";
import {
	PROGRESS_INFO_ENTRY,
	progressInfoEntryRenderer,
	type ProgressInfoEntry,
} from "./lib/tui/progress-history.ts";
import { renderProgressWidget, DEFAULT_MAX_PROGRESS_LINES } from "./lib/tui/progress-widget.ts";
import type { EntryLine } from "./lib/render.ts";
import { createActivityView } from "./lib/activity.ts";
import { isExtensionEnabled, readExtensionSettings } from "./lib/settings.ts";
import { ERROR_PREFIX, piProgressPrompt } from "./prompt/pi-progress.ts";

/** widget 的 key；同一 key 重复设置即覆盖。 */
const WIDGET_KEY = "pi-progress";
/** 每条进展写进会话的 customType。 */
const ENTRY_TYPE = "pi-progress:entry";
/** 参数上限：一句话，不是阶段日志。 */
const MAX_CHARS = 120;
/** settings.json 中的扩展配置键。 */
const SETTINGS_KEY = "pi-progress";
/** widget 条数上限；pi 的 widget 太高会挤占对话区。 */
const MAX_LINES_LIMIT = 10;

interface PiProgressSettings {
	/** 功能总开关；默认打开，显式 false 时不注册任何工具、命令与事件。 */
	enabled?: boolean;
	/** widget 显示条数；默认 5，超出 1-10 时按边界处理。 */
	maxLines?: number;
}

/** 把 settings 里的 maxLines 收成 1-10 的整数；非法值退回默认值。 */
export function normalizeMaxLines(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_PROGRESS_LINES;
	const lines = Math.floor(value);
	if (lines < 1) return DEFAULT_MAX_PROGRESS_LINES;
	return Math.min(lines, MAX_LINES_LIMIT);
}

/** 一条进展：文本、所属轮次（从 1 开始）、写入时间。 */
export interface ProgressRecord {
	text: string;
	round: number;
	at: number;
}

interface ProgressDetails {
	text: string;
	error?: string;
}

/** 当前轮次、当前轮次的进展；widget 只读这两个。 */
let round = 0;
let current: ProgressRecord[] = [];

function clock(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 从会话里读回全部进展；坏记录跳过，老数据不会让 `/progress` 崩。 */
function readRecords(ctx: ExtensionContext): ProgressRecord[] {
	const records: ProgressRecord[] = [];
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
		const data = entry.data as Partial<ProgressRecord> | undefined;
		if (!data || typeof data.text !== "string" || typeof data.at !== "number" || typeof data.round !== "number") {
			continue;
		}
		records.push({ text: data.text, round: data.round, at: data.at });
	}
	return records;
}

/** 会话里出现过的最大轮次；切换会话后从这里接着数，避免新轮次和历史轮次混号。 */
function maxRound(records: readonly ProgressRecord[]): number {
	return records.reduce((max, record) => Math.max(max, record.round), 0);
}

/** 把全部进展拼成 `/progress` 卡片的行；按轮次分组，组内保持写入顺序。 */
export function progressLines(records: readonly ProgressRecord[]): EntryLine[] {
	if (records.length === 0) return [{ text: "progress · 还没有记录", tone: "dim" }];

	const ordered: ProgressRecord[][] = [];
	const byRound = new Map<number, ProgressRecord[]>();
	for (const record of records) {
		const bucket = byRound.get(record.round);
		if (bucket) {
			bucket.push(record);
		} else {
			const created = [record];
			byRound.set(record.round, created);
			ordered.push(created);
		}
	}

	const lines: EntryLine[] = [
		{ text: `progress · 共 ${records.length} 条 · ${ordered.length} 轮` },
		{ text: "" },
	];
	for (const bucket of ordered) {
		lines.push({ text: `第 ${bucket[0].round} 轮 · ${clock(bucket[0].at)}`, tone: "accent" });
		for (const record of bucket) {
			lines.push({ text: `  ${clock(record.at)}  ▸ ${record.text}`, tone: "muted" });
		}
	}
	return lines;
}

/** 清掉进展行；shutdown 期间 UI 可能已拆，失败不影响退出。 */
function clearWidget(ctx: ExtensionContext): void {
	if (!ctx.hasUI) return;
	try {
		ctx.ui.setWidget(WIDGET_KEY, undefined);
	} catch {
		// UI 已经不可用，任务结束；没有需要保留的进展。
	}
}

/** 失败结果：模型看到前缀 + 小写实体开头，UI 拿 details.error。 */
function failure(message: string) {
	return {
		content: [{ type: "text" as const, text: `${ERROR_PREFIX}${message}` }],
		details: { text: "", error: message } as ProgressDetails,
		isError: true,
	};
}

export default function progressExtension(pi: ExtensionAPI): void {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	// 活动视图在加载阶段创建，才能收到本会话的 `session_start` 并向来源扩展发 hello；
	// 清空 widget 只订阅 `taskWorking`，不认 `agent_start`。
	const activity = createActivityView(pi);
	let initialized = false;
	let active = false;
	/** 最近一次 `session_start` / 工具调用的 ctx：清 widget 需要它。 */
	let activeCtx: ExtensionContext | undefined;

	/**
	 * 注册工具与事件。getSettings 是 pi 的 action 方法，扩展加载阶段不可用，
	 * 所以推到 session_start；同一个实例只执行一次。
	 */
	function setup(): void {
		if (initialized) return;
		initialized = true;

		const settings = readExtensionSettings<PiProgressSettings>(pi, SETTINGS_KEY);
		// 总开关关闭：工具、命令、事件都不挂。
		if (settings.enabled === false) return;
		active = true;
		const maxLines = normalizeMaxLines(settings.maxLines);

		// 新一轮开始：整棵树从非 working 回到 working。上一轮的进展从 widget 上退场，
		// 但记录已经写进会话，`/progress` 还能看到。
		let wasWorking = activity.state.taskWorking;
		activity.onChange((state) => {
			if (state.taskWorking === wasWorking) return;
			wasWorking = state.taskWorking;
			if (!state.taskWorking) return;
			round += 1;
			current = [];
			if (activeCtx) clearWidget(activeCtx);
		});

		pi.on("session_shutdown", (_event, ctx) => {
			current = [];
			activeCtx = undefined;
			clearWidget(ctx);
		});

		pi.registerTool({
			name: "progress",
			label: "Progress",
			description: piProgressPrompt.declarations.progress.description,
			promptSnippet: piProgressPrompt.system.snippets.progress,
			promptGuidelines: [piProgressPrompt.system.guidelines.progress],
			parameters: Type.Object({
				text: Type.String({
					description: piProgressPrompt.declarations.progress.parameters.text,
					maxLength: MAX_CHARS,
				}),
			}),

			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				activeCtx = ctx;
				// widget 和工具行都只放一行；多余空白压成单空格，防止进展行被换行撑开。
				const text = params.text.replace(/\s+/g, " ").trim();
				if (!text) return failure(piProgressPrompt.results.errors.empty());
				if (text.length > MAX_CHARS) return failure(piProgressPrompt.results.errors.tooLong(MAX_CHARS));

				const record: ProgressRecord = { text, round: Math.max(round, 1), at: Date.now() };
				current = [...current, record];
				pi.appendEntry<ProgressRecord>(ENTRY_TYPE, record);
				if (ctx.hasUI) {
					ctx.ui.setWidget(WIDGET_KEY, (_tui, theme) => renderProgressWidget(current, theme, maxLines));
				}

				return {
					content: [{ type: "text" as const, text: piProgressPrompt.results.shown() }],
					details: { text } as ProgressDetails,
				};
			},

			renderCall: renderProgressCall,
			renderResult: renderProgressResult,
		});

		pi.registerCommand("progress", {
			description: "显示所有进展，含历史轮次",
			handler: async (_rawArgs, ctx) => {
				pi.appendEntry<ProgressInfoEntry>(PROGRESS_INFO_ENTRY, { lines: progressLines(readRecords(ctx)) });
			},
		});

		pi.registerEntryRenderer<ProgressInfoEntry>(PROGRESS_INFO_ENTRY, progressInfoEntryRenderer);
	}

	// 加载阶段只挂这一个 handler；真正的注册等 settings 可读之后再做。
	pi.on("session_start", (_event, ctx) => {
		setup();
		if (!active) return;
		// widget 跟着会话走；轮次编号接着会话里已有的最大轮次数。
		activeCtx = ctx;
		current = [];
		round = maxRound(readRecords(ctx));
		clearWidget(ctx);
	});
}
