import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

import { ACTIVITY_CHANNELS } from "../extensions/lib/activity.ts";
import { renderProgressCall, renderProgressResult } from "../extensions/lib/tui/progress.ts";
import { normalizeMaxLines } from "../extensions/pi-progress.ts";
import { piProgressPrompt } from "../extensions/prompt/pi-progress.ts";

// ─── 测试替身 ───

type WidgetContent = (tui: unknown, theme: unknown) => { render(width: number): string[] };

interface FakeEntry {
	type: string;
	customType?: string;
	data?: unknown;
}

interface FakeCtx {
	hasUI: boolean;
	ui: { setWidget: (key: string, content: WidgetContent | undefined) => void };
	sessionManager: { getEntries: () => FakeEntry[] };
}

type Handler = (event: unknown, ctx: FakeCtx) => unknown;
type CommandHandler = (args: string, ctx: FakeCtx) => unknown;

interface WidgetCall {
	key: string;
	content: WidgetContent | undefined;
}

interface ToolDefinition {
	name: string;
	label: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	parameters: unknown;
	execute: (...args: unknown[]) => Promise<any>;
	renderCall?: (args: unknown, theme: unknown, context: unknown) => { render(width: number): string[] };
	renderResult?: (...args: unknown[]) => { render(width: number): string[] };
}

interface Setup {
	tools: Map<string, ToolDefinition>;
	tool: ToolDefinition;
	commands: Map<string, CommandHandler>;
	entries: FakeEntry[];
	fire: (event: string, ctx?: FakeCtx) => void;
	/** 发布一个活动源快照（bg / cron / children）。 */
	emit: (channel: string, data: unknown) => void;
	ctx: FakeCtx;
	widgets: WidgetCall[];
}

const theme = { fg: (_token: string, text: string) => text, bold: (text: string) => text };

/** 把一次 setWidget 的工厂渲染成去掉行尾填充空白的行（保留行首缩进）。 */
function renderWidget(call: WidgetCall, width = 80): string[] {
	assert.ok(call.content);
	return call.content({}, theme).render(width).map((line) => line.trimEnd());
}

/** 只取 `pi-progress:entry` 记录。 */
function progressEntries(entries: readonly FakeEntry[]): { text: string; round: number; at: number }[] {
	return entries
		.filter((entry) => entry.customType === "pi-progress:entry")
		.map((entry) => entry.data as { text: string; round: number; at: number });
}

/** 每个用例拿到全新的扩展实例，避免注册表与轮次计数互相污染。 */
let moduleSeq = 0;
async function setup(
	hasUI = true,
	subAgent = false,
	settings: Record<string, unknown> = {},
): Promise<Setup> {
	// 子代理身份由 herdr-agent 注入 PI_AGENT_ID；无论有没有它，注册都该一样。
	const previousAgentId = process.env.PI_AGENT_ID;
	if (subAgent) process.env.PI_AGENT_ID = "a1b2c3";
	else delete process.env.PI_AGENT_ID;

	try {
		const { default: progressExtension } = await import(`../extensions/pi-progress.ts?run=${moduleSeq++}`);

		const tools = new Map<string, ToolDefinition>();
		const handlers = new Map<string, Handler[]>();
		const commands = new Map<string, CommandHandler>();
		const entries: FakeEntry[] = [];

		const eventHandlers = new Map<string, Set<(data: unknown) => void>>();
		const events = {
			emit(channel: string, data: unknown) {
				for (const handler of eventHandlers.get(channel) ?? []) handler(data);
			},
			on(channel: string, handler: (data: unknown) => void) {
				const set = eventHandlers.get(channel) ?? new Set();
				eventHandlers.set(channel, set);
				set.add(handler);
				return () => set.delete(handler);
			},
		};

		const pi = {
			on(event: string, handler: Handler) {
				handlers.set(event, [...(handlers.get(event) ?? []), handler]);
			},
			registerTool(definition: ToolDefinition) {
				tools.set(definition.name, definition);
			},
			registerCommand(name: string, options: { handler: CommandHandler }) {
				commands.set(name, options.handler);
			},
			registerEntryRenderer() {},
			appendEntry(customType: string, data?: unknown) {
				entries.push({ type: "custom", customType, data });
			},
			getSettings: () => ({ extensionSetting: settings }),
			events,
		};
		progressExtension(pi as never);

		const widgets: WidgetCall[] = [];
		const ctx: FakeCtx = {
			hasUI,
			ui: {
				setWidget(key, content) {
					widgets.push({ key, content });
				},
			},
			sessionManager: {
				getEntries: () => entries,
			},
		};

		const fire = (event: string, eventCtx: FakeCtx = ctx) => {
			for (const handler of handlers.get(event) ?? []) handler({ type: event }, eventCtx);
		};
		// 扩展在 session_start 里读 settings 并注册，沿用 pi 的真实时序。
		fire("session_start");

		return {
			tools,
			tool: tools.get("progress")!,
			commands,
			entries,
			ctx,
			widgets,
			fire,
			emit: (channel, data) => events.emit(channel, data),
		};
	} finally {
		if (previousAgentId === undefined) delete process.env.PI_AGENT_ID;
		else process.env.PI_AGENT_ID = previousAgentId;
	}
}

async function report(tool: ToolDefinition, ctx: FakeCtx, text: string): Promise<any> {
	return tool.execute("call", { text }, undefined, undefined, ctx);
}

// ─── 角色与注册 ───

test("herdr-agent 拉起的子代理同样注册工具与命令", async () => {
	const { tools, commands } = await setup(true, true);

	assert.deepEqual([...tools.keys()], ["progress"]);
	assert.deepEqual([...commands.keys()], ["progress"]);
});

test("根代理没有 PI_AGENT_ID 时照常注册", async () => {
	const { tools, commands } = await setup();
	assert.deepEqual([...tools.keys()], ["progress"]);
	assert.deepEqual([...commands.keys()], ["progress"]);
});

test("enabled: false 时工具、命令、事件都不注册", async () => {
	const { tools, commands, fire, widgets } = await setup(true, false, { "pi-progress": { enabled: false } });

	assert.equal(tools.size, 0);
	assert.equal(commands.size, 0);
	fire("agent_start");
	assert.deepEqual(widgets, []);
});

test("normalizeMaxLines 把非法值与越界值收进 1-10", () => {
	assert.equal(normalizeMaxLines(undefined), 5);
	assert.equal(normalizeMaxLines(0), 5);
	assert.equal(normalizeMaxLines(-2), 5);
	assert.equal(normalizeMaxLines(4.7), 4);
	assert.equal(normalizeMaxLines(99), 10);
	assert.equal(normalizeMaxLines("5"), 5);
});

test("progress 注册为模型可见工具，带索引行与守则", async () => {
	const { tool } = await setup();
	assert.equal(tool.name, "progress");
	assert.equal(tool.label, "Progress");
	assert.equal(tool.description, piProgressPrompt.declarations.progress.description);
	assert.equal(tool.promptSnippet, piProgressPrompt.system.snippets.progress);
	assert.deepEqual(tool.promptGuidelines, [piProgressPrompt.system.guidelines.progress]);
	assert.ok(tool.renderCall);
	assert.ok(tool.renderResult);
});

// ─── widget ───

test("一轮内多次报告按顺序堆叠，最新一条在底部", async () => {
	const { tool, ctx, widgets } = await setup();
	await report(tool, ctx, "Reading the failing test");
	await report(tool, ctx, "Patching the uploader");
	await report(tool, ctx, "Running the auth tests");

	const lines = renderWidget(widgets.at(-1)!);
	assert.equal(lines.length, 3);
	assert.match(lines[0], /^ {3}\d{2}:\d{2}  Reading the failing test$/);
	assert.match(lines[1], /^ {3}\d{2}:\d{2}  Patching the uploader$/);
	assert.match(lines[2], /^ ▌ \d{2}:\d{2}  Running the auth tests$/);
});

test("历史行用 dim，最新行正文用 accent", async () => {
	const { tool, ctx, widgets } = await setup();
	await report(tool, ctx, "Reading the failing test");
	await report(tool, ctx, "Running the auth tests");

	const tokens: string[] = [];
	const recording = {
		fg(token: string, text: string) {
			tokens.push(token);
			return text;
		},
	};
	assert.ok(widgets.at(-1)!.content);
	widgets.at(-1)!.content!({}, recording).render(80);

	// 历史行：时间 dim、正文 dim；最新行：竖块 accent、时间 dim、正文 accent。
	assert.deepEqual(tokens, ["dim", "dim", "accent", "dim", "accent"]);
});

test("超过 5 条时 widget 只留最近 5 条", async () => {
	const { tool, ctx, widgets, entries } = await setup();
	for (let index = 1; index <= 7; index += 1) await report(tool, ctx, `stage ${index}`);

	const lines = renderWidget(widgets.at(-1)!);
	assert.equal(lines.length, 5);
	assert.match(lines[0], /^ {3}\d{2}:\d{2}  stage 3$/);
	assert.match(lines.at(-1)!, /^ ▌ \d{2}:\d{2}  stage 7$/);
	// 全部 7 条都写进了会话，`/progress` 不会丢。
	assert.equal(progressEntries(entries).length, 7);
});

test("maxLines 可以调低到 1 条", async () => {
	const { tool, ctx, widgets } = await setup(true, false, { "pi-progress": { maxLines: 1 } });
	await report(tool, ctx, "one");
	await report(tool, ctx, "two");

	const lines = renderWidget(widgets.at(-1)!);
	assert.equal(lines.length, 1);
	assert.match(lines[0], /^ ▌ \d{2}:\d{2}  two$/);
});

test("maxLines 可以调高到 8 条", async () => {
	const { tool, ctx, widgets } = await setup(true, false, { "pi-progress": { maxLines: 8 } });
	for (let index = 1; index <= 9; index += 1) await report(tool, ctx, `stage ${index}`);

	const lines = renderWidget(widgets.at(-1)!);
	assert.equal(lines.length, 8);
	assert.match(lines[0], /^ {3}\d{2}:\d{2}  stage 2$/);
	assert.match(lines.at(-1)!, /^ ▌ \d{2}:\d{2}  stage 9$/);
});

test("换行和多余空白压成一行", async () => {
	const { tool, ctx, widgets } = await setup();
	await report(tool, ctx, "  Running\n  the   auth tests  ");

	assert.match(renderWidget(widgets.at(-1)!)[0], /^ ▌ \d{2}:\d{2}  Running the auth tests$/);
});

test("窄终端下进展行不溢出", async () => {
	const { tool, ctx, widgets } = await setup();
	await report(tool, ctx, "Wiring the retry loop into the uploader");

	const lines = renderWidget(widgets.at(-1)!, 20);
	assert.equal(lines.length, 1);
	assert.ok(visibleWidth(lines[0]) <= 20, `line is ${visibleWidth(lines[0])} columns: ${lines[0]}`);
});

test("没有 UI 时只返回确认，不碰 widget", async () => {
	const { tool, ctx, widgets } = await setup(false);
	const result = await report(tool, ctx, "Running the auth tests");

	assert.deepEqual(widgets, []);
	assert.equal(result.isError, undefined);
	assert.equal(result.content[0].text, "Success.");
});

// ─── 输入校验与记录 ───

test("空白文本返回错误，不覆盖当前进展也不写记录", async () => {
	const { tool, ctx, widgets, entries } = await setup();
	await report(tool, ctx, "Fixing the retry loop");
	widgets.length = 0;

	const result = await report(tool, ctx, " \n\t ");

	assert.deepEqual(widgets, []);
	assert.equal(progressEntries(entries).length, 1);
	assert.equal(result.isError, true);
	assert.equal(result.details.error, piProgressPrompt.results.errors.empty());
	assert.equal(result.content[0].text, "Error: progress text is empty.");
});

test("超长文本返回错误，不写 widget 与记录", async () => {
	const { tool, ctx, widgets, entries } = await setup();
	widgets.length = 0;
	const result = await report(tool, ctx, "x".repeat(121));

	assert.deepEqual(widgets, []);
	assert.deepEqual(progressEntries(entries), []);
	assert.equal(result.isError, true);
	assert.equal(result.details.error, piProgressPrompt.results.errors.tooLong(120));
	assert.equal(result.content[0].text, "Error: progress text is longer than 120 characters.");
});

// ─── 轮次与清空 ───

test("每条进展都写进会话，带上轮次与时间", async () => {
	const { tool, ctx, entries, fire } = await setup();
	fire("agent_start");
	await report(tool, ctx, "First");
	// 一轮收工后整棵树空闲，下一条消息叫醒它才算新一轮。
	fire("agent_settled");
	fire("agent_start");
	await report(tool, ctx, "Second");

	const records = progressEntries(entries);
	assert.equal(records.length, 2);
	assert.equal(records[0].round, 1);
	assert.equal(records[1].round, 2);
	assert.ok(records[0].at > 0 && records[1].at >= records[0].at);
});

test("从空闲进入 working 时清空 widget，但不清会话记录", async () => {
	const { tool, ctx, widgets, entries, fire } = await setup();
	await report(tool, ctx, "Fixing the retry loop");
	widgets.length = 0;

	fire("agent_start");

	assert.deepEqual(widgets, [{ key: "pi-progress", content: undefined }]);
	assert.equal(progressEntries(entries).length, 1);
});

test("报错重试的 agent_start 不清空 widget，也不开新轮次", async () => {
	const { tool, ctx, widgets, entries, fire } = await setup();
	fire("agent_start");
	await report(tool, ctx, "Running the auth tests");
	widgets.length = 0;

	// 429 自动重试：当前 run 结束并重新开始，但整棵树从未空闲（没有 agent_settled）。
	fire("agent_start");
	await report(tool, ctx, "Retrying after the 429");

	assert.deepEqual(
		widgets.filter((call) => call.content === undefined),
		[],
	);
	assert.deepEqual(
		progressEntries(entries).map((record) => record.round),
		[1, 1],
	);
});

test("还有 bg 任务在跑时，新轮次不清空 widget", async () => {
	const { tool, ctx, widgets, fire, emit } = await setup();
	emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
	fire("agent_start");
	await report(tool, ctx, "Watching the deploy");
	widgets.length = 0;

	fire("agent_settled");
	fire("agent_start");

	assert.deepEqual(widgets, []);
});

test("会话启动后轮次编号接着历史最大值", async () => {
	const { tool, ctx, entries, fire } = await setup();
	entries.push({ type: "custom", customType: "pi-progress:entry", data: { text: "old", round: 5, at: 1 } });

	fire("session_start");
	fire("agent_start");
	await report(tool, ctx, "new");

	const records = progressEntries(entries);
	assert.equal(records.at(-1)!.round, 6);
});

test("会话启动与退出时也清空，避免跨会话残留", async () => {
	const { widgets, fire } = await setup();
	// setup 已经经历过一次 session_start，先清掉这条记录。
	widgets.length = 0;

	fire("session_start");
	fire("session_shutdown");

	assert.deepEqual(widgets, [
		{ key: "pi-progress", content: undefined },
		{ key: "pi-progress", content: undefined },
	]);
});

test("没有 UI 时清空事件不写 widget", async () => {
	const { widgets, fire } = await setup(false);

	fire("agent_start");
	fire("session_start");
	fire("session_shutdown");

	assert.deepEqual(widgets, []);
});

// ─── /progress 命令 ───

test("/progress 显示全部记录并按轮次分组", async () => {
	const { tool, ctx, commands, entries, fire } = await setup();
	fire("agent_start");
	await report(tool, ctx, "Reading the failing test");
	await report(tool, ctx, "Patching the uploader");
	fire("agent_settled");
	fire("agent_start");
	await report(tool, ctx, "Running the auth tests");

	await commands.get("progress")!("", ctx);

	const info = entries.at(-1)!;
	assert.equal(info.customType, "pi-progress:info");
	const lines = (info.data as { lines: { text: string; tone?: string }[] }).lines;
	const texts = lines.map((line) => line.text);
	assert.ok(texts.includes("progress · 共 3 条 · 2 轮"));
	assert.ok(texts.some((text) => text.startsWith("第 1 轮 · ")));
	assert.ok(texts.some((text) => text.startsWith("第 2 轮 · ")));
	assert.ok(texts.some((text) => text.endsWith("▸ Reading the failing test")));
	assert.ok(texts.some((text) => text.endsWith("▸ Patching the uploader")));
	assert.ok(texts.some((text) => text.endsWith("▸ Running the auth tests")));
});

test("/progress 在没有任何记录时显示提示", async () => {
	const { ctx, commands, entries } = await setup();

	await commands.get("progress")!("", ctx);

	const info = entries.at(-1)!;
	const lines = (info.data as { lines: { text: string; tone?: string }[] }).lines;
	assert.deepEqual(lines, [{ text: "progress · 还没有记录", tone: "dim" }]);
});

// ─── 工具调用行 ───

test("工具调用行显示工具名与一句话进展", () => {
	const render = (args: Record<string, unknown>): string[] =>
		renderProgressCall(args, theme as never)
			.render(80)
			.map((line) => line.trim());

	assert.deepEqual(render({ text: "Wiring the retry loop into the uploader" }), [
		"progress Wiring the retry loop into the uploader",
	]);
	assert.deepEqual(render({}), ["progress"]);
});

// ─── 工具结果行 ───

test("成功的结果行不占位置", () => {
	const result = { content: [{ type: "text", text: "Success." }], details: { text: "Running the auth tests" } };
	const context = { isError: false };
	assert.deepEqual(renderProgressResult(result as never, {} as never, theme as never, context as never).render(80), []);
});

test("错误的结果行用 error 色显示错误文案", () => {
	const tokens: string[] = [];
	const recording = {
		fg(token: string, text: string) {
			tokens.push(token);
			return text;
		},
	};
	const result = { content: [{ type: "text", text: "Error: progress text is empty." }] };
	const context = { isError: true };

	const lines = renderProgressResult(result as never, {} as never, recording as never, context as never)
		.render(80)
		.map((line) => line.trimEnd());
	assert.deepEqual(lines, ["Error: progress text is empty."]);
	assert.deepEqual(tokens, ["error"]);
});
