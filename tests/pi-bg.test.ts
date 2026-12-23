import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
	KEEP_FINISHED,
	type BgJob,
	finishedJobs,
	findJob,
	newJobId,
	pruneFinished,
	runningCount,
	runningJobs,
	summarizeLabel,
} from "../extensions/lib/bg/jobs.ts";
import {
	bgInfoJobs,
	bgWidgetData,
	deliveryContent,
	elapsedText,
	listText,
	promoteText,
	splitDelivery,
	startText,
	statusText,
	tuiStatusText,
	widgetElapsedText,
} from "../extensions/lib/bg/format.ts";

function job(overrides: Partial<BgJob> = {}): BgJob {
	return {
		id: "b3f1a2c4",
		kind: "bash",
		origin: "start",
		label: "npm test",
		startedAt: 1_000,
		status: "running",
		...overrides,
	};
}

// ─── summarizeLabel ───

test("label 取第一条非空行并压成单行", () => {
	assert.equal(summarizeLabel("\n\n  npm   run\tbuild \n second"), "npm run build");
});

test("label 超长时以省略号收尾", () => {
	const label = summarizeLabel("x".repeat(200), 10);
	assert.equal(label.length, 10);
	assert.ok(label.endsWith("…"));
});

test("空内容得到空 label", () => {
	assert.equal(summarizeLabel("   \n\t\n"), "");
});

// ─── newJobId ───

test("任务 id 是 8 位十六进制", () => {
	const id = newJobId(() => false, () => "0a1b2c3d-4e5f-6789-abcd-ef0123456789");
	assert.equal(id, "0a1b2c3d");
	assert.match(id, /^[0-9a-f]{8}$/);
});

test("撞号时重摇", () => {
	const sequence = ["aaaaaaaa-1", "bbbbbbbb-2"];
	let index = 0;
	const id = newJobId((candidate) => candidate === "aaaaaaaa", () => sequence[Math.min(index++, sequence.length - 1)]!);
	assert.equal(id, "bbbbbbbb");
});

test("连续撞号 100 次后报错而不是返回重复 id", () => {
	assert.throws(() => newJobId(() => true, () => "aaaaaaaa-0"), /unique/);
});

// ─── 任务表 ───

test("在跑与已完成分开统计", () => {
	const jobs = [
		job({ id: "a" }),
		job({ id: "b", status: "done", durationMs: 100 }),
		job({ id: "c", status: "failed", durationMs: 100 }),
	];
	assert.equal(runningCount(jobs), 1);
	assert.deepEqual(
		runningJobs(jobs).map((entry) => entry.id),
		["a"],
	);
	assert.deepEqual(
		finishedJobs(jobs).map((entry) => entry.id),
		["b", "c"],
	);
	assert.equal(findJob(jobs, "c")?.status, "failed");
	assert.equal(findJob(jobs, "zzz"), undefined);
});

test("淘汰只动最旧的已完成任务，在跑的任务永不被淘汰", () => {
	const jobs: BgJob[] = [job({ id: "run-1" })];
	for (let index = 0; index < KEEP_FINISHED + 3; index += 1) {
		jobs.push(job({ id: `done-${index}`, status: "done", durationMs: 1 }));
	}
	const dropped = pruneFinished(jobs);
	assert.equal(dropped.length, 3);
	assert.deepEqual(
		dropped.map((entry) => entry.id),
		["done-0", "done-1", "done-2"],
	);
	assert.equal(finishedJobs(jobs).length, KEEP_FINISHED);
	assert.ok(findJob(jobs, "run-1"), "在跑任务必须留下");
});

test("未超出保留数时不淘汰", () => {
	const jobs = [job({ id: "a" }), job({ id: "b", status: "done" })];
	assert.deepEqual(pruneFinished(jobs), []);
	assert.equal(jobs.length, 2);
});

// ─── 文本 ───

test("耗时格式：一位小数 → 整秒 → 分秒", () => {
	assert.equal(elapsedText(3_240), "3.2s");
	assert.equal(elapsedText(42_400), "42s");
	assert.equal(elapsedText(63_000), "1m03s");
	assert.equal(elapsedText(3_600_000), "1h00m");
	assert.equal(elapsedText(3_725_000), "1h02m");
	assert.equal(elapsedText(-5), "0.0s");
});

test("widget 耗时格式：整秒，不显示一位小数", () => {
	assert.equal(widgetElapsedText(3_240), "3s");
	assert.equal(widgetElapsedText(9_600), "10s");
	assert.equal(widgetElapsedText(42_400), "42s");
	assert.equal(widgetElapsedText(59_600), "1m00s");
	assert.equal(widgetElapsedText(63_000), "1m03s");
	assert.equal(widgetElapsedText(3_600_000), "1h00m");
	assert.equal(widgetElapsedText(3_725_000), "1h02m");
	assert.equal(widgetElapsedText(-5), "0s");
});

test("状态行带上退出码与耗时", () => {
	assert.equal(statusText(job({ status: "done", exitCode: 0, durationMs: 12_400 })), "done · exit 0 · 12s");
	assert.equal(statusText(job({ status: "failed", exitCode: 127, durationMs: 500 })), "failed · exit 127 · 0.5s");
	assert.equal(statusText(job({ status: "killed", durationMs: 500 })), "killed · 0.5s");
	assert.equal(statusText(job({ kind: "codemode", status: "done", durationMs: 2_100 })), "done · 2.1s");
});

test("启动返回只有一行：id + started in background", () => {
	assert.equal(startText(job()), "bg_job b3f1a2c4 started in background.");
});

test("晋升返回先说 bash，再说转成哪个 job", () => {
	assert.equal(
		promoteText(job({ origin: "promote" }), "5m00s", "last output 1m42s ago"),
		"bash promoted to bg_job b3f1a2c4 after 5m00s. Still running, last output 1m42s ago. Its output arrives as a message when it finishes.",
	);
	assert.equal(
		promoteText(job({ kind: "codemode", origin: "promote" }), "5m00s", "7 calls so far, current: bash (2m18s)"),
		"codemode promoted to bg_job b3f1a2c4 after 5m00s. Still running, 7 calls so far, current: bash (2m18s). Its output arrives as a message when it finishes.",
	);
});

test("完成消息是头行 + 原样输出，空输出退回占位", () => {
	const done = job({ status: "done", exitCode: 0, durationMs: 12_400, output: "line 1\nline 2" });
	assert.equal(
		deliveryContent(done),
		"[bg_job b3f1a2c4] bash_bg · npm test — done · exit 0 · 12s\n\nline 1\nline 2",
	);
	assert.match(deliveryContent(job({ status: "done", output: "   " })), /\(no output\)$/);
});

test("splitDelivery 把头行与正文分开", () => {
	assert.deepEqual(splitDelivery("head\n\nbody"), { head: "head", body: "body" });
	assert.deepEqual(splitDelivery("only head"), { head: "only head", body: "" });
});

test("列表：英文表头 + 在跑在前，已完成新到旧", () => {
	assert.equal(listText([]), "bg_ops list: no jobs.");

	const jobs = [
		job({ id: "old", status: "done", durationMs: 1_000 }),
		job({ id: "run", startedAt: Date.now() - 1_000 }),
		job({ id: "new", status: "done", durationMs: 2_000 }),
	];
	const lines = listText(jobs).split("\n");
	assert.equal(lines[0], "bg_ops list: 1 running, 2 finished.");
	assert.equal(lines[1], "");
	assert.match(lines[2]!, /^bg_job run — bash_bg · running · /);
	assert.match(lines[3]!, /^bg_job new — bash_bg · done/);
	assert.match(lines[4]!, /^bg_job old — bash_bg · done/);
});

test("起过与升过的任务四处同用 originLabel：list、show、完成消息、/bg 卡片都分得开", () => {
	const jobs = [
		job({ id: "started", origin: "start", status: "done", durationMs: 1_000 }),
		job({ id: "promoted", origin: "promote", status: "done", durationMs: 2_000 }),
	];
	const lines = listText(jobs).split("\n");
	// 已完成新到旧：promoted 后结束，排在前
	assert.match(lines[2]!, /^bg_job promoted — bash \(promoted\) · done/);
	assert.match(lines[3]!, /^bg_job started — bash_bg · done/);
	assert.deepEqual(
		bgInfoJobs(jobs).map((row) => row.kind),
		["bash (promoted)", "bash_bg"],
	);
	assert.match(
		deliveryContent(job({ id: "promoted", origin: "promote", status: "done" })),
		/^\[bg_job promoted\] bash \(promoted\) · npm test — done/,
	);
});

test("/bg 卡片：任务快照带完整命令，状态行用空格分隔", () => {
	const jobs = [
		job({ id: "old", status: "done", durationMs: 1_000, input: { command: "npm test" } }),
		job({ id: "run", startedAt: Date.now() - 1_000, input: { command: "npm run\n  build --watch" } }),
	];
	const rows = bgInfoJobs(jobs);
	assert.deepEqual(
		rows.map((row) => row.id),
		["run", "old"],
	);
	assert.match(rows[0]!.statusText, /^running /);
	assert.equal(rows[0]!.input, "npm run\n  build --watch");
	assert.equal(rows[1]!.statusText, "done 1.0s");
	assert.equal(rows[1]!.input, "npm test");
	assert.deepEqual(bgInfoJobs([]), []);
});

test("tuiStatusText 与 statusText 共用片段，只换分隔符", () => {
	const done = job({ id: "d", status: "done", exitCode: 0, durationMs: 12_400 });
	assert.equal(statusText(done), "done · exit 0 · 12s");
	assert.equal(tuiStatusText(done), "done exit 0 12s");
});

test("/bg 卡片：在跑全显，已完成只取最新 5 条", () => {
	const finished = Array.from({ length: 7 }, (_, index) =>
		job({ id: `f${index}`, status: "done", durationMs: 1_000 + index * 1_000 }),
	);
	const rows = bgInfoJobs([...finished, job({ id: "run" })]);
	const { visible, hidden } = visibleJobs(rows);
	// rows 是「在跑在前，已完成新到旧」：f6 最新，f0 最旧
	assert.deepEqual(
		visible.map((row) => row.id),
		["run", "f6", "f5", "f4", "f3", "f2"],
	);
	assert.equal(hidden, 2);
	assert.deepEqual(visibleJobs([]), { visible: [], hidden: 0 });
	// `/bg all` 不截断
	assert.deepEqual(visibleJobs(rows, true), { visible: rows, hidden: 0 });
});

// ─── 扩展接线：注册、委托、回传、终止 ───

import { createActivityView } from "../extensions/lib/activity.ts";
import { captureCodemodeTool, registerPiBg } from "../extensions/pi-bg.ts";
import { BG_INFO_ENTRY, visibleJobs } from "../extensions/lib/tui/bg-info.ts";
import {
	BG_WIDGET_KEY,
	createBgWidget,
	renderBgWidget,
	widgetRefreshIntervalMs,
	type BgWidgetData,
	type BgWidgetHandle,
} from "../extensions/lib/tui/bg-widget.ts";
import { backgroundResultRenderer } from "../extensions/lib/tui/bg-tools.ts";
import { VisualTailPreview, stripTruncationFooter, truncationWarning } from "../extensions/lib/tui/visual-tail.ts";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";

interface FakeEvents {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
}

interface FakePi {
	pi: ExtensionAPI;
	events: FakeEvents;
	tools: Map<string, any>;
	commands: Map<string, any>;
	sent: Array<{ message: any; options: any }>;
	handlers: Map<string, (event: unknown, ctx: unknown) => unknown>;
	entries: Array<{ type: string; data: any }>;
	captured: any[];
	settings: Record<string, unknown>;
	messageRenderers: Map<string, any>;
	entryRenderers: Map<string, any>;
	widgets: WidgetCall[];
	/** 当前挂载的 widget 组件（假 UI 像 pi 一样在 setWidget 时同步调用工厂）。 */
	widget: BgWidgetHandle | undefined;
	/** 假 TUI 的 requestRender 调用次数。 */
	renderRequests: number;
}

/** 一次 `ctx.ui.setWidget` 调用；`content` 为 undefined 表示撤掉 widget。 */
interface WidgetCall {
	key: string;
	content?: ((tui: any, theme: any) => BgWidgetHandle) | undefined;
	options?: { placement?: string };
}

/** 内置工具的假 schema：测试只需证明「直接复用引用」，形状不重要。 */
const SCHEMAS: Record<string, any> = {
	bash: {
		type: "object",
		properties: { command: { type: "string" }, timeout: { type: "number" } },
		required: ["command"],
	},
	codemode: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
};

function fakeEvents(): FakeEvents {
	const handlers = new Map<string, Set<(data: unknown) => void>>();
	return {
		emit(channel, data) {
			for (const handler of handlers.get(channel) ?? []) handler(data);
		},
		on(channel, handler) {
			const set = handlers.get(channel) ?? new Set();
			handlers.set(channel, set);
			set.add(handler);
			return () => set.delete(handler);
		},
	};
}

function fakePi(active: string[] = ["bash", "codemode"]): FakePi {
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const sent: Array<{ message: any; options: any }> = [];
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const entries: Array<{ type: string; data: any }> = [];
	const captured: any[] = [];
	const settings: Record<string, unknown> = {};
	const messageRenderers = new Map<string, any>();
	const entryRenderers = new Map<string, any>();
	const widgets: WidgetCall[] = [];
	const events = fakeEvents();
	const fake: FakePi = {
		pi: undefined as unknown as ExtensionAPI,
		events,
		tools,
		commands,
		sent,
		handlers,
		entries,
		captured,
		settings,
		messageRenderers,
		entryRenderers,
		widgets,
		widget: undefined,
		renderRequests: 0,
	};
	const pi = {
		registerTool: (def: any) => {
			captured.push(def);
			tools.set(def.name, def);
		},
		registerCommand: (name: string, options: any) => commands.set(name, options),
		registerMessageRenderer: (customType: string, renderer: any) => messageRenderers.set(customType, renderer),
		registerEntryRenderer: (customType: string, renderer: any) => entryRenderers.set(customType, renderer),
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler),
		sendMessage: (message: any, options: any) => sent.push({ message, options }),
		appendEntry: (type: string, data: unknown) => entries.push({ type, data }),
		getSettings: () => settings,
		getAllTools: () =>
			active.map((name) => ({
				name,
				description: "",
				parameters: SCHEMAS[name] ?? { type: "object", properties: {} },
				promptGuidelines: [],
			})),
		getActiveTools: () => [...active],
		events,
	} as unknown as ExtensionAPI;
	fake.pi = pi;
	return fake;
}

/** 注册扩展并跑一次 `session_start`：工具是在那里注册的。 */
function setup(
	options: {
		active?: string[];
		codemode?: ToolDefinition | null;
		promoteAfterSeconds?: number;
		createBash?: (cwd: string) => ToolDefinition;
		maxTaskRuntimeMs?: number;
		hasUI?: boolean;
		hud?: boolean;
		enabled?: boolean;
	} = {},
): FakePi {
	const fake = fakePi(options.active);
	fake.settings[EXTENSION_SETTINGS_KEY] = {
		[SETTINGS_KEY]: {
			...(options.enabled === undefined ? {} : { enabled: options.enabled }),
			promoteAfterSeconds: options.promoteAfterSeconds ?? 0,
			...(options.hud === undefined ? {} : { hud: options.hud }),
		},
	};
	registerPiBg(fake.pi, options.codemode === undefined ? stubCodemode([]) : options.codemode, {
		createBash: options.createBash ?? (() => stubBash()),
		maxTaskRuntimeMs: options.maxTaskRuntimeMs,
	});
	fake.handlers.get("session_start")?.(
		{ type: "session_start" },
		{
			cwd: process.cwd(),
			hasUI: options.hasUI ?? false,
			ui: {
				setWidget(key: string, content: WidgetCall["content"], widgetOptions?: WidgetCall["options"]) {
					fake.widgets.push({ key, content, options: widgetOptions });
					// 像 pi 的 setExtensionWidget 一样：先 dispose 旧组件，再同步调用工厂。
					fake.widget?.dispose();
					fake.widget = content ? content({ requestRender: () => (fake.renderRequests += 1) }, WIDGET_THEME) : undefined;
				},
			},
		},
	);
	return fake;
}

const SETTINGS_KEY = "pi-bg";
const EXTENSION_SETTINGS_KEY = "extensionSetting";

/** 假的覆盖目标：记录调用与信号，按 needs 决定何时结束。 */
function stubBash(): ToolDefinition {
	return {
		name: "bash",
		label: "bash",
		description: "fake bash",
		parameters: SCHEMAS.bash,
		outputSchema: { type: "object" },
		execute: async () => ({ content: [{ type: "text", text: "fake" }], details: undefined }),
	} as unknown as ToolDefinition;
}

/** 假的 codemode 定义：只记录调用，不跑沙箱。 */
function stubCodemode(calls: Array<{ code: unknown }>): ToolDefinition {
	return {
		name: "codemode",
		label: "Codemode",
		description: "",
		parameters: {} as any,
		execute: async (_toolCallId: string, params: any) => {
			calls.push({ code: params.code });
			return { content: [{ type: "text", text: "Script completed\n42" }] };
		},
	} as unknown as ToolDefinition;
}

function outcome(name: string, text: string, structuredContent?: unknown, isError = false) {
	return {
		toolCall: { type: "toolCall", id: `nested-${name}`, name, arguments: {} },
		result: { content: [{ type: "text", text }], structuredContent, ...(isError ? { isError: true } : {}) },
		isError,
	};
}

async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
	const startedAt = Date.now();
	while (!predicate()) {
		if (Date.now() - startedAt > timeoutMs) throw new Error("timed out waiting for condition");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

test("captureCodemodeTool 接住真实的 codemode 工具定义", () => {
	const { pi } = fakePi();
	const definition = captureCodemodeTool(pi);
	assert.ok(definition, "应能从 createCodemodeExtension 接住定义");
	assert.equal(definition!.name, "codemode");
	assert.equal(typeof definition!.execute, "function");
});

test("bash_bg 委托内置 bash，结束后以 steer + triggerTurn 回传", async () => {
	const { tools, sent } = setup();
	const calls: Array<{ name: string; args: any }> = [];
	const ctx = {
		executeTool: async (name: string, args: any) => {
			calls.push({ name, args });
			return outcome(name, "hello\nCommand exited with code 0", {
				output: "hello",
				truncated: false,
				exit_code: 0,
				wall_time_seconds: 0.1,
			});
		},
	};

	const result = await tools.get("bash_bg").execute("call-1", { command: "echo hello" }, undefined, undefined, ctx);
	const id = result.details.jobs[0].id;
	assert.match(result.content[0].text, new RegExp(`bg_job ${id} started in background`));
	assert.deepEqual(calls, [{ name: "bash", args: { command: "echo hello" } }]);

	await until(() => sent.length === 1);
	assert.equal(sent[0]!.options.deliverAs, "steer");
	assert.equal(sent[0]!.options.triggerTurn, true);
	assert.equal(sent[0]!.message.customType, "pi-bg");
	assert.equal(sent[0]!.message.display, true);
	assert.ok(
		sent[0]!.message.content.startsWith(`[bg_job ${id}] bash_bg · echo hello — done · exit 0 · `),
		sent[0]!.message.content,
	);
	assert.match(sent[0]!.message.content, /hello\nCommand exited with code 0$/);
});

test("bash_bg 把入参原样透传给内置 bash", async () => {
	const { tools, sent } = setup();
	const calls: Array<{ name: string; args: any }> = [];
	const ctx = {
		executeTool: async (name: string, args: any) => {
			calls.push({ name, args });
			return outcome(name, "hello", { exit_code: 0 });
		},
	};

	await tools.get("bash_bg").execute("call-1", { command: "echo hello", timeout: 5 }, undefined, undefined, ctx);
	await until(() => sent.length === 1);
	// timeout 也一并透传：schema 来自内置 bash，pi 加参数时这里无需改
	assert.deepEqual(calls, [{ name: "bash", args: { command: "echo hello", timeout: 5 } }]);
});

test("codemode_bg 调用接住的定义，而不是 executeTool", async () => {
	const calls: Array<{ code: unknown }> = [];
	const { tools, sent } = setup({ codemode: stubCodemode(calls) });
	const ctx = {
		executeTool: async () => {
			throw new Error("codemode_bg 不该走 executeTool");
		},
	};

	const result = await tools.get("codemode_bg").execute("call-1", { code: "return 42" }, undefined, undefined, ctx);
	const id = result.details.jobs[0].id;
	await until(() => sent.length === 1);
	assert.deepEqual(calls, [{ code: "return 42" }]);
	assert.ok(sent[0]!.message.content.startsWith(`[bg_job ${id}] codemode_bg · return 42 — done · `), sent[0]!.message.content);
	assert.match(sent[0]!.message.content, /Script completed\n42$/);
});

test("codemode 后端接不到时不注册 codemode_bg", () => {
	const { tools } = setup({ codemode: null });
	assert.equal(tools.has("codemode_bg"), false);
	assert.equal(tools.has("bash_bg"), true);
});

test("未启用 bash 时不注册 bash_bg", () => {
	const { tools } = setup({ active: ["codemode"] });
	assert.equal(tools.has("bash_bg"), false);
	assert.equal(tools.has("codemode_bg"), true);
	assert.equal(tools.has("bg_ops"), true);
});

test("未启用 codemode 时不注册 codemode_bg", () => {
	const { tools } = setup({ active: ["bash"] });
	assert.equal(tools.has("codemode_bg"), false);
	assert.equal(tools.has("bash_bg"), true);
});

test("两个后端都未启用时 bg 也不注册", () => {
	const { tools } = setup({ active: [] });
	assert.equal(tools.size, 0);
});

test("schema 复用内置工具的参数，并补一个 service", () => {
	const { tools } = setup({ codemode: stubCodemode([]) });
	const parameters = tools.get("bash_bg").parameters;
	assert.equal(parameters.properties.command, SCHEMAS.bash.properties.command);
	assert.equal(parameters.properties.timeout, SCHEMAS.bash.properties.timeout);
	assert.equal(parameters.required, SCHEMAS.bash.required);
	assert.equal(parameters.properties.service.type, "boolean");
});

test("prepareLoadout：后端离开 declared 时隐藏自己", () => {
	const { tools } = setup();
	const hideBash = tools.get("bash_bg").prepareLoadout;
	assert.equal(hideBash({ declared: [{ name: "bash" }] }), undefined);
	assert.deepEqual(hideBash({ declared: [{ name: "read" }] }), { hiddenDeclarations: ["bash_bg"] });

	// bg 只要还有一个后端在就保留
	const hideBg = tools.get("bg_ops").prepareLoadout;
	assert.equal(hideBg({ declared: [{ name: "bash" }] }), undefined);
	assert.equal(hideBg({ declared: [{ name: "codemode" }] }), undefined);
	assert.deepEqual(hideBg({ declared: [] }), { hiddenDeclarations: ["bg_ops"] });
});

test("父轮 signal 不传给后台任务：已中止的入参不阻止任务完成", async () => {
	const { tools, sent } = setup();
	let seenSignal: AbortSignal | undefined;
	const ctx = {
		executeTool: async (_name: string, _args: unknown, options: { signal?: AbortSignal }) => {
			seenSignal = options?.signal;
			return outcome("bash", "ok", { exit_code: 0 });
		},
	};
	const parent = new AbortController();
	parent.abort();
	await tools.get("bash_bg").execute("call-1", { command: "true" }, parent.signal, undefined, ctx);
	await until(() => sent.length === 1);

	assert.ok(seenSignal);
	assert.notEqual(seenSignal, parent.signal);
	assert.equal(seenSignal.aborted, false);
});

test("bg_ops kill 中止任务且不回传", async () => {
	const { tools, sent } = setup();
	let aborted = false;
	const ctx = {
		executeTool: (_name: string, _args: unknown, options: { signal?: AbortSignal }) =>
			new Promise((resolve) => {
				options.signal?.addEventListener("abort", () => {
					aborted = true;
					resolve(outcome("bash", "Command aborted", undefined, true));
				});
			}),
	};

	const started = await tools.get("bash_bg").execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	const killed = await tools.get("bg_ops").execute("call-2", { action: "kill", id });
	assert.equal(killed.content[0].text, `bg_job ${id} killed.`);

	await until(() => aborted);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(sent.length, 0, "被 kill 的任务不回传");
});

test("并发上限 64：超出直接拒绝", async () => {
	const { tools } = setup();
	const ctx = { executeTool: () => new Promise(() => {}) };
	for (let index = 0; index < 64; index += 1) {
		const result = await tools.get("bash_bg").execute(`call-${index}`, { command: `cmd-${index}` }, undefined, undefined, ctx);
		assert.match(result.content[0].text, /bg_job .+ started in background/);
	}
	const refused = await tools.get("bash_bg").execute("call-65", { command: "cmd-65" }, undefined, undefined, ctx);
	assert.match(refused.content[0].text, /^Error: too many background jobs \(max 64\)/);
});

test("/bg 列出任务，/bg kill <id> 终止", async () => {
	const { commands, entries } = setup();
	await commands.get("bg").handler("", { mode: "tui" });
	assert.deepEqual(entries[0]!.data.jobs, []);
	assert.equal(entries[0]!.data.all, undefined);

	await commands.get("bg").handler("all", { mode: "tui" });
	assert.deepEqual(entries[1]!.data.jobs, []);
	assert.equal(entries[1]!.data.all, true);

	await commands.get("bg").handler("kill", { mode: "rpc" });
	assert.match(entries[2]!.data.lines[0].text, /no background jobs running/);
	assert.doesNotMatch(entries[2]!.data.lines[0].text, /[\u4e00-\u9fff]/);

	await commands.get("bg").handler("bogus", { mode: "rpc" });
	assert.match(entries[3]!.data.lines[1].text, /usage: \/bg \| \/bg all \|/);
});

test("session_shutdown 中止在跑任务且不再回传", async () => {
	const { tools, handlers, sent } = setup();
	let aborted = false;
	const ctx = {
		executeTool: (_name: string, _args: unknown, options: { signal?: AbortSignal }) =>
			new Promise((resolve) => {
				options.signal?.addEventListener("abort", () => {
					aborted = true;
					resolve(outcome("bash", "Command aborted", undefined, true));
				});
			}),
	};
	const started = await tools.get("bash_bg").execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;

	await handlers.get("session_shutdown")!({ type: "session_shutdown" }, {});
	await until(() => aborted);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(sent.length, 0);
	assert.match((await tools.get("bg_ops").execute("call-2", { action: "list" })).content[0].text, new RegExp(id));
});

test("session_start 重入：清掉已完成记录且不重复注册", async () => {
	const { tools, handlers, captured } = setup();
	const registeredCount = captured.length;
	const ctx = { executeTool: async (name: string) => outcome(name, "ok", { exit_code: 0 }) };
	await tools.get("bash_bg").execute("call-1", { command: "true" }, undefined, undefined, ctx);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.match((await tools.get("bg_ops").execute("call-2", { action: "list" })).content[0].text, /bg_ops list: 0 running, 1 finished\./);

	// rebindCurrentSession 会在同一 runner 上二次触发 session_start
	await handlers.get("session_start")!({ type: "session_start" }, {});
	assert.equal(captured.length, registeredCount, "重入不该重复注册工具");
	assert.equal((await tools.get("bg_ops").execute("call-3", { action: "list" })).content[0].text, "bg_ops list: no jobs.");
});

// ─── 前台等待预算：晋升 ───

interface HangingBash {
	definition: ToolDefinition;
	/** 让内置执行结束 */
	finish: (text: string, exitCode?: number) => void;
	/** 内置执行看到的 signal */
	signal: () => AbortSignal | undefined;
}

/** 可控的内置 bash：不结束，直到测试调用 finish。 */
function hangingBash(): HangingBash {
	let settle!: (value: any) => void;
	let seen: AbortSignal | undefined;
	const pending = new Promise<any>((resolve) => {
		settle = resolve;
	});
	const definition = {
		name: "bash",
		label: "bash",
		description: "fake bash",
		parameters: SCHEMAS.bash,
		outputSchema: { type: "object" },
		execute: async (_id: string, _params: any, signal: AbortSignal, onUpdate: any) => {
			seen = signal;
			onUpdate?.({ content: [{ type: "text", text: "partial output" }], details: undefined });
			return pending;
		},
	} as unknown as ToolDefinition;
	return {
		definition,
		finish: (text, exitCode = 0) =>
			settle({
				content: [{ type: "text", text }],
				details: { fullOutputPath: "/tmp/full.log" },
				structuredContent: { output: text, truncated: false, exit_code: exitCode, wall_time_seconds: 1 },
			}),
		signal: () => seen,
	};
}

test("前台 bash 到点晋升：立刻返回、入任务表、结束时照常回传", async () => {
	const bash = hangingBash();
	const { tools, sent } = setup({ promoteAfterSeconds: 0.05, createBash: () => bash.definition });
	const parent = new AbortController();
	const result = await tools.get("bash").execute("call-1", { command: "npm test" }, parent.signal, undefined, {});
	const id = result.details.promoted as string;

	assert.match(result.content[0].text, /^bash promoted to bg_job [0-9a-f]{8} after /);
	assert.match(result.content[0].text, /Still running, last output /);
	assert.match(result.content[0].text, /\.$/);

	// 已经在任务表里，且带上了入参
	const shown = await tools.get("bg_ops").execute("call-2", { action: "show", id }, undefined);
	assert.match(shown.content[0].text, new RegExp(`^bg_job ${id} — bash \\(promoted\\) · running · `));
	assert.match(shown.content[0].text, /command: npm test/);
	assert.match(shown.content[0].text, /output so far:\npartial output/);

	// 晋升后父轮 Esc 不再连坐
	parent.abort();
	assert.equal(bash.signal()?.aborted, false);

	bash.finish("all good");
	await until(() => sent.length === 1);
	assert.match(sent[0]!.message.content, new RegExp(`^\\[bg_job ${id}\\] bash \\(promoted\\) · npm test — done · exit 0 · `));
	assert.match(sent[0]!.message.content, /all good$/);
});

test("前台晋升任务从原始调用起算硬上限", async () => {
	const definition = {
		name: "bash",
		label: "bash",
		description: "fake bash",
		parameters: SCHEMAS.bash,
		outputSchema: { type: "object" },
		execute: async (_id: string, _params: any, signal: AbortSignal) =>
			new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			}),
	} as unknown as ToolDefinition;
	const { tools } = setup({
		promoteAfterSeconds: 0.02,
		maxTaskRuntimeMs: 80,
		createBash: () => definition,
	});

	const promoted = await tools.get("bash")!.execute("call-1", { command: "long" }, undefined, undefined, {});
	const id = promoted.details.promoted as string;
	await new Promise((resolve) => setTimeout(resolve, 150));

	const shown = await tools.get("bg_ops")!.execute("call-2", { action: "show", id }, undefined, undefined, {});
	assert.match(shown.content[0].text, /failed/);
	assert.match(shown.content[0].text, /1-hour background task limit/);
});

test("前台 bash 在预算内结束：原样返回结果，structuredContent 不丢", async () => {
	const bash = hangingBash();
	const { tools } = setup({ promoteAfterSeconds: 5, createBash: () => bash.definition });
	const pending = tools.get("bash").execute("call-1", { command: "true" }, undefined, undefined, {});
	bash.finish("done early", 0);
	const result = await pending;
	assert.equal(result.content[0].text, "done early");
	assert.equal((result.structuredContent as any).exit_code, 0);
	assert.equal(result.details.promoted, undefined);
});

test("嵌套调用不晋升", async () => {
	const bash = hangingBash();
	const { tools, handlers } = setup({ promoteAfterSeconds: 0.05, createBash: () => bash.definition });
	// pi 会先发 tool_call；嵌套调用带 parentToolCallId
	handlers.get("tool_call")!({ type: "tool_call", toolCallId: "call-1", parentToolCallId: "parent-1" }, {});
	const pending = tools.get("bash").execute("call-1", { command: "sleep 600" }, undefined, undefined, {});
	const raced = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("waiting"), 150))]);
	assert.equal(raced, "waiting", "嵌套调用应该一直等");
	bash.finish("script output");
	assert.equal((await pending).content[0].text, "script output");
});

test("显式 timeout 照样晋升，timeout 继续作用在后台任务上", async () => {
	const bash = hangingBash();
	const { tools } = setup({ promoteAfterSeconds: 0.05, createBash: () => bash.definition });
	const result = await tools.get("bash").execute("call-1", { command: "true", timeout: 600 }, undefined, undefined, {});
	assert.match(result.content[0].text, /^bash promoted to bg_job /);
	bash.finish("ok");
});

test("前台 codemode 到点晋升：活动信号来自嵌套调用快照", async () => {
	let settle!: (value: any) => void;
	const pending = new Promise<any>((resolve) => {
		settle = resolve;
	});
	const definition = {
		name: "codemode",
		label: "Codemode",
		description: "",
		parameters: {},
		execute: async (_id: string, _params: any, _signal: AbortSignal, onUpdate: any) => {
			onUpdate?.({ content: [], details: { calls: [] } });
			onUpdate?.({ content: [], details: { calls: [{ name: "bash", args: "npm test", status: "running" }] } });
			return pending;
		},
	} as unknown as ToolDefinition;
	const { tools, sent } = setup({ promoteAfterSeconds: 0.05, codemode: definition });
	const result = await tools.get("codemode").execute("call-1", { code: "return 42" }, undefined, undefined, {});
	const id = result.details.promoted as string;
	assert.match(result.content[0].text, /^codemode promoted to bg_job [0-9a-f]{8} after /);
	assert.match(result.content[0].text, /1 call so far, current: bash \(/);

	const shown = await tools.get("bg_ops").execute("call-2", { action: "show", id }, undefined);
	assert.match(shown.content[0].text, new RegExp(`^bg_job ${id} — codemode \\(promoted\\) · running · `));
	assert.match(shown.content[0].text, /script: return 42/);
	assert.match(shown.content[0].text, /\(no output yet\)/);

	settle({ content: [{ type: "text", text: "Script completed\n42" }], details: { calls: [] } });
	await until(() => sent.length === 1);
	assert.match(sent[0]!.message.content, new RegExp(`^\\[bg_job ${id}\\] codemode \\(promoted\\) · return 42 — done · `));
});

test("晋升不受并发上限限制", async () => {
	const bash = hangingBash();
	const { tools } = setup({ promoteAfterSeconds: 0.05, createBash: () => bash.definition });
	const ctx = { executeTool: () => new Promise(() => {}) };
	for (let index = 0; index < 64; index += 1) {
		await tools.get("bash_bg").execute(`call-${index}`, { command: `cmd-${index}` }, undefined, undefined, ctx);
	}
	const refused = await tools.get("bash_bg").execute("call-65", { command: "cmd-65" }, undefined, undefined, ctx);
	assert.match(refused.content[0].text, /^Error: too many background jobs \(max 64\)/);

	const promoted = await tools.get("bash").execute("call-p", { command: "npm test" }, undefined, undefined, {});
	assert.match(promoted.content[0].text, /^bash promoted to bg_job /);
	bash.finish("done");
});

test("promoteAfterSeconds 为 0 时不注册覆盖版", () => {
	const { tools } = setup({ promoteAfterSeconds: 0 });
	assert.equal(tools.has("bash"), false, "关闭时连 bash 都不该被覆盖");
	assert.equal(tools.has("bash_bg"), true);
});

test("bg_ops show：未知 id 与缺少 id 都报错", async () => {
	const { tools } = setup();
	assert.equal(
		(await tools.get("bg_ops").execute("call-1", { action: "show", id: "zzzzzzzz" }, undefined)).content[0].text,
		"Error: no background job with id 'zzzzzzzz'.",
	);
	assert.equal(
		(await tools.get("bg_ops").execute("call-2", { action: "show" }, undefined)).content[0].text,
		"Error: id is required for show.",
	);
});

test("bg_ops kill 对已结束的任务报退出码与耗时", async () => {
	const { tools } = setup();
	const ctx = { executeTool: async (name: string) => outcome(name, "ok", { exit_code: 0 }) };
	const started = await tools.get("bash_bg").execute("call-1", { command: "true" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	await new Promise((resolve) => setTimeout(resolve, 20));
	const killed = await tools.get("bg_ops").execute("call-2", { action: "kill", id }, undefined);
	assert.match(killed.content[0].text, new RegExp(`^bg_job ${id} already finished with exit 0 in [0-9.]+s\\.$`));
});

test("金样：覆盖目标的 schema 与 outputSchema 仍与内置 bash 一致", async () => {
	const { createBashToolDefinition } = await import("@earendil-works/pi-coding-agent");
	const definition = createBashToolDefinition(process.cwd());
	// pi 升级改了 bash 的构造（参数、结构化输出）时，这条会立刻炸出来（ADR-0010）
	assert.deepEqual(Object.keys((definition.parameters as any).properties).sort(), ["command", "timeout"]);
	assert.deepEqual(Object.keys((definition.outputSchema as any).properties).sort(), [
		"exit_code",
		"full_output_path",
		"output",
		"truncated",
		"wall_time_seconds",
	]);
});

test("守则不分工具，全挂在 bg_ops 上；长命令的名字与阈值都跟后端和预算走", () => {
	const both = setup({ promoteAfterSeconds: 90 });
	assert.deepEqual(both.tools.get("bg_ops").promptGuidelines, [
		"Use bash_bg or codemode_bg for commands or scripts that may take over 90 seconds.",
		"Use service: true only for long-lived servers or watchers. Service jobs have no 1-hour cap and do not count as working.",
		"Never wait, poll, or sleep for a bg job (including promoted ones). Its output arrives automatically when done, so continue other work or end your turn immediately.",
	]);
	assert.equal(both.tools.get("bash_bg").promptGuidelines, undefined);
	assert.equal(both.tools.get("codemode_bg").promptGuidelines, undefined);

	// 预算关闭：阈值退回默认 3 分钟（「长命令用后台工具」不依赖兜底是否开启）
	const off = setup({ promoteAfterSeconds: 0 });
	assert.deepEqual(off.tools.get("bg_ops").promptGuidelines, [
		"Use bash_bg or codemode_bg for commands or scripts that may take over 3 minutes.",
		"Use service: true only for long-lived servers or watchers. Service jobs have no 1-hour cap and do not count as working.",
		"Never wait, poll, or sleep for a bg job (including promoted ones). Its output arrives automatically when done, so continue other work or end your turn immediately.",
	]);

	// 只有一个后端时不点名模型看不见的工具
	const bashOnly = setup({ active: ["bash"] });
	assert.deepEqual(bashOnly.tools.get("bg_ops").promptGuidelines, [
		"Use bash_bg for commands that may take over 3 minutes.",
		"Use service: true only for long-lived servers or watchers. Service jobs have no 1-hour cap and do not count as working.",
		"Never wait, poll, or sleep for a bg job (including promoted ones). Its output arrives automatically when done, so continue other work or end your turn immediately.",
	]);

	const codemodeOnly = setup({ active: ["codemode"] });
	assert.deepEqual(codemodeOnly.tools.get("bg_ops").promptGuidelines, [
		"Use codemode_bg for scripts that may take over 3 minutes.",
		"Use service: true only for long-lived servers or watchers. Service jobs have no 1-hour cap and do not count as working.",
		"Never wait, poll, or sleep for a bg job (including promoted ones). Its output arrives automatically when done, so continue other work or end your turn immediately.",
	]);
});

test("running background jobs publish task activity", async () => {
	const { tools, pi } = setup();
	const activity = createActivityView(pi);
	// 永不结束的委托：任务会一直停在 running。
	const ctx = { executeTool: () => new Promise(() => undefined) };

	const started = await tools.get("bash_bg")!.execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	assert.equal(activity.state.bgRunning, 1);
	assert.equal(activity.state.bgServices, 0);

	await tools.get("bg_ops")!.execute("call-2", { action: "kill", id }, undefined, undefined, ctx);
	assert.equal(activity.state.bgRunning, 0);
});

test("service jobs publish keep-alive activity but not working", async () => {
	const { tools, pi } = setup();
	const activity = createActivityView(pi);
	const ctx = { executeTool: () => new Promise(() => undefined) };

	const started = await tools
		.get("bash_bg")!
		.execute("call-1", { command: "npm run dev", service: true }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	assert.equal(activity.state.bgRunning, 0);
	assert.equal(activity.state.bgServices, 1);
	assert.equal(activity.state.oscWorking, false);
	assert.equal(activity.state.keepAlive, true);

	const shown = await tools.get("bg_ops")!.execute("call-2", { action: "show", id }, undefined, undefined, ctx);
	assert.match(shown.content[0].text, /running · service/);

	await tools.get("bg_ops")!.execute("call-3", { action: "kill", id }, undefined, undefined, ctx);
	assert.equal(activity.state.bgServices, 0);
	assert.equal(activity.state.keepAlive, false);
});

// ─── 编辑器下方的在跑清单（widget） ───

/** widget 渲染用的主题替身：`fg` 直接把文字透出来，便于断言。 */
const WIDGET_THEME = {
	fg: (_token: string, text: string) => text,
	bold: (text: string) => text,
} as any;

/** 把当前挂载的 widget 渲染成行（停掉行尾空格）。 */
function renderWidget(fake: FakePi, width = 80): string[] {
	assert.ok(fake.widget, "widget 应该挂着，而不是被撤掉");
	return fake.widget.render(width).map((line) => line.trimEnd());
}

/** 目前真正挂出来的 widget 调用（`content === undefined` 是撤掉）。 */
function shownWidgets(fake: FakePi): WidgetCall[] {
	return fake.widgets.filter((call) => call.content !== undefined);
}

test("在跑任务挂到编辑器下方的 widget，结束后撤掉", async () => {
	const fake = setup({ hasUI: true });
	let resolve!: (value: unknown) => void;
	const ctx = { executeTool: () => new Promise((done) => (resolve = done)) };

	const started = await fake.tools
		.get("bash_bg")!
		.execute("call-1", { command: "npm test" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;

	const call = fake.widgets.at(-1)!;
	assert.equal(call.key, BG_WIDGET_KEY);
	assert.equal(call.options?.placement, "belowEditor");
	const lines = renderWidget(fake);
	assert.equal(lines.length, 1);
	assert.ok(lines[0]!.startsWith("●"), lines[0]);
	for (const part of [id, "bash_bg", "npm test"]) assert.ok(lines[0]!.includes(part), `${part} in ${lines[0]}`);

	resolve(outcome("bash", "done", { exit_code: 0 }));
	await until(() => fake.widgets.at(-1)?.content === undefined);
});

test("widget 用 ◆ 标出 service，行内不写 (service)", async () => {
	const fake = setup({ hasUI: true });
	const ctx = { executeTool: () => new Promise(() => undefined) };

	await fake.tools.get("bash_bg")!.execute("call-1", { command: "npm test" }, undefined, undefined, ctx);
	await fake.tools
		.get("bash_bg")!
		.execute("call-2", { command: "npm run dev", service: true }, undefined, undefined, ctx);

	const lines = renderWidget(fake);
	assert.equal(lines.length, 2);
	assert.ok(lines[0]!.startsWith("●"), lines[0]);
	assert.ok(!lines[0]!.includes("service"), lines[0]);
	assert.ok(lines[1]!.startsWith("◆"), lines[1]);
	assert.ok(!lines[1]!.includes("(service)"), lines[1]);
	assert.ok(lines[1]!.includes("bash_bg"), lines[1]);
	assert.ok(lines[1]!.includes("npm run dev"), lines[1]);
});

test("启动结果行：service 任务带 (service) 后缀", () => {
	const row = (service: boolean): string =>
		backgroundResultRenderer(
			{
				content: [{ type: "text", text: "bg_job 513c2299 started in background." }],
				details: {
					action: "list",
					jobs: [{ id: "513c2299", kind: "bash", origin: "start", label: "sleep 3600", status: "running", text: "running · 3.2s", service }],
				},
			} as any,
			{} as any,
			WIDGET_THEME,
		)
			.render(80)
			.map((line) => line.trim())
			.join("\n");

	assert.equal(row(false), "bg_job 513c2299 started in background");
	assert.equal(row(true), "bg_job 513c2299 started in background (service)");
});

test("结果行的 (service) 与 started in background 同色：都用 muted", () => {
	const seen: Record<string, string> = {};
	const theme = {
		fg(token: string, text: string) {
			seen[text] = token;
			return text;
		},
		bold: (text: string) => text,
	} as any;

	backgroundResultRenderer(
		{
			content: [{ type: "text", text: "bg_job 234b9f52 started in background." }],
			details: {
				action: "list",
				jobs: [
					{
						id: "234b9f52",
						kind: "bash",
						origin: "start",
						label: "sleep 3600",
						status: "running",
						text: "running · 1m13s",
						service: true,
					},
				],
			},
		} as any,
		{} as any,
		theme,
	).render(80);
	assert.equal(seen["(service)"], "muted");
	assert.equal(seen["started in background"], "muted");
});

test("extensionSetting.pi-bg.enabled 为 false 时不注册任何工具、命令与事件", () => {
	const fake = setup({ enabled: false });

	assert.equal(fake.tools.size, 0);
	assert.equal(fake.commands.size, 0);
	assert.equal(fake.handlers.size, 0);
});

test("旧顶层 pi-bg 键不再读取", () => {
	const fake = fakePi();
	fake.settings[SETTINGS_KEY] = { enabled: false, hud: false };
	registerPiBg(fake.pi, stubCodemode([]), { createBash: () => stubBash() });
	fake.handlers.get("session_start")?.(
		{ type: "session_start" },
		{
			cwd: process.cwd(),
			hasUI: true,
			ui: {
				setWidget(key: string, content: WidgetCall["content"], widgetOptions?: WidgetCall["options"]) {
					fake.widgets.push({ key, content, options: widgetOptions });
					// 像 pi 的 setExtensionWidget 一样：先 dispose 旧组件，再同步调用工厂。
					fake.widget?.dispose();
					fake.widget = content ? content({ requestRender: () => (fake.renderRequests += 1) }, WIDGET_THEME) : undefined;
				},
			},
		},
	);
	assert.ok(fake.tools.has("bash_bg"), "旧顶层 enabled: false 不应关掉扩展");
});

test("pi-bg.hud 为 false 时不挂 widget", async () => {
	const fake = setup({ hasUI: true, hud: false });
	const ctx = { executeTool: () => new Promise(() => undefined) };

	await fake.tools.get("bash_bg")!.execute("call-1", { command: "npm test" }, undefined, undefined, ctx);
	assert.deepEqual(shownWidgets(fake), []);
});

test("没有 UI 的模式下不碰 setWidget", async () => {
	const fake = setup({ hasUI: false });
	const ctx = { executeTool: () => new Promise(() => undefined) };

	await fake.tools.get("bash_bg")!.execute("call-1", { command: "npm test" }, undefined, undefined, ctx);
	assert.deepEqual(fake.widgets, []);
});

test("widget 最多画 3 个任务、2 个服务，多出的收成一行计数", () => {
	const jobs = [
		...Array.from({ length: 5 }, (_, index) => job({ id: `task${index}`, startedAt: 1_000 + index })),
		...Array.from({ length: 3 }, (_, index) => job({ id: `svc${index}`, service: true, startedAt: 2_000 + index })),
	];
	const lines = renderBgWidget(80, bgWidgetData(jobs), WIDGET_THEME);
	assert.equal(lines.length, 3 + 2 + 1);
	assert.equal(lines.filter((line) => line.startsWith("●")).length, 3);
	assert.equal(lines.filter((line) => line.startsWith("◆")).length, 2);
	assert.ok(lines.filter((line) => line.startsWith("◆")).every((line) => !line.includes("(service)")));
	assert.equal(lines.at(-1), "... 3 more");
});

test("widget 混了 codemode_bg 时耗时列上下对齐，全是 bash_bg 时不拉长间隔", () => {
	const now = Date.now();
	const mixed = renderBgWidget(
		80,
		bgWidgetData([
			job({ id: "b3f1a2c4", label: "npm test", startedAt: now - 63_000 }),
			job({ id: "9c0ffee1", kind: "codemode", label: "fetch urls", startedAt: now - 63_000 }),
		]),
		WIDGET_THEME,
	);
	const columns = mixed.map((line) => line.indexOf("1m03s"));
	assert.ok(columns.every((at) => at > 0), mixed.join("\n"));
	assert.equal(new Set(columns).size, 1, mixed.join("\n"));

	// 同一种来源标签、耗时同长：列宽就取自己，不补多余空格
	const uniform = renderBgWidget(
		80,
		bgWidgetData([job({ id: "b3f1a2c4", label: "npm test", startedAt: now - 63_000 })]),
		WIDGET_THEME,
	);
	assert.ok(uniform[0]!.includes("bash_bg  1m03s"), uniform[0]);

	// 耗时长短不一时补空格，命令（摘要）列也要对齐
	const ragged = renderBgWidget(
		80,
		{
			tasks: [
				{ id: "0e91de04", kind: "bash_bg", label: "sleep 300", elapsed: "58s", elapsedMs: 58_000 },
				{ id: "d4073b87", kind: "codemode_bg", label: "await tools.bash()", elapsed: "4s", elapsedMs: 4_000 },
			],
			services: [{ id: "9c0ffee1", kind: "bash_bg", label: "node server.js", elapsed: "1h04m", elapsedMs: 3_840_000 }],
		},
		WIDGET_THEME,
	);
	const labels = ["sleep 300", "await tools.bash()", "node server.js"];
	const starts = ragged.map((line) => {
		const label = labels.find((candidate) => line.includes(candidate));
		assert.ok(label, line);
		return line.indexOf(label);
	});
	assert.equal(new Set(starts).size, 1, ragged.join("\n"));
});

test("widget 在 40 列窄终端下不溢出，且保住摘要", () => {
	const jobs = [
		job({ id: "b3f1a2c4", label: "x".repeat(200), startedAt: Date.now() - 63_000 }),
		job({ id: "9c0ffee1", kind: "codemode", origin: "promote", service: true, label: "fetch 12 urls", startedAt: Date.now() - 3_725_000 }),
	];
	const lines = renderBgWidget(40, bgWidgetData(jobs), WIDGET_THEME);
	assert.ok(lines.length > 0);
	for (const line of lines) {
		assert.ok(visibleWidth(line) <= 40, `${visibleWidth(line)} > 40: ${line}`);
		if (line.startsWith("●") || line.startsWith("◆")) assert.ok(line.includes("…"), `窄终端行应该有省略号：${line}`);
	}
	// 紧凑排版：来源、耗时、摘要都在（上例靠前的列不会把摘要挤没）
	assert.ok(lines[0]!.includes("bash_bg"), lines[0]);
	assert.ok(lines[0]!.includes("1m03s"), lines[0]);
	assert.ok(lines[0]!.includes("xxxx"), lines[0]);
});

test("widget 刷新间隔按最短耗时分级：5 分钟内 1s、5–60 分钟 15s、1 小时以上 60s", () => {
	assert.equal(widgetRefreshIntervalMs([0]), 1_000);
	assert.equal(widgetRefreshIntervalMs([299_999]), 1_000);
	assert.equal(widgetRefreshIntervalMs([300_000]), 15_000);
	assert.equal(widgetRefreshIntervalMs([3_599_999]), 15_000);
	assert.equal(widgetRefreshIntervalMs([3_600_000]), 60_000);
	// 多个任务按最短耗时（刷得最勤的那档）算
	assert.equal(widgetRefreshIntervalMs([3_600_000, 10_000]), 1_000);
	assert.equal(widgetRefreshIntervalMs([]), 60_000);
});

test("widget 缓存渲染行，按 1s 采样并在行变化时请求重绘", () => {
	mock.timers.enable({ apis: ["setTimeout"] });
	let reads = 0;
	let renders = 0;
	let elapsedMs = 3_000;
	const widget = createBgWidget(
		{ requestRender: () => (renders += 1) } as any,
		() => {
			reads += 1;
			return {
				tasks: [
					{
						id: "b3f1a2c4",
						kind: "bash_bg",
						label: "npm test",
						elapsed: widgetElapsedText(elapsedMs),
						elapsedMs,
					},
				],
				services: [],
			};
		},
		WIDGET_THEME,
	);
	try {
		const first = widget.render(80);
		assert.equal(reads, 1);
		assert.ok(first[0]!.includes("3s"), first[0]);

		// 其它 UI 帧触发的 render 直接命缓存，不重新读数据
		assert.equal(widget.render(80), first);
		assert.equal(reads, 1);
		assert.equal(renders, 0);

		elapsedMs = 4_000;
		mock.timers.tick(999);
		assert.equal(reads, 1);
		mock.timers.tick(1);
		assert.equal(reads, 2);
		assert.equal(renders, 1);
		const next = widget.render(80);
		assert.ok(next[0]!.includes("4s"), next[0]);
		assert.equal(reads, 2);
	} finally {
		widget.dispose();
		mock.timers.reset();
	}
});

test("widget 按耗时分级调度，refresh() 立即重采样，1 小时后降到 60s", () => {
	mock.timers.enable({ apis: ["setTimeout"] });
	let reads = 0;
	let renders = 0;
	let elapsedMs = 300_000;
	const widget = createBgWidget(
		{ requestRender: () => (renders += 1) } as any,
		() => {
			reads += 1;
			return {
				tasks: [
					{
						id: "b3f1a2c4",
						kind: "bash_bg",
						label: "npm test",
						elapsed: widgetElapsedText(elapsedMs),
						elapsedMs,
					},
				],
				services: [],
			};
		},
		WIDGET_THEME,
	);
	try {
		widget.render(80);
		assert.equal(reads, 1);
		mock.timers.tick(14_999);
		assert.equal(reads, 1);
		mock.timers.tick(1);
		assert.equal(reads, 2);

		// 任务集合变化：refresh 请求一帧，下一次 render 重采样并按新耗时重排定时器
		elapsedMs = 3_600_000;
		widget.refresh();
		assert.equal(renders, 1);
		const lines = widget.render(80);
		assert.equal(reads, 3);
		assert.ok(lines[0]!.includes("1h00m"), lines[0]);
		assert.equal(renders, 1);

		mock.timers.tick(59_999);
		assert.equal(reads, 3);
		mock.timers.tick(1);
		assert.equal(reads, 4);

		widget.dispose();
		const before = reads;
		mock.timers.tick(120_000);
		assert.equal(reads, before, "dispose 后停表");
	} finally {
		widget.dispose();
		mock.timers.reset();
	}
});

test("任务生命周期变化复用同一个 widget 组件，不重复 setWidget", async () => {
	const fake = setup({ hasUI: true });
	const ctx = { executeTool: () => new Promise(() => undefined) };

	const started1 = await fake.tools
		.get("bash_bg")!
		.execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const firstWidget = fake.widget;
	assert.ok(firstWidget, "第一个任务挂上 widget");
	const mountCalls = shownWidgets(fake).length;
	assert.equal(mountCalls, 1);

	const started2 = await fake.tools
		.get("bash_bg")!
		.execute("call-2", { command: "sleep 60" }, undefined, undefined, ctx);
	assert.equal(fake.widget, firstWidget, "第二个任务复用同一组件");
	assert.equal(shownWidgets(fake).length, mountCalls, "不重新 setWidget");
	assert.ok(fake.renderRequests >= 1, "refresh 请求一帧");
	assert.equal(renderWidget(fake).length, 2);

	await fake.tools
		.get("bg_ops")!
		.execute("call-3", { action: "kill", id: started1.details.jobs[0].id }, undefined, undefined, ctx);
	assert.equal(fake.widget, firstWidget);
	assert.equal(shownWidgets(fake).length, mountCalls);
	assert.equal(renderWidget(fake).length, 1);

	await fake.tools
		.get("bg_ops")!
		.execute("call-4", { action: "kill", id: started2.details.jobs[0].id }, undefined, undefined, ctx);
	assert.equal(fake.widget, undefined, "0 个在跑时撤掉 widget");
	assert.equal(shownWidgets(fake).length, mountCalls);
});

test("finite background tasks stop at the hard runtime cap", async () => {
	const { tools } = setup({ maxTaskRuntimeMs: 20 });
	const ctx = {
		executeTool: (_name: string, _input: unknown, options: { signal: AbortSignal }) =>
			new Promise((_resolve, reject) => {
				options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			}),
	};

	const started = await tools
		.get("bash_bg")!
		.execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	await new Promise((resolve) => setTimeout(resolve, 60));
	const shown = await tools.get("bg_ops")!.execute("call-3", { action: "show", id }, undefined, undefined, ctx);
	assert.match(shown.content[0].text, /failed/);
	assert.match(shown.content[0].text, /1-hour background task limit/);
});

// ─── TUI 回显：与内置 bash 工具同款折叠 ───

/** 测试用主题：不掉色，只验证结构与行数。 */
const plainTheme = {
	fg: (_token: string, text: string) => text,
	bold: (text: string) => text,
	bg: (_token: string, text: string) => text,
} as any;

const keyHintStub = () => "ctrl+o to expand";

/** 渲染成可断言的文本：去掉 Box 每行末尾补的空白。 */
function renderText(component: { render(width: number): string[] }, width = 80): string {
	return component
		.render(width)
		.map((line) => line.trim())
		.join("\n");
}

function lines(count: number): string {
	return Array.from({ length: count }, (_, index) => String(index + 1)).join("\n");
}

test("VisualTailPreview 只留最后 5 个视觉行，并在顶部报隐藏行数", () => {
	const preview = new VisualTailPreview({
		text: lines(120),
		maxLines: 5,
		hint: (hidden) => `... (${hidden} earlier lines, ctrl+o to expand)`,
	});
	const rendered = preview.render(80);
	assert.equal(rendered.length, 6);
	assert.match(rendered[0]!, /115 earlier lines/);
	assert.deepEqual(
		rendered.slice(1).map((line) => line.trim()),
		["116", "117", "118", "119", "120"],
	);

	// 不足 5 行时原样返回，不画提示
	assert.deepEqual(
		new VisualTailPreview({ text: "a\nb", maxLines: 5, hint: () => "x" }).render(80).map((line) => line.trim()),
		["a", "b"],
	);
});

test("VisualTailPreview 在窄终端下每行不超过宽度", () => {
	const preview = new VisualTailPreview({
		text: "a-very-long-line-that-wraps\nsecond",
		maxLines: 2,
		hint: () => "... (3 earlier lines, ctrl+o to expand)",
	});
	for (const line of preview.render(20)) {
		assert.ok(visibleWidth(line) <= 20, `line too wide: ${JSON.stringify(line)}`);
	}
});

test("stripTruncationFooter 只摘掉末尾带自己路径的脚注", () => {
	const path = "C:/Temp/pi-bash-abc.log";
	const body = `1\n2\n\n[Showing lines 1-2 of 9. Full output: ${path}]`;
	assert.equal(stripTruncationFooter(body, path), "1\n2");
	assert.equal(stripTruncationFooter(body, "C:/Temp/other.log"), body);
	assert.equal(stripTruncationFooter(body, undefined), body);
});

test("truncationWarning 与 bash 卡片同一套写法", () => {
	assert.equal(
		truncationWarning("C:/Temp/x.log", { outputLines: 2000, totalLines: 3000, truncatedBy: "lines", maxBytes: 51200 }),
		"[Full output: C:/Temp/x.log. Truncated: showing 2000 of 3000 lines]",
	);
	assert.equal(
		truncationWarning(undefined, { outputLines: 2000, totalLines: 3000, truncatedBy: "bytes", maxBytes: 51200 }),
		"[Truncated: 2000 lines shown (50.0KB limit)]",
	);
	assert.equal(truncationWarning(undefined, undefined), undefined);
});

/** 造一份「bash 已截断」的工具结果，脚注与 details 和内置 bash 一致。 */
function truncatedBashOutcome(count = 120) {
	const path = "C:/Temp/pi-bash-abc.log";
	return {
		toolCall: { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
		result: {
			content: [{ type: "text", text: `${lines(count)}\n\n[Showing lines 1-${count} of ${count}. Full output: ${path}]` }],
			details: {
				truncation: { truncated: true, truncatedBy: "lines", outputLines: count, totalLines: count, maxBytes: 51200 },
				fullOutputPath: path,
			},
		},
		isError: false,
	};
}

test("完成消息卡片：折叠只画最后 5 行 + 提示 + 全文路径，展开显示全部", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	await until(() => fake.sent.length === 1);

	const renderer = fake.messageRenderers.get("pi-bg");
	assert.ok(renderer, "应注册 pi-bg 消息渲染器");
	const message = fake.sent[0]!.message;

	const collapsed = renderText(renderer(message, { expanded: false, outputPad: 1, keyHint: keyHintStub }, plainTheme));
	assert.match(collapsed, /ctrl\+o to expand/);
	assert.match(collapsed, /117/);
	assert.match(collapsed, /120/);
	assert.match(collapsed, /Full output: C:\/Temp\/pi-bash-abc\.log/);
	// 折叠时正文从 116 开始，前面的行不画
	assert.doesNotMatch(collapsed, /^\s*1$/m);
	assert.doesNotMatch(collapsed, /Showing lines/);

	const expanded = renderText(renderer(message, { expanded: true, outputPad: 1, keyHint: keyHintStub }, plainTheme));
	assert.doesNotMatch(expanded, /ctrl\+o to expand/);
	assert.match(expanded, /^\s*1$/m);
	assert.match(expanded, /^\s*120$/m);
	// 脚注被摘掉，改用 warning 行
	assert.doesNotMatch(expanded, /Showing lines/);
	assert.match(expanded, /\[Full output: C:\/Temp\/pi-bash-abc\.log\. Truncated: showing 120 of 120 lines\]/);
});

test("完成消息 details 带上来源、全文路径与截断信息", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	await until(() => fake.sent.length === 1);
	const details = fake.sent[0]!.message.details;
	assert.equal(details.origin, "start");
	assert.equal(details.fullOutputPath, "C:/Temp/pi-bash-abc.log");
	assert.deepEqual(details.truncation, {
		outputLines: 120,
		totalLines: 120,
		truncatedBy: "lines",
		maxBytes: 51200,
	});
});

test("bg_ops show：折叠只画尾部，展开显示全部；全文路径保留在头块", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	const started = await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	await until(() => fake.sent.length === 1);

	const tool = fake.tools.get("bg_ops");
	const result = await tool.execute("call-2", { action: "show", id }, undefined, undefined, ctx);
	const context = { keyHint: keyHintStub, toolCallId: "call-2", expanded: false };

	const collapsed = renderText(tool.renderResult(result, { expanded: false, isPartial: false }, plainTheme, context));
	assert.match(collapsed, /^bg_job .* — bash_bg · done/m);
	assert.match(collapsed, /command: seq 1 120/);
	assert.match(collapsed, /full output: C:\/Temp\/pi-bash-abc\.log/);
	assert.match(collapsed, /ctrl\+o to expand/);
	assert.match(collapsed, /\b120\b/);
	assert.doesNotMatch(collapsed, /^\s*1$/m);

	const expanded = renderText(tool.renderResult(result, { expanded: true, isPartial: false }, plainTheme, context));
	assert.doesNotMatch(expanded, /ctrl\+o to expand/);
	assert.match(expanded, /^\s*1$/m);
	assert.match(expanded, /^\s*120$/m);
	assert.match(expanded, /\[Truncated: showing 120 of 120 lines\]/);
});

test("/bg show 卡片：折叠只画尾部，展开显示全部", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	const started = await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	await until(() => fake.sent.length === 1);

	await fake.commands.get("bg").handler(`show ${id}`, { mode: "tui" });
	const entry = fake.entries.find((item) => item.type === BG_INFO_ENTRY && item.data?.detail);
	assert.ok(entry, "应写入一条带 detail 的 entry");
	const renderer = fake.entryRenderers.get(BG_INFO_ENTRY);
	const collapsed = renderText(renderer(entry, { expanded: false, keyHint: keyHintStub }, plainTheme));
	assert.match(collapsed, /command: seq 1 120/);
	assert.match(collapsed, /ctrl\+o to expand/);
	assert.match(collapsed, /\b120\b/);
	assert.doesNotMatch(collapsed, /^\s*1$/m);

	const expanded = renderText(renderer(entry, { expanded: true, keyHint: keyHintStub }, plainTheme));
	assert.doesNotMatch(expanded, /ctrl\+o to expand/);
	assert.match(expanded, /^\s*1$/m);
	assert.match(expanded, /^\s*120$/m);
});

test("session shutdown 后，迟到的 bg 完成不再向活动总线发布", async () => {
	const { tools, handlers, sent, pi } = setup();
	let resolve!: (value: unknown) => void;
	const ctx = {
		executeTool: () =>
			new Promise((done) => {
				resolve = done;
			}),
	};

	const started = await tools.get("bash_bg")!.execute("call-1", { command: "sleep 60" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;

	await handlers.get("session_shutdown")!({ type: "session_shutdown" }, { cwd: process.cwd() });

	let emissions = 0;
	const originalEmit = pi.events.emit;
	pi.events.emit = (channel: string, data: unknown) => {
		emissions += 1;
		originalEmit(channel, data);
	};

	resolve({
		result: { content: [{ type: "text", text: "done" }] },
		isError: false,
	});
	await new Promise((resolve) => setTimeout(resolve, 20));

	assert.equal(emissions, 0);
	assert.equal(sent.length, 0);
	assert.ok(id);
});

// ─── 鼠标点击展开：与工具块同语义 ───

/** 向卡片分发鼠标事件；默认左键 click。 */
function clickCard(card: Component, type: "press" | "click" = "click", button: "left" | "right" = "left") {
	return card.handleMouse!({
		type,
		button,
		x: 0,
		y: 0,
		screenX: 0,
		screenY: 0,
		width: 80,
		height: 10,
		shift: false,
		alt: false,
		ctrl: false,
	});
}

test("完成消息卡片支持左键点击展开，ctrl+o 覆盖全部", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	await until(() => fake.sent.length === 1);

	const renderer = fake.messageRenderers.get("pi-bg");
	assert.ok(renderer);
	const message = fake.sent[0]!.message;
	const render = (expanded: boolean) => {
		const card = renderer(message, { expanded, outputPad: 1, keyHint: keyHintStub }, plainTheme);
		assert.ok(card);
		return card as Component;
	};
	const showsFirstLine = (card: Component) => /^\s*1$/m.test(renderText(card));

	const card = render(false);
	assert.ok(!showsFirstLine(card));
	clickCard(card, "press");
	assert.ok(!showsFirstLine(card));
	clickCard(card, "click", "right");
	assert.ok(!showsFirstLine(card));
	clickCard(card);
	assert.ok(showsFirstLine(card));
	clickCard(card);
	assert.ok(!showsFirstLine(card));

	// 点击只翻本张；没有 ctrl+o 时重建组件不丢状态，ctrl+o 变化时覆盖全部。
	clickCard(render(false));
	assert.ok(showsFirstLine(render(false)));
	assert.ok(showsFirstLine(render(true)));
	assert.ok(!showsFirstLine(render(false)));
});

test("/bg show 卡片支持左键点击展开，ctrl+o 覆盖全部", async () => {
	const fake = setup();
	const ctx = { executeTool: async () => truncatedBashOutcome() };
	const started = await fake.tools.get("bash_bg").execute("call-1", { command: "seq 1 120" }, undefined, undefined, ctx);
	const id = started.details.jobs[0].id;
	await until(() => fake.sent.length === 1);

	await fake.commands.get("bg").handler(`show ${id}`, { mode: "tui" });
	const entry = fake.entries.find((item) => item.type === BG_INFO_ENTRY && item.data?.detail);
	assert.ok(entry, "应写入一条带 detail 的 entry");
	const renderer = fake.entryRenderers.get(BG_INFO_ENTRY);
	const render = (expanded: boolean) => {
		const card = renderer(entry, { expanded, keyHint: keyHintStub }, plainTheme);
		assert.ok(card);
		return card as Component;
	};
	const showsFirstLine = (card: Component) => /^\s*1$/m.test(renderText(card));

	const card = render(false);
	assert.ok(!showsFirstLine(card));
	clickCard(card);
	assert.ok(showsFirstLine(card));
	clickCard(card);
	assert.ok(!showsFirstLine(card));

	clickCard(render(false));
	assert.ok(showsFirstLine(render(false)));
	assert.ok(showsFirstLine(render(true)));
	assert.ok(!showsFirstLine(render(false)));
});
