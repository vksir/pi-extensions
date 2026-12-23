import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
	formatAgentEnvelope,
	parseAgentEnvelope,
	stripHcTransport,
	validateAgentName,
} from "../extensions/lib/agent-protocol.ts";
import { ACTIVITY_CHANNELS } from "../extensions/lib/activity.ts";
import {
	buildRows,
	currentTree,
	firstLine,
	formatAgentTree,
	formatRows,
	isDescendant,
	normalizeDestroyTime,
	normalizeMaxDepth,
	parseDestroyTime,
	parseMaxDepth,
	readSessionFacts,
	rootIdOf,
	inboxDocName,
	parseInboxMessages,
	splitDraftFromEnvelope,
	workStateOf,
	type AgentRow,
} from "../extensions/pi-herdr-agent.ts";
import { type TreeLine } from "../extensions/lib/tui/agent-tree.ts";
import { HcError, type HcClient, type HcLabelParams, type HcRunParams, type HcRunResult, type HcSendParams, type HcSendResult, type HcSubscribeParams, type HcSubscription, type HcTerminal, type HcWaitParams, type HcWaitResult, type HcWatchMessage } from "../extensions/lib/hc.ts";

// ─── 测试替身 ───

interface ToolCallResult {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
}

interface FakePi {
	tools: Map<
		string,
		{
			name: string;
			description: string;
			parameters?: unknown;
			execute: (...args: unknown[]) => Promise<ToolCallResult>;
			renderCall?: (args: any, theme: any, context: any) => { render(width: number): string[] };
			renderResult?: (result: any, options: any, theme: any, context: any) => { render(width: number): string[] };
		}
	>;
	handlers: Map<string, ((...args: unknown[]) => unknown)[]>;
	commands: Map<string, (args: string, ctx: unknown) => Promise<void> | void>;
	entries: { type: string; data: any }[];
	userMessages: string[];
	messages: { message: { customType?: string; content?: unknown; details?: unknown }; options?: unknown }[];
	messageRenderers: Map<string, (message: any, options: any, theme: any) => Component | undefined>;
	settings: {
		steeringMode?: "all" | "one-at-a-time";
		followUpMode?: "all" | "one-at-a-time";
		extensionSetting?: Record<string, unknown>;
	};
	getSettings: () => FakePi["settings"];
	registerTool: (definition: {
		name: string;
		description: string;
		parameters?: unknown;
		execute: (...args: unknown[]) => Promise<ToolCallResult>;
		renderCall?: (args: any, theme: any, context: any) => { render(width: number): string[] };
		renderResult?: (result: any, options: any, theme: any, context: any) => { render(width: number): string[] };
	}) => void;
	on: (event: string, handler: (...args: unknown[]) => unknown) => void;
	registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> | void }) => void;
	registerEntryRenderer: () => void;
	registerMessageRenderer: (customType: string, renderer: any) => void;
	appendEntry: (type: string, data: unknown) => void;
	sendUserMessage: (content: unknown) => void;
	sendMessage: (message: any, options?: unknown) => void;
	emit: (event: string, ...args: unknown[]) => Promise<unknown>;
	events: {
		emit: (channel: string, data: unknown) => void;
		on: (channel: string, handler: (data: unknown) => void) => () => void;
	};
}

function createFakePi(): FakePi {
	const tools: FakePi["tools"] = new Map();
	const handlers: FakePi["handlers"] = new Map();
	const commands: FakePi["commands"] = new Map();
	const entries: FakePi["entries"] = [];
	const userMessages: string[] = [];
	const messages: FakePi["messages"] = [];
	const messageRenderers: FakePi["messageRenderers"] = new Map();
	const settings: FakePi["settings"] = {
		steeringMode: "all",
	};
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
	return {
		tools,
		handlers,
		commands,
		entries,
		userMessages,
		messages,
		messageRenderers,
		settings,
		events,
		getSettings: () => settings,
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
		on(event, handler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerCommand(name, options) {
			commands.set(name, options.handler);
		},
		registerEntryRenderer() {},
		registerMessageRenderer(customType, renderer) {
			messageRenderers.set(customType, renderer);
		},
		appendEntry(type, data) {
			entries.push({ type, data });
		},
		sendUserMessage(content) {
			userMessages.push(String(content));
		},
		sendMessage(message, options) {
			messages.push({ message, options });
		},
		async emit(event, ...args) {
			let last: unknown;
			for (const handler of handlers.get(event) ?? []) last = await handler(...args);
			return last;
		},
	};
}

function terminal(overrides: Partial<HcTerminal> = {}): HcTerminal {
	return {
		address: "t10",
		argv: ["pi"],
		cwd: "D:\\repo",
		name: null,
		labels: {},
		parent: null,
		state: "live",
		status: { app: "pi", state: "idle" },
		turn: 0,
		title: "π - root",
		exit_code: null,
		reason: null,
		...overrides,
	};
}

function waitResult(overrides: Partial<HcWaitResult> = {}): HcWaitResult {
	return {
		terminal: "t10",
		ended: true,
		reason: "status",
		status: "idle",
		turn: 0,
		exit_code: null,
		signal: null,
		from: null,
		...overrides,
	};
}

/** 按 hc 的 events filter 语义匹配一条终端记录。 */
function matchesWatcher(
	params: HcSubscribeParams,
	record: HcTerminal | undefined,
	address?: string,
): boolean {
	// 只按文档订阅时听不到终端事件（与 hc 的“命名收窄”一致）。
	if (params.docs?.length && !params.terminal && !params.children_of && !params.labels) return false;
	if (params.terminal && params.terminal !== (address ?? record?.address)) return false;
	if (params.children_of && record?.parent !== params.children_of) return false;
	for (const [key, value] of Object.entries(params.labels ?? {})) {
		if (record?.labels[key] !== value) return false;
	}
	return true;
}

function matchesDocWatcher(params: HcSubscribeParams, name: string): boolean {
	if (!params.docs?.length) return false;
	return params.docs.some((pattern) =>
		pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
	);
}

class FakeHc implements HcClient {
	readonly calls: { method: string; params: any }[] = [];
	terminals: HcTerminal[] = [];
	runResult: HcRunResult = { ...terminal({ address: "t10" }), output: "", wait: waitResult() };
	sendResult: HcSendResult = { started: true, status: "idle", turn: 1, wait: null };
	readonly watchers: {
		params: HcSubscribeParams;
		onMessage: (message: HcWatchMessage) => void;
		closed: boolean;
	}[] = [];
	/** 文档存储：null 删除值但保留版本，与真实 core 一致。 */
	readonly docs = new Map<string, { value: unknown; version: number }>();
	private seq = 0;

	/** `events: true` 时才有 subscribe：默认让老轮询路径继续跑原有断言；`docs: true` 开收件箱。 */
	constructor(options: { events?: boolean; docs?: boolean } = {}) {
		if (options.docs) {
			this.docGet = async (name) => {
				this.record("doc.get", { name });
				const entry = this.docs.get(name);
				return entry ? { value: entry.value, version: entry.version } : { value: null, version: 0 };
			};
			this.docSet = async (name, value, version) => {
				this.record("doc.set", { name, value, version });
				const current = this.docs.get(name)?.version ?? 0;
				if (version !== current) throw new HcError("conflict", "version conflict");
				const next = current + 1;
				this.docs.set(name, { value, version: next });
				this.emitDoc(name, next);
				return { version: next };
			};
		}
		if (!options.events && !options.docs) return;
		this.subscribe = async (params, onMessage) => {
			this.record("subscribe", params);
			const watcher = { params, onMessage, closed: false };
			this.watchers.push(watcher);
			onMessage({
				kind: "snapshot",
				seq: this.seq,
				terminals: this.terminals.filter((candidate) => matchesWatcher(params, candidate)),
			});
			const subscription: HcSubscription = {
				channel: this.watchers.length,
				close: () => {
					watcher.closed = true;
					this.record("unsubscribe", params);
				},
			};
			return subscription;
		};
	}

	subscribe?: HcClient["subscribe"];
	docGet?: HcClient["docGet"];
	docSet?: HcClient["docSet"];

	/** 把文档事件推给匹配的订阅。 */
	emitDoc(name: string, version: number): void {
		for (const watcher of this.watchers) {
			if (watcher.closed || !matchesDocWatcher(watcher.params, name)) continue;
			watcher.onMessage({ kind: "event", seq: ++this.seq, type: "doc", data: { name, version } });
		}
	}

	/** 把一条终端事件推给匹配的订阅（快照不重发，测试自己改 terminals）。 */
	emit(type: string, address: string, data: Record<string, unknown> = {}): void {
		const record = this.terminals.find((candidate) => candidate.address === address);
		for (const watcher of this.watchers) {
			if (watcher.closed || !matchesWatcher(watcher.params, record, address)) continue;
			watcher.onMessage({ kind: "event", seq: ++this.seq, type, terminal: address, data });
		}
	}

	record(method: string, params: unknown): void {
		this.calls.push({ method, params });
	}

	callsOf(method: string): { method: string; params: any }[] {
		return this.calls.filter((call) => call.method === method);
	}

	async run(params: HcRunParams): Promise<HcRunResult> {
		this.record("run", params);
		return this.runResult;
	}

	async send(params: HcSendParams): Promise<HcSendResult> {
		this.record("send", params);
		return this.sendResult;
	}

	async wait(params: HcWaitParams): Promise<HcWaitResult> {
		this.record("wait", params);
		return waitResult({ terminal: params.terminal });
	}

	async get(name: string) {
		this.record("get", { terminal: name });
		const found = this.terminals.find((candidate) => candidate.address === name);
		if (!found) throw new HcError("not_found", `no terminal "${name}"`);
		return found;
	}

	async list() {
		this.record("list", {});
		return this.terminals;
	}

	async keys(params: { terminal: string; keys: string[] }) {
		this.record("keys", params);
		// 模拟优雅退出：终端自己消失。
		this.terminals = this.terminals.filter((candidate) => candidate.address !== params.terminal);
		return { status: "working", turn: 0 };
	}

	async kill(name: string) {
		this.record("kill", { terminal: name });
		return terminal({ address: name, state: "finished" });
	}

	async label(params: HcLabelParams) {
		this.record("label", params);
		return this.terminals.find((candidate) => candidate.address === params.terminal) ?? terminal({ address: params.terminal });
	}
}

interface FakeCtx {
	cwd: string;
	model: { provider: string; id: string } | undefined;
	thinkingLevel: string | undefined;
	sessionManager: { getSessionName: () => string | undefined; getSessionId: () => string };
	modelRegistry: { getAll: () => { provider: string; id: string; name?: string }[] };
	ui: {
		notify: (message: string, type?: string) => void;
		setEditorText?: (text: string) => void;
	};
	isIdle: () => boolean;
	shutdown: () => void;
}

/**
 * pi 的 `SessionManager.findById` 会顺手建出该 cwd 的会话目录；测试自己收尸，
 * 别在真实 `~/.pi/agent/sessions` 里留一堆临时空目录。目录名规则同 pi。
 */
function removeSessionDir(cwd: string): void {
	const safe = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	rmSync(join(getAgentDir(), "sessions", safe), { recursive: true, force: true });
}

function context(overrides: Partial<FakeCtx> = {}): FakeCtx {
	return {
		cwd: "D:\\repo",
		model: { provider: "p", id: "m" },
		thinkingLevel: "high",
		sessionManager: {
			getSessionName: () => undefined,
			getSessionId: () => "0193a5c4-8f2b-7c3d-9e01-2b3c4d5e6f70",
		},
		modelRegistry: { getAll: () => [{ provider: "p", id: "m", name: "M" }] },
		ui: { notify: () => undefined },
		isIdle: () => true,
		shutdown: () => undefined,
		...overrides,
	};
}

let moduleSeq = 0;

async function setup(
	options: {
		env?: Record<string, string>;
		hc?: FakeHc;
		sessionDir?: string;
		now?: () => number;
		schedule?: (tick: () => void, ms: number) => () => void;
		killGraceMs?: number;
		replyExitGraceMs?: number;
		inboxRetryMs?: number;
		/** 假 pi 的 settings.json 快照（`extensionSetting` 等）。 */
		settings?: FakePi["settings"];
	} = {},
) {
	const { default: extension } = await import(`../extensions/pi-herdr-agent.ts?run=${moduleSeq++}`);
	const pi = createFakePi();
	if (options.settings) Object.assign(pi.settings, options.settings);
	const hc = options.hc ?? new FakeHc();
	extension(pi as never, {
		hc,
		env: {
			HC_TERMINAL_ID: "t4m",
			HC_TERMINAL_SOCKET: "\\\\.\\pipe\\test",
			...options.env,
		} as NodeJS.ProcessEnv,
		sessionDir: options.sessionDir,
		now: options.now,
		schedule: options.schedule,
		killGraceMs: options.killGraceMs,
		replyExitGraceMs: options.replyExitGraceMs,
		inboxRetryMs: options.inboxRetryMs,
	});
	return { pi, hc };
}

function toolResultText(result: ToolCallResult): string {
	return result.content.map((block) => block.text).join("\n");
}

/** 已经发给本地 agent 的 notice 正文，按到达顺序。 */
function noticeBodies(pi: FakePi): string[] {
	return pi.messages
		.map((entry) => parseAgentEnvelope(String(entry.message.content)))
		.filter((envelope) => envelope?.type === "notice")
		.map((envelope) => String(envelope?.body ?? ""));
}

/** 等收件箱的 0ms 排空定时器与重连定时器跑完。 */
async function flush(ms = 10): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 走一次 `agent_ops send`，默认发 ask。 */
async function sendTo(
	pi: FakePi,
	id: string,
	message = "hi",
	type?: "ask" | "send" | "reply",
): Promise<void> {
	await pi.tools
		.get("agent_ops")!
		.execute(
			"call",
			{ action: "send", id, message, ...(type ? { type } : {}) },
			undefined,
			undefined,
			context(),
		);
}

/** `agent_before_settle` 事件的最小形状：只用到 entries。 */
function settleBoundary(entries: unknown[] = []): unknown {
	return { type: "agent_before_settle", entries, continue: false, outcome: "completed", context: {} };
}

/** 带一个言辞未定的子终端：地址 t10、id aaaa、父是自己。 */
function withChild(status: HcTerminal["status"] = { app: "pi", state: "idle" }): HcTerminal[] {
	return [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" }, parent: "t4m", status }),
	];
}

// ─── 工具注册 ───

test("registers nothing outside an hc terminal", async () => {
	const { default: extension } = await import(`../extensions/pi-herdr-agent.ts?run=${moduleSeq++}`);
	const pi = createFakePi();
	extension(pi as never, { hc: new FakeHc(), env: { HC_TERMINAL_SOCKET: "x" } as NodeJS.ProcessEnv });
	assert.equal(pi.tools.size, 0);
});

test("root registers agent and agent_ops; the cap takes away agent only", async () => {
	const root = await setup();
	assert.deepEqual([...root.pi.tools.keys()].sort(), ["agent", "agent_ops"]);

	// 默认五层：深度 3 的曾孙辈还能再开一层，深度 4 只留 agent_ops。
	const deep = await setup({ env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "3" } });
	assert.deepEqual([...deep.pi.tools.keys()].sort(), ["agent", "agent_ops"]);

	const deepest = await setup({ env: { PI_AGENT_ID: "abce", PI_AGENT_DEPTH: "4" } });
	assert.deepEqual([...deepest.pi.tools.keys()], ["agent_ops"]);
});

test("maxDepth caps the tree from settings and from the inherited env", async () => {
	const settings = (maxDepth: number) => ({ extensionSetting: { "pi-herdr-agent": { maxDepth } } });

	// 0 表示连直接子 agent 也不允许。
	const none = await setup({ settings: settings(0) });
	assert.deepEqual([...none.pi.tools.keys()], ["agent_ops"]);

	const child = await setup({
		settings: settings(1),
		env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1" },
	});
	assert.deepEqual([...child.pi.tools.keys()], ["agent_ops"]);

	// env 覆盖本地配置：子树里另写 maxDepth 也涨不过 root 的上限。
	const inherited = await setup({
		settings: settings(6),
		env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1", PI_AGENT_MAX_DEPTH: "1" },
	});
	assert.deepEqual([...inherited.pi.tools.keys()], ["agent_ops"]);
});

test("max depth normalizes settings and env values", async () => {
	assert.equal(normalizeMaxDepth(undefined), 4);
	assert.equal(normalizeMaxDepth("3"), 4);
	assert.equal(normalizeMaxDepth(-2), 4);
	assert.equal(normalizeMaxDepth(Number.NaN), 4);
	assert.equal(normalizeMaxDepth(2.9), 2);
	assert.equal(normalizeMaxDepth(99), 8);

	assert.equal(parseMaxDepth(undefined), undefined);
	assert.equal(parseMaxDepth("  "), undefined);
	assert.equal(parseMaxDepth("abc"), undefined);
	assert.equal(parseMaxDepth("4"), 4);
	assert.equal(parseMaxDepth("99"), 8);
});

test("agent tool exposes destroy_time and no longer the old parameter name", async () => {
	const { pi } = await setup();
	const schema = pi.tools.get("agent")?.parameters as { properties: Record<string, { description?: string }> };
	assert.deepEqual(Object.keys(schema.properties).sort(), [
		"cwd",
		"destroy_time",
		"model",
		"name",
		"prompt",
		"resume",
		"thinking",
	]);
	assert.match(schema.properties.destroy_time.description ?? "", /^Seconds of idleness before the agent process is destroyed/);
	// cwd 不写字段说明：名字已经说明一切，省常驻体积。
	assert.equal(schema.properties.cwd.description, undefined);
});

test("守则挂在 agent_ops 上（深度 2 也有），agent 不再带守则", async () => {
	const { pi } = await setup();
	const agent = pi.tools.get("agent") as unknown as { promptGuidelines?: string[] };
	const job = pi.tools.get("agent_ops") as unknown as { promptGuidelines?: string[] };
	assert.equal(agent.promptGuidelines, undefined);
	assert.deepEqual(job.promptGuidelines, [
		"Never sleep, poll, or wait for an agent you started or messaged. " +
			"Its reply arrives automatically as a message when it finishes.",
	]);
});

// ─── agent 拉起 ───

test("agent launches pi with identity env, labels and the source line", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });

	const result = await pi.tools.get("agent")!.execute(
		"call",
		{ prompt: "do the thing", name: "reviewer", model: "p/m2", thinking: "low" },
		undefined,
		undefined,
		context(),
	);
	const text = toolResultText(result);
	assert.match(text, /^Started agent [0-9a-f]{6} as 'reviewer'\./);

	const run = hc.callsOf("run")[0].params;
	const argv = run.argv as string[];
	const sessionId = argv[argv.indexOf("--session-id") + 1];
	const id = sessionId.slice("pi-".length);
	assert.match(id, /^[0-9a-f]{6}$/);
	assert.deepEqual(run.labels, { "pi.agent": id });
	assert.equal(run.name, "reviewer");
	assert.equal(run.parent, "t4m");
	assert.equal(run.rm, true);
	assert.equal(run.no_notify, true);
	assert.equal(run.wait, true);
	assert.deepEqual(run.env, {
		PI_AGENT_ID: id,
		PI_AGENT_NAME: "reviewer",
		PI_AGENT_PARENT: "t4m",
		PI_AGENT_ROOT: "t4m",
		PI_AGENT_DEPTH: "1",
		PI_AGENT_MAX_DEPTH: "4",
		PI_AGENT_DESTROY_TIME: "180",
	});
	assert.ok(argv.includes("--model") && argv.includes("p/m2"));
	assert.ok(argv.includes("--thinking") && argv.includes("low"));

	const send = hc.callsOf("send")[0].params;
	assert.equal(send.terminal, "t10");
	assert.equal(send.caller, "t4m");
	const envelope = parseAgentEnvelope(String(send.text));
	assert.equal(envelope?.from, "t4m");
	assert.equal(envelope?.type, "ask");
	assert.equal(envelope?.name, undefined); // 根没有注入的名字，会话也未命名
	assert.equal(envelope?.body, "do the thing");
	assert.ok(text.includes(id));
});

test("launched agents inherit the tree's max depth", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc, env: { PI_AGENT_DEPTH: "1", PI_AGENT_MAX_DEPTH: "6" } });

	await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());
	const run = hc.callsOf("run")[0].params;
	assert.equal((run.env as Record<string, string>).PI_AGENT_MAX_DEPTH, "6");
});

test("ask messages carry the note; send and reply messages do not", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" } })];
	const { pi } = await setup({ hc });

	await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());

	const sent = String(hc.callsOf("send")[0].params.text);
	assert.equal(
		sent,
		[
			'<agent_message from="t4m" type="ask">',
			"  <content>",
			"    x",
			"  </content>",
			"  <note>",
			'    Your output is not returned automatically. Use agent_ops send with type="reply" to reply.',
			"  </note>",
			"</agent_message>",
		].join("\n"),
	);

	const reply = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "done", type: "reply" }, undefined, undefined, context());
	assert.match(toolResultText(reply), /^Sent to aaaa/);
	const replyText = String(hc.callsOf("send")[1].params.text);
	assert.ok(!replyText.includes("<note>"));
	assert.equal(parseAgentEnvelope(replyText)?.type, "reply");
});

// ─── hc doc 收件箱 ───

test("inbox doc names fit hc document names and parse only valid messages", () => {
	assert.equal(inboxDocName("5e6f70"), "am.5e6f70");
	assert.equal(inboxDocName(" T4M "), "am.t4m");
	assert.equal(inboxDocName("a/b:c"), "am.a-b-c");
	assert.equal(inboxDocName(""), "am.unknown");
	const long = inboxDocName("A".repeat(80));
	assert.equal(long.length, 32);
	assert.match(long, /^am\.[a-z0-9._-]+$/);

	assert.deepEqual(parseInboxMessages(null), []);
	assert.deepEqual(parseInboxMessages({ messages: [] }), []);
	assert.deepEqual(parseInboxMessages([{ id: "m1", text: "x" }, { id: 2, text: "y" }, null]), [
		{ id: "m1", text: "x" },
	]);
});

test("send writes to the target's inbox doc instead of typing into its terminal", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({
			address: "t10",
			name: "reviewer",
			parent: "t4m",
			labels: { "pi.agent": "aaaa", "pi.agent.inbox": "doc1" },
		}),
	];
	const { pi } = await setup({ hc });

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "hi" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Sent to aaaa \(reviewer\)\.$/);
	assert.equal(hc.callsOf("send").length, 0);

	const doc = hc.docs.get("am.aaaa");
	assert.equal(doc?.version, 1);
	const messages = parseInboxMessages(doc?.value);
	assert.equal(messages.length, 1);
	const envelope = parseAgentEnvelope(messages[0].text);
	assert.equal(envelope?.from, "t4m");
	assert.equal(envelope?.type, "ask");
	assert.equal(envelope?.body, "hi");
	assert.match(messages[0].text, /<note>/);
	assert.deepEqual(hc.callsOf("doc.set")[0].params.version, 0);
});

test("a target without the inbox label stays on the legacy terminal channel", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", name: "old", parent: "t4m", labels: { "pi.agent": "aaaa" } }),
	];
	const { pi } = await setup({ hc });
	await sendTo(pi, "aaaa", "hi");

	assert.equal(hc.callsOf("send").length, 1);
	assert.equal(hc.docs.size, 0);
});

test("an old core without doc methods falls back to terminal.send once and remembers", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({
			address: "t10",
			name: "kid",
			parent: "t4m",
			labels: { "pi.agent": "aaaa", "pi.agent.inbox": "doc1" },
		}),
	];
	let docGets = 0;
	hc.docGet = async () => {
		docGets += 1;
		throw new HcError("method_not_found", "doc.get");
	};
	const { pi } = await setup({ hc });

	await sendTo(pi, "aaaa", "one");
	await sendTo(pi, "aaaa", "two");
	assert.equal(hc.callsOf("send").length, 2);
	assert.equal(docGets, 1, "unsupported doc methods are cached");
});

test("launch delivers the initial ask through the child's inbox doc", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	const { pi } = await setup({ hc });

	const result = await pi.tools
		.get("agent")!
		.execute("call", { prompt: "do the thing" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Started agent /);
	const run = hc.callsOf("run")[0].params;
	const argv = run.argv as string[];
	const id = String(argv[argv.indexOf("--session-id") + 1]).slice("pi-".length);
	assert.equal(hc.callsOf("send").length, 0);
	const messages = parseInboxMessages(hc.docs.get(inboxDocName(id))?.value);
	assert.equal(messages.length, 1);
	const envelope = parseAgentEnvelope(messages[0].text);
	assert.equal(envelope?.from, "t4m");
	assert.equal(envelope?.type, "ask");
	assert.equal(envelope?.body, "do the thing");
});

test("session_start subscribes to the inbox doc, advertises the label and drains pending messages", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	const oldText = formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "queued" });
	hc.docs.set("am.cccc", { value: [{ id: "m0", text: oldText }], version: 1 });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush();

	assert.ok(hc.watchers.some((watcher) => watcher.params.docs?.includes("am.cccc")));
	assert.deepEqual(hc.callsOf("label")[0]?.params, {
		terminal: "t4m",
		labels: { "pi.agent.inbox": "doc1" },
	});
	assert.equal(pi.messages.length, 1);
	assert.equal(String(pi.messages[0].message.content), oldText);
	assert.deepEqual(pi.messages[0].options, { deliverAs: "steer", triggerTurn: true });
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 2 });

	// 消息投进上下文后才记 ask 账，收工前会催回信。
	const boundary = (await pi.emit("agent_before_settle", settleBoundary(), context())) as {
		entries: { content: string }[];
		continue?: boolean;
	};
	assert.equal(boundary.continue, true);
	assert.match(boundary.entries[0].content, /asker \(aaaa\)/);
});

test("a live doc event delivers into pi without touching terminal input", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush();

	const text = formatAgentEnvelope({ from: "aaaa", name: "asker", type: "reply", body: "done" });
	await hc.docSet!("am.cccc", [{ id: "m1", text }], 0);
	await flush();

	assert.equal(pi.messages.length, 1);
	assert.equal(String(pi.messages[0].message.content), text);
	assert.deepEqual(pi.messages[0].options, { deliverAs: "steer", triggerTurn: true });
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 2 });
});

test("an inbox drain that loses the CAS race retries and delivers each message once", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	const textA = formatAgentEnvelope({ from: "aaaa", type: "ask", body: "A" });
	const textB = formatAgentEnvelope({ from: "aaaa", type: "ask", body: "B" });
	hc.docs.set("am.cccc", { value: [{ id: "m1", text: textA }], version: 1 });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	const originalSet = hc.docSet!.bind(hc);
	let raced = false;
	hc.docSet = async (name, value, version) => {
		if (!raced && name === "am.cccc" && value === null && version === 1) {
			raced = true;
			hc.docs.set(name, {
				value: [
					{ id: "m1", text: textA },
					{ id: "m2", text: textB },
				],
				version: 2,
			});
			throw new HcError("conflict", "version conflict");
		}
		return originalSet(name, value, version);
	};

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(20);

	assert.equal(raced, true);
	assert.deepEqual(
		pi.messages.map((entry) => parseAgentEnvelope(String(entry.message.content))?.body.trim()),
		["A", "B"],
	);
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 3 });
});

test("a lost inbox subscription reconnects and drains messages queued while offline", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	const { pi } = await setup({
		hc,
		env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" },
		inboxRetryMs: 10,
	});
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush();

	const first = hc.watchers.find((watcher) => watcher.params.docs?.includes("am.cccc"));
	assert.ok(first);
	first.closed = true;
	first.onMessage({ kind: "lost", reason: "dropped" });

	const text = formatAgentEnvelope({ from: "aaaa", type: "send", body: "while offline" });
	await hc.docSet!("am.cccc", [{ id: "m1", text }], 0);
	await flush(40);

	const second = hc.watchers.filter((watcher) => watcher.params.docs?.includes("am.cccc")).at(-1);
	assert.ok(second);
	assert.notEqual(second, first);
	assert.equal(second.closed, false);
	assert.equal(pi.messages.length, 1);
	assert.equal(String(pi.messages[0].message.content), text);
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 2 });
});

test("a new root session resubscribes to the new inbox doc", async () => {
	const hc = new FakeHc({ events: true, docs: true });
	hc.terminals = [terminal({ address: "t4m", labels: {}, title: "π - repo", cwd: "D:\\repo" })];
	const { pi } = await setup({ hc });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const first = hc.watchers.find((watcher) => watcher.params.docs?.includes("am.5e6f70"));
	assert.ok(first);

	await pi.emit(
		"session_start",
		{ type: "session_start", reason: "new" },
		context({
			sessionManager: {
				getSessionName: () => undefined,
				getSessionId: () => "0193a5c4-8f2b-7c3d-9e01-000000000001",
			},
		}),
	);

	assert.equal(first.closed, true);
	const second = hc.watchers.find((watcher) => watcher.params.docs?.includes("am.000001"));
	assert.ok(second);
	assert.equal(second.closed, false);
});

test("agent messages render as a card, collapsed when long", async () => {
	const { pi } = await setup();
	const renderer = pi.messageRenderers.get("pi-herdr-agent");
	assert.ok(renderer);

	const theme = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const render = (expanded: boolean): string[] => {
		const body = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");
		const box = renderer!(
			{
				customType: "pi-herdr-agent",
				content: "<xml/>",
				display: true,
				details: { from: "aaaa", name: "kid", type: "reply", body },
			},
			{ expanded, outputPad: 0, keyHint: (_id: string, description: string) => `ctrl+o ${description}` },
			theme,
		);
		assert.ok(box);
		return box.render(80).map((line) => line.trim());
	};

	const collapsed = render(false);
	assert.ok(collapsed.some((line) => line.includes("agent_message")));
	assert.ok(collapsed.some((line) => line.includes("kid (aaaa) · reply")));
	assert.equal(collapsed.filter((line) => /^line \d+$/.test(line)).length, 4);
	assert.ok(collapsed.some((line) => line.includes("4 more lines")));

	const expanded = render(true);
	assert.equal(expanded.filter((line) => /^line \d+$/.test(line)).length, 8);
	assert.ok(!expanded.some((line) => line.includes("more lines")));
});

test("reply reminder renders in the transcript", async () => {
	const { pi } = await setup();
	const renderer = pi.messageRenderers.get("agent-reply-reminder");
	assert.ok(renderer);

	const painted: string[] = [];
	const theme = {
		fg: (token: string, text: string) => {
			painted.push(`${token}:${text}`);
			return text;
		},
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const card = renderer!(
		{
			customType: "agent-reply-reminder",
			content: "You still owe a reply to asker (aaaa). Use agent_ops send with type=\"reply\" now.",
			display: true,
		},
		{ expanded: false, outputPad: 0, keyHint: () => "" },
		theme,
	);
	assert.ok(card);
	const lines = card.render(80).map((line) => line.trim());
	assert.ok(lines.some((line) => line.includes("agent_message")));
	assert.ok(lines.some((line) => line.includes("asker (aaaa)")));
	// 与 agent_message 卡片同一个标签（同字同色），头行的状态短语也不用更暗的 dim。
	assert.ok(painted.includes("toolTitle:agent_message"));
	assert.ok(painted.includes("muted:↻ still owes a reply"));
	assert.ok(!painted.some((entry) => entry.startsWith("dim:")));
	assert.ok(!painted.some((entry) => entry.includes("reply_reminder")));
});

test("agent message card expands on left click, and ctrl+o overrides it", async () => {
	const { pi } = await setup();
	const renderer = pi.messageRenderers.get("pi-herdr-agent");
	assert.ok(renderer);

	const theme = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const body = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");
	// 同一张卡片：状态按 message 对象存，复用对象才能验证重建后还在。
	const message = {
		customType: "pi-herdr-agent",
		content: "<xml/>",
		display: true,
		details: { from: "aaaa", name: "kid", type: "reply", body },
	};
	const options = (expanded: boolean) => ({
		expanded,
		outputPad: 0,
		keyHint: (_id: string, description: string) => `ctrl+o ${description}`,
	});
	const render = (expanded: boolean) => {
		const card = renderer!(message, options(expanded), theme);
		assert.ok(card);
		return card;
	};
	const bodyLines = (card: Component) =>
		card.render(80).filter((line) => /^line \d+$/.test(line.trim())).length;
	const click = (card: Component, type: "press" | "click" = "click", button: "left" | "right" = "left") =>
		card.handleMouse!({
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

	const card = render(false);
	assert.equal(bodyLines(card), 4);
	click(card, "press");
	assert.equal(bodyLines(card), 4);
	click(card);
	assert.equal(bodyLines(card), 8);
	click(card);
	assert.equal(bodyLines(card), 4);

	// 点击只翻自己；没有 ctrl+o 时重建（主题切换 / outputPad）不丢状态。
	click(render(false));
	assert.equal(bodyLines(render(false)), 8);
	assert.equal(bodyLines(render(true)), 8);
	assert.equal(bodyLines(render(false)), 4);
});

test("agent_ops send renders the message under a bold header, collapsed when long", async () => {
	const { pi } = await setup();
	const tool = pi.tools.get("agent_ops")!;
	assert.ok(tool.renderCall);

	const theme = { fg: (_token: string, text: string) => text, bold: (text: string) => text };
	const body = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`).join("\n");
	const render = (args: Record<string, unknown>, expanded: boolean): string[] =>
		tool
			.renderCall!(args, theme, { expanded, keyHint: (_id: string, description: string) => `ctrl+o ${description}` })
			.render(80)
			.map((line) => line.trim());

	const collapsed = render({ action: "send", id: "aaaa", message: body }, false);
	assert.equal(collapsed[0], "agent_ops send aaaa");
	assert.equal(collapsed.filter((line) => /^line \d+$/.test(line)).length, 3);
	assert.ok(collapsed.some((line) => line.includes("3 more lines")));

	const expanded = render({ action: "send", id: "aaaa", message: body }, true);
	assert.equal(expanded.filter((line) => /^line \d+$/.test(line)).length, 6);
	assert.deepEqual(render({ action: "list" }, false), ["agent_ops list"]);
});

test("launch row shows the name and the result line adds the id", async () => {
	const { pi } = await setup();
	const tool = pi.tools.get("agent")!;
	const theme = { fg: (_token: string, text: string) => text, bold: (text: string) => text };
	const context = { expanded: false, keyHint: (_id: string, description: string) => `ctrl+o ${description}` };

	const call = tool
		.renderCall!({ prompt: "Fix it", name: "reviewer" }, theme, context)
		.render(80)
		.map((line) => line.trim());
	assert.equal(call[0], "agent reviewer");
	assert.ok(call.includes("Fix it"));

	const result = tool
		.renderResult!(
			{
				content: [{ type: "text", text: "Started agent 7f3a as 'reviewer'." }],
				details: { action: "start", id: "7f3a", name: "reviewer" },
			},
			{ expanded: false, isPartial: false },
			theme,
			context,
		)
		.render(80)
		.map((line) => line.trim());
	assert.deepEqual(result, ["reviewer (7f3a) · started"]);
});

test("agent_ops header uses the cached display name", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" }, parent: "t4m" })];
	const { pi } = await setup({ hc });

	// list 会刷新 id → name 缓存，之后 send 的头部就能带上名字。
	await pi.tools.get("agent_ops")!.execute("call", { action: "list" }, undefined, undefined, context());

	const theme = { fg: (_token: string, text: string) => text, bold: (text: string) => text };
	const context2 = { expanded: false, keyHint: (_id: string, description: string) => `ctrl+o ${description}` };
	const lines = pi
		.tools.get("agent_ops")!
		.renderCall!({ action: "send", id: "aaaa", message: "hi" }, theme, context2)
		.render(80)
		.map((line) => line.trim());
	assert.equal(lines[0], "agent_ops send kid (aaaa)");
});

test("agent defaults model and thinking to the caller's", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });
	await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());
	const argv = hc.callsOf("run")[0].params.argv as string[];
	assert.ok(argv.includes("--model") && argv.includes("p/m"));
	assert.ok(argv.includes("--thinking") && argv.includes("high"));
});

test("agent rejects an invalid name before starting anything", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });
	const result = await pi.tools
		.get("agent")!
		.execute("call", { prompt: "x", name: "代码审查" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Error: invalid name/);
	assert.equal(hc.callsOf("run").length, 0);
});

test("agent surfaces a taken name", async () => {
	const hc = new FakeHc();
	hc.run = async () => {
		throw new HcError("name_taken", "name_taken");
	};
	const { pi } = await setup({ hc });
	const result = await pi.tools.get("agent")!.execute("call", { prompt: "x", name: "dup" }, undefined, undefined, context());
	assert.match(toolResultText(result), /name 'dup' is already used by a running agent/);
});

test("agent reports why pi never became ready", async () => {
	const hc = new FakeHc();
	hc.runResult = { ...terminal({ address: "t10", state: "finished" }), output: "boom: bad flag", wait: waitResult({ reason: "exit", status: null }) };
	const { pi } = await setup({ hc });
	const result = await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());
	assert.match(toolResultText(result), /pi exited before it was ready: boom: bad flag/);
	assert.equal(hc.callsOf("kill").length, 1);
});

test("agent creates a missing cwd and launches there", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-herdr-agent-cwd-"));
	const target = join(dir, "nested", "deeper");
	try {
		const hc = new FakeHc();
		const { pi } = await setup({ hc });
		const result = await pi.tools
			.get("agent")!
			.execute("call", { prompt: "x", cwd: target }, undefined, undefined, context());
		assert.match(toolResultText(result), /^Started agent/);
		assert.equal(hc.callsOf("run")[0].params.cwd, target);
		assert.ok(statSync(target).isDirectory());
	} finally {
		removeSessionDir(target);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("agent resolves a relative cwd against the caller's and defaults to it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-herdr-agent-cwd-"));
	const sub = join(dir, "sub");
	try {
		const hc = new FakeHc();
		const { pi } = await setup({ hc });
		const tool = pi.tools.get("agent")!;

		await tool.execute("call", { prompt: "x", cwd: "sub" }, undefined, undefined, context({ cwd: dir }));
		await tool.execute("call", { prompt: "x" }, undefined, undefined, context({ cwd: dir }));

		assert.deepEqual(
			hc.callsOf("run").map((call) => call.params.cwd),
			[sub, dir],
		);
	} finally {
		removeSessionDir(sub);
		removeSessionDir(dir);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("resume refuses a cwd instead of silently starting an empty session", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });
	const result = await pi.tools
		.get("agent")!
		.execute("call", { prompt: "x", resume: "aaaa", cwd: "sub" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Error: cannot resume agent 'aaaa' into a different working directory\.$/);
	assert.equal(hc.callsOf("run").length, 0);
});

// ─── agent_ops ───

test("list shows relations, depth and orphans across the session", async () => {
	const root = terminal({ address: "t4m", name: "root", labels: {} });
	const child = terminal({ address: "t10", name: "reviewer", parent: "t4m", labels: { "pi.agent": "aaaa" } });
	const sibling = terminal({ address: "t11", name: "helper", parent: "t4m", labels: { "pi.agent": "bbbb" } });
	const grandchild = terminal({ address: "t12", name: "deep", parent: "t10", labels: { "pi.agent": "cccc" } });
	const orphan = terminal({ address: "t13", name: "lost", parent: "t99", labels: { "pi.agent": "dddd" } });

	const rows = buildRows([root, child, sibling, grandchild, orphan], "aaaa", "t10");
	const byId = new Map(rows.map((row) => [row.id, row]));
	assert.equal(byId.get("t4m")?.relation, "parent");
	assert.equal(byId.get("aaaa")?.relation, "self");
	assert.equal(byId.get("bbbb")?.relation, "sibling");
	assert.equal(byId.get("cccc")?.relation, "child");
	assert.equal(byId.get("t4m")?.depth, 0);
	assert.equal(byId.get("aaaa")?.depth, 1);
	assert.equal(byId.get("cccc")?.depth, 2);
	assert.equal(byId.get("dddd")?.orphan, true);

	const table = formatRows(rows);
	assert.match(table, /^id\s+name\s+relation/);
	assert.ok(!table.includes("cwd"));
	assert.match(table, /dddd\s+lost\s+other\s+idle \(orphan\)/);
});

test("send never checks the target's status", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t10", name: "reviewer", labels: { "pi.agent": "aaaa" }, status: { app: "pi", state: "working" } }),
	];
	const { pi } = await setup({ hc });

	const busy = await pi.tools.get("agent_ops")!.execute("call", { action: "send", id: "aaaa", message: "hi" }, undefined, undefined, context());
	assert.match(toolResultText(busy), /^Sent to aaaa \(reviewer\)\.$/);
	assert.equal(hc.callsOf("send").length, 1);

	const send = hc.callsOf("send")[0].params;
	assert.equal(send.terminal, "t10");
	assert.equal(send.if, undefined); // 不再带状态前置条件
	const envelope = parseAgentEnvelope(String(send.text));
	assert.equal(envelope?.body, "hi");
	assert.equal(envelope?.type, "ask"); // 没给 type：按 ask
	assert.match(String(send.text), /<note>/);
});

test("kill only reaches descendants, and asks first before killing", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t20", labels: { "pi.agent": "eeee" }, parent: null }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, killGraceMs: 20 });

	const stranger = await pi.tools.get("agent_ops")!.execute("call", { action: "kill", id: "eeee" }, undefined, undefined, context());
	assert.match(toolResultText(stranger), /not your descendant/);
	assert.equal(hc.callsOf("keys").length, 0);
	assert.equal(hc.callsOf("kill").length, 0);

	// 正常路径：先发 ctrl+d 请它自己退出，对方退出后不再硬杀。
	const own = await pi.tools.get("agent_ops")!.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.match(toolResultText(own), /^Killed agent aaaa/);
	assert.equal(hc.callsOf("keys")[0].params.terminal, "t10");
	assert.deepEqual(hc.callsOf("keys")[0].params.keys, ["ctrl+d"]);
	assert.equal(hc.callsOf("kill").length, 0);
});

test("kill falls back to a hard kill when the agent does not quit in time", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" })];
	// 按键无效：终端一直活着。
	hc.keys = async (params: { terminal: string; keys: string[] }) => {
		hc.record("keys", params);
		return { status: "working", turn: 0 };
	};
	const { pi } = await setup({ hc, killGraceMs: 1 });

	const result = await pi.tools.get("agent_ops")!.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Killed agent aaaa/);
	assert.equal(hc.callsOf("keys").length, 2); // 中止一下 + 退出一下
	assert.equal(hc.callsOf("kill")[0].params.terminal, "t10");
});

test("kill reports success when the terminal is already gone", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" })];
	hc.keys = async () => {
		throw new HcError("not_found", "t10 was removed");
	};
	hc.kill = async () => {
		throw new HcError("not_found", "t10 was removed");
	};
	const { pi } = await setup({ hc, killGraceMs: 1 });
	const result = await pi.tools.get("agent_ops")!.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Killed agent aaaa/);
});

test("list hides anything outside self, parent, children and siblings", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", name: "root", labels: {} }),
		terminal({ address: "t10", name: "me", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
		terminal({ address: "t11", name: "sib", labels: { "pi.agent": "bbbb" }, parent: "t4m" }),
		terminal({ address: "t12", name: "kid", labels: { "pi.agent": "cccc" }, parent: "t10" }),
		terminal({ address: "t13", name: "grandkid", labels: { "pi.agent": "dddd" }, parent: "t12" }),
		terminal({ address: "t20", name: "stranger", labels: { "pi.agent": "eeee" }, parent: null }),
	];
	const { pi } = await setup({
		hc,
		env: { HC_TERMINAL_ID: "t10", PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1" },
	});

	const result = await pi.tools.get("agent_ops")!.execute("call", { action: "list" }, undefined, undefined, context());
	const rows = result.details.agents as AgentRow[];
	assert.deepEqual(rows.map((row) => row.id).sort(), ["aaaa", "bbbb", "cccc", "t4m"]);
	// 孙辈与别的树都不可见。
	assert.ok(!rows.some((row) => row.id === "dddd" || row.id === "eeee"));
});

test("every inbound agent message is passed through, busy or idle", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t7", labels: { "pi.agent": "aaaa" } }),
		terminal({ address: "t8", labels: { "pi.agent": "bbbb" } }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	// 空闲：原文被吞掉，转成自定义消息（triggerTurn 起一轮）。
	const first = formatAgentEnvelope({ from: "aaaa", type: "send", body: "note A" });
	assert.deepEqual(await pi.emit("input", { type: "input", text: first }), { action: "handled" });
	assert.equal(pi.messages.length, 1);
	assert.equal(pi.messages[0].message.content, first);
	assert.deepEqual(pi.messages[0].options, { deliverAs: "steer", triggerTurn: true });
	await pi.emit("agent_start");

	// 忙时同样转成自定义消息：插不插队交给 pi。
	const more = formatAgentEnvelope({ from: "bbbb", type: "reply", body: "task B" });
	assert.deepEqual(
		await pi.emit("input", { type: "input", text: more, streamingBehavior: "steer" }),
		{ action: "handled" },
	);
	assert.equal(pi.messages.length, 2);
	assert.equal(pi.messages[1].message.content, more);

	// 收工：扩展一条消息也不发，也不自己起下一轮。
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	assert.equal(hc.callsOf("send").length, 0);
	assert.deepEqual(pi.userMessages, []);
});

test("a draft submitted together with an agent reply is restored, not sent", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });
	const editor: string[] = [];
	const ctx = context({
		ui: { notify: () => undefined, setEditorText: (text) => editor.push(text) },
	});

	const draft = "my unfinished draft";
	const reply = formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" });
	// hc 的 terminal.send 等满草稿时间后，把消息套在 <hc from> 里接到草稿后面。
	const wire = `<hc from="t10">${reply}</hc>`;
	const result = await pi.emit("input", { type: "input", text: `${draft}${wire}` }, ctx);

	assert.deepEqual(result, { action: "handled" });
	assert.deepEqual(editor, [draft], "the draft goes back into the editor");
	assert.equal(pi.messages.length, 1);
	const shown = String(pi.messages[0].message.content);
	assert.equal(parseAgentEnvelope(shown)?.type, "reply");
	assert.equal(parseAgentEnvelope(shown)?.body, "done");
	assert.ok(!shown.includes(draft), "the draft is not sent as part of the agent message");
	assert.ok(!shown.includes("<hc from"), "the transport wrapper is stripped");
});

test("a message arriving while the previous round is settling is still passed through", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t7", labels: { "pi.agent": "aaaa" } }),
		terminal({ address: "t8", labels: { "pi.agent": "bbbb" } }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", { type: "input", text: formatAgentEnvelope({ from: "aaaa", type: "send", body: "note A" }) });
	await pi.emit("agent_start");

	const settled = pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	const arrivingText = formatAgentEnvelope({ from: "bbbb", type: "send", body: "note B" });
	const arriving = await pi.emit("input", { type: "input", text: arrivingText });
	assert.deepEqual(arriving, { action: "handled" });

	await settled;
	assert.equal(hc.callsOf("send").length, 0);
	assert.deepEqual(pi.userMessages, []);
});

test("a send without a debt never messages anyone on settle", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t7", labels: { "pi.agent": "aaaa" } })];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", { type: "input", text: formatAgentEnvelope({ from: "aaaa", type: "send", body: "q" }) });
	await pi.emit("agent_start");
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	await pi.emit("input", { type: "input", text: formatAgentEnvelope({ from: "aaaa", type: "send", body: "q2" }) });
	await pi.emit("agent_start");
	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, context());
	assert.equal(hc.callsOf("send").length, 0);

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "the answer" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Sent to aaaa/);

	assert.equal(hc.callsOf("send").length, 1);
	const send = hc.callsOf("send")[0].params;
	assert.equal(send.terminal, "t7");
	const envelope = parseAgentEnvelope(String(send.text));
	assert.equal(envelope?.from, "abcd");
	assert.equal(envelope?.body, "the answer");
});

test("an ask is reported when the target exits without replying", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));

	assert.deepEqual(noticeBodies(pi), ["It exited without replying."]);
});

test("send does not wait for a reply", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa", "hi", "send");
	await new Promise((resolve) => setImmediate(resolve));

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), []);
});

test("a reply cancels the exit notice", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }),
	});

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), []);
});

test("a notice from the target clears the pending ask", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "kid", type: "notice", body: "I stopped without replying." }),
	});

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), ["I stopped without replying."]);
});

test("an ask from the target does not clear my pending ask", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	// 对方发来的是新活，不是对我那条 ask 的回答：账不销。
	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "kid", type: "ask", body: "another job" }),
	});

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), ["It exited without replying."]);
});

test("one reply clears every ask sent to the target", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });

	await sendTo(pi, "aaaa");
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	// 对方常把几条 ask 合成一条结论回：一条 reply 就把账销干净。
	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }),
	});

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), []);
});

test("A leaves idle and done to B: no stop notice on settle", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	hc.emit("status", "t10", { status: { app: "pi", state: "working" } });
	hc.emit("status", "t10", { status: { app: "pi", state: "idle" } });
	hc.emit("status", "t10", { status: { app: "pi", state: "working" } });
	hc.emit("status", "t10", { status: { app: "pi", state: "done" } });
	assert.deepEqual(noticeBodies(pi), []);
});

test("with events, a blocked child names what it is waiting for", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	hc.emit("status", "t10", { status: { app: "pi", state: "working" } });
	hc.emit("status", "t10", { status: { app: "pi", state: "blocked", kind: "permission" } });
	// 同一笔账只报一次：第二次阻挡事件不再发。
	hc.emit("status", "t10", { status: { app: "pi", state: "blocked", kind: "" } });
	assert.deepEqual(noticeBodies(pi), ["It is blocked (permission) and has not replied."]);
});

test("with events, an error is reported with the first line of its message", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	hc.emit("status", "t10", {
		status: { app: "pi", state: "error", msg: "413 Request Entity Too Large.\nbody: too long" },
	});
	assert.deepEqual(noticeBodies(pi), ["It hit an error: 413 Request Entity Too Large and has not replied."]);
});

test("a blocked notice clears only the target it names", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
		terminal({ address: "t11", name: "other", labels: { "pi.agent": "bbbb" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await sendTo(pi, "bbbb");
	await new Promise((resolve) => setImmediate(resolve));

	hc.emit("status", "t10", { status: { app: "pi", state: "blocked", kind: "permission" } });
	assert.deepEqual(noticeBodies(pi), ["It is blocked (permission) and has not replied."]);

	// 报的是 aaaa，销的也只能是 aaaa 的账；bbbb 退出仍要报。
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t11", labels: { "pi.agent": "bbbb" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t11");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), [
		"It is blocked (permission) and has not replied.",
		"It exited without replying.",
	]);
});

test("a blocked notice is not repeated when the target exits afterwards", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	hc.emit("status", "t10", { status: { app: "pi", state: "blocked", kind: "permission" } });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));

	assert.deepEqual(noticeBodies(pi), ["It is blocked (permission) and has not replied."]);
});

test("a notice that cannot be delivered keeps the ledger until the next event", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	const deliver = pi.sendMessage.bind(pi);
	let failures = 1;
	pi.sendMessage = (message: any, options?: unknown) => {
		if (parseAgentEnvelope(String(message.content))?.type === "notice" && failures > 0) {
			failures -= 1;
			throw new Error("delivery failed");
		}
		deliver(message, options);
	};

	hc.emit("status", "t10", { status: { app: "pi", state: "blocked", kind: "permission" } });
	assert.deepEqual(noticeBodies(pi), [], "没发出去就不算报过");

	// 下一次事件（退出）重试；不靠定时器。
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m", state: "finished" }),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), ["It exited without replying."]);
});

test("without events, an ask is never reported: no polling", async () => {
	const hc = new FakeHc();
	hc.terminals = withChild();
	const scheduler = manualSchedule();
	const { pi } = await setup({ hc, schedule: scheduler.schedule });
	await sendTo(pi, "aaaa");

	assert.equal(scheduler.ticks.length, 0, "台账不排定时器");
	assert.deepEqual(noticeBodies(pi), []);
});

test("killing an awaited target on purpose is not reported", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = withChild();
	const { pi } = await setup({ hc, killGraceMs: 20 });
	await sendTo(pi, "aaaa");

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Killed agent aaaa/);

	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(noticeBodies(pi), []);
});

test("an inbound ask forces one reply turn, then gives up with a notice", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }),
	});

	const boundary = (await pi.emit("agent_before_settle", settleBoundary(), context())) as {
		entries: { type: string; content: string; display?: boolean }[];
		continue?: boolean;
	};
	assert.equal(boundary.continue, true);
	assert.equal(boundary.entries.length, 1);
	assert.equal(boundary.entries[0].type, "custom_message");
	assert.equal(boundary.entries[0].display, true, "提醒要进 TUI");
	assert.match(boundary.entries[0].content, /asker \(aaaa\)/);

	// 第二次 settle：不再续轮。
	assert.equal(await pi.emit("agent_before_settle", settleBoundary(), context()), undefined);

	const shown = pi.messages.length;
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	const sends = hc.callsOf("send");
	assert.equal(sends.length, 1);
	const envelope = parseAgentEnvelope(String(sends[0].params.text));
	assert.equal(envelope?.type, "notice");
	assert.equal(envelope?.from, "cccc");
	assert.equal(envelope?.body, "I stopped without replying.");
	assert.equal(pi.messages.length, shown, "give-up notice does not enter the local context");
});

test("replying clears the inbound ask before settling", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }),
	});
	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "done", type: "reply" }, undefined, undefined, context());

	assert.equal(await pi.emit("agent_before_settle", settleBoundary(), context()), undefined);
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());

	const sends = hc.callsOf("send");
	assert.equal(sends.length, 1, "only the reply, no give-up notice");
	assert.equal(parseAgentEnvelope(String(sends[0].params.text))?.type, "reply");
});

test("an inbound send creates no debt", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "asker", type: "send", body: "just so you know" }),
	});
	assert.equal(await pi.emit("agent_before_settle", settleBoundary(), context()), undefined);
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	assert.equal(hc.callsOf("send").length, 0);
});

test("an aborted settle still gives up with a notice", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }),
	});

	// aborted 的 run 不会跑 agent_before_settle，直接 settle。
	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, context());
	const sends = hc.callsOf("send");
	assert.equal(sends.length, 1);
	assert.equal(parseAgentEnvelope(String(sends[0].params.text))?.type, "notice");
});


test("only quit tears down direct children", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
		terminal({ address: "t11", labels: { "pi.agent": "bbbb" }, parent: "t10" }),
	];
	const { pi } = await setup({ hc });

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" });
	assert.equal(hc.callsOf("kill").length, 0);

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
	assert.deepEqual(hc.callsOf("kill").map((call) => call.params.terminal), ["t10"]);
});

// ─── 事件订阅（framed） ───

test("with events, a quiet child counts down without polling the terminal list", async () => {
	const hc = new FakeHc({ events: true });
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	assert.equal(hc.callsOf("list").length, 0);
	assert.deepEqual(
		hc.callsOf("subscribe").map((call) => call.params),
		[{ children_of: "t4m" }],
	);

	clock.value = 180_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, [180_000]);
	assert.equal(hc.callsOf("list").length, 0);
});

test("with events, a child's finished event starts the idle countdown", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [terminal({ address: "t20", parent: "t4m", labels: { "pi.agent": "eeee" } })];
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	clock.value = 100_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	// 子终端退出：事件把它从 liveChildren 里去掉，倒计时从这一刻起算。
	hc.terminals = [
		terminal({ address: "t20", parent: "t4m", state: "finished", labels: { "pi.agent": "eeee" } }),
	];
	hc.emit("finished", "t20");
	clock.value = 130_000;
	await tickOnce(scheduler.ticks[0]);
	clock.value = 310_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, [310_000]);
	assert.equal(hc.callsOf("list").length, 0);
});

test("with events, an exited ask is reported without polling", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const scheduler = manualSchedule();
	const { pi } = await setup({ hc, schedule: scheduler.schedule, replyExitGraceMs: 0 });

	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "hi" }, undefined, undefined, context());
	await new Promise((resolve) => setImmediate(resolve));

	const lists = hc.callsOf("list").length;
	assert.equal(scheduler.ticks.length - scheduler.cancels, 0, "no fallback poll is armed");

	// 子终端退出：children watch 推一条 finished，核完账补通知。
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({
			address: "t10",
			name: "kid",
			labels: { "pi.agent": "aaaa" },
			parent: "t4m",
			state: "finished",
		}),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));

	const notices = pi.messages.filter(
		(entry) => parseAgentEnvelope(String(entry.message.content))?.type === "notice",
	);
	assert.equal(notices.length, 1);
	assert.equal(hc.callsOf("list").length, lists + 1, "one verification, not a poll loop");
});

test("with events, a reply closes the pending watch and cancels the death notice", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", name: "kid", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, replyExitGraceMs: 0 });

	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "hi" }, undefined, undefined, context());
	await new Promise((resolve) => setImmediate(resolve));

	await pi.emit("input", {
		type: "input",
		text: formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }),
	});

	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({
			address: "t10",
			name: "kid",
			labels: { "pi.agent": "aaaa" },
			parent: "t4m",
			state: "finished",
		}),
	];
	hc.emit("finished", "t10");
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));

	const notices = pi.messages.filter(
		(entry) => parseAgentEnvelope(String(entry.message.content))?.type === "notice",
	);
	assert.equal(notices.length, 0);
});

test("with events, kill waits for the exit event instead of polling terminal.get", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc });

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.ok(toolResultText(result).length > 0);
	assert.equal(hc.callsOf("keys").length, 1);
	assert.equal(hc.callsOf("kill").length, 0);
	assert.equal(hc.callsOf("get").length, 0);
});

test("a target already missing at subscribe time still resolves the stop wait", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	// 目标在 keys 之后、订阅之前就被 core 移除了：events.subscribe 回 not_found。
	hc.subscribe = async () => {
		throw new HcError("not_found", "gone");
	};
	const { pi } = await setup({ hc });

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.ok(toolResultText(result).length > 0);
	assert.equal(hc.callsOf("keys").length, 1);
	assert.equal(hc.callsOf("kill").length, 0);
	assert.equal(hc.callsOf("get").length, 0);
});

test("without event support, kill falls back to polling", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	hc.subscribe = async () => {
		throw new HcError("unsupported", "no events here");
	};
	const { pi } = await setup({ hc });

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "kill", id: "aaaa" }, undefined, undefined, context());
	assert.ok(toolResultText(result).length > 0);
	assert.equal(hc.callsOf("keys").length, 1);
	assert.equal(hc.callsOf("kill").length, 0);
	assert.equal(hc.callsOf("get").length, 1, "the old get-poll path is still there");
});

// ─── 空闲销毁 ───

/** 手动调度器：把扩展注册的每一拍收起来，由测试决定何时走一拍。 */
function manualSchedule() {
	const ticks: (() => void)[] = [];
	let cancels = 0;
	return {
		ticks,
		get cancels() {
			return cancels;
		},
		schedule: (tick: () => void): (() => void) => {
			ticks.push(tick);
			return () => {
				cancels += 1;
			};
		},
	};
}

/** 走一拍并等它内部的异步探测跑完。 */
async function tickOnce(tick: (() => void) | undefined): Promise<void> {
	tick?.();
	await new Promise((resolve) => setImmediate(resolve));
}

function childEnv(destroyTime: string): Record<string, string> {
	return { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1", PI_AGENT_DESTROY_TIME: destroyTime };
}

test("a quiet child shuts itself down after destroy_time", async () => {
	const hc = new FakeHc();
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	assert.equal(scheduler.ticks.length, 1);

	clock.value = 179_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	clock.value = 180_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, [180_000]);
	assert.equal(scheduler.cancels, 1);
});

test("the countdown only starts once no live child terminal is left", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t20", parent: "t4m", labels: { "pi.agent": "eeee" } })];
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	clock.value = 100_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	// 子 agent 已销毁（finished 不再算活的子终端）：安静从这一刻起算。
	hc.terminals = [terminal({ address: "t20", parent: "t4m", state: "finished", labels: { "pi.agent": "eeee" } })];
	clock.value = 130_000;
	await tickOnce(scheduler.ticks[0]);
	clock.value = 309_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	clock.value = 310_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, [310_000]);
});

test("background activity from other extensions pauses the countdown", async () => {
	const hc = new FakeHc();
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	clock.value = 200_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	// 忙的一直不算；从「忙」回到「安静」的那一刻才起算。
	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 0, services: 0 });
	clock.value = 230_000;
	await tickOnce(scheduler.ticks[0]);
	clock.value = 409_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);

	clock.value = 410_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, [410_000]);
});

test("new input cancels the pending countdown", async () => {
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	await pi.emit("input", { type: "input", text: "keep working" });
	assert.equal(scheduler.cancels, 1);

	// 陈旧的一拍即使被调到，也不能再生效。
	clock.value = 1_000_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);
});

test("destroy_time 0 and a missing env disable the countdown", async () => {
	const scheduler = manualSchedule();
	const zero = await setup({ env: childEnv("0"), now: () => 0, schedule: scheduler.schedule });
	await zero.pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());

	const root = await setup({ now: () => 0, schedule: scheduler.schedule });
	await root.pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());

	assert.equal(scheduler.ticks.length, 0);
});

test("an unreadable terminal list keeps the agent alive", async () => {
	const hc = new FakeHc();
	hc.list = async () => {
		throw new HcError("not_found", "core restarted");
	};
	const clock = { value: 0 };
	const scheduler = manualSchedule();
	const { pi } = await setup({
		hc,
		env: childEnv("180"),
		now: () => clock.value,
		schedule: scheduler.schedule,
	});
	const shutdowns: number[] = [];
	const ctx = context({ shutdown: () => shutdowns.push(clock.value) });

	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
	clock.value = 1_000_000;
	await tickOnce(scheduler.ticks[0]);
	assert.deepEqual(shutdowns, []);
});

test("destroy_time is normalized and injected into the child env", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc });
	const tool = pi.tools.get("agent")!;

	await tool.execute("call", { prompt: "x", destroy_time: 0 }, undefined, undefined, context());
	await tool.execute("call", { prompt: "x", destroy_time: 42.9 }, undefined, undefined, context());
	await tool.execute("call", { prompt: "x", destroy_time: -5 }, undefined, undefined, context());

	assert.deepEqual(
		hc.callsOf("run").map((call) => call.params.env.PI_AGENT_DESTROY_TIME),
		["0", "42", "180"],
	);
});

test("resume applies destroy_time from the call, not from the session", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-herdr-agent-"));
	const file = join(dir, "2026-01-01T00-00-00-000Z_pi-aaaa.jsonl");
	const lines = [
		{ type: "session", id: "pi-aaaa", cwd: "D:\\repo", timestamp: "2026-01-01T00:00:00.000Z" },
		{ type: "model_change", provider: "p", modelId: "m" },
		{ type: "thinking_level_change", thinkingLevel: "high" },
	];
	writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));

	try {
		const hc = new FakeHc();
		const { pi } = await setup({ hc, sessionDir: dir });
		const result = await pi.tools
			.get("agent")!
			.execute("call", { prompt: "again", resume: "aaaa", destroy_time: 0 }, undefined, undefined, context());
		assert.match(toolResultText(result), /^Resumed agent aaaa/);
		assert.equal(hc.callsOf("run")[0].params.env.PI_AGENT_DESTROY_TIME, "0");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ─── 纯函数 ───

test("envelope round-trips and rejects foreign text", () => {
	const text = formatAgentEnvelope({ from: "a7k2", name: "reviewer", body: "hi\nthere" });
	assert.equal(
		text,
		[
			'<agent_message from="a7k2" name="reviewer" type="ask">',
			"  <content>",
			"    hi",
			"    there",
			"  </content>",
			"  <note>",
			'    Your output is not returned automatically. Use agent_ops send with type="reply" to reply.',
			"  </note>",
			"</agent_message>",
		].join("\n"),
	);
	assert.deepEqual(parseAgentEnvelope(text), {
		from: "a7k2",
		name: "reviewer",
		type: "ask",
		body: "hi\nthere",
	});

	const send = formatAgentEnvelope({ from: "a7k2", type: "send", body: "fyi" });
	assert.ok(!send.includes("<note>"));
	assert.equal(parseAgentEnvelope(send)?.type, "send");

	const reply = formatAgentEnvelope({ from: "a7k2", type: "reply", body: "done" });
	assert.equal(
		reply,
		[
			'<agent_message from="a7k2" type="reply">',
			"  <content>",
			"    done",
			"  </content>",
			"</agent_message>",
		].join("\n"),
	);
	assert.deepEqual(parseAgentEnvelope(reply), { from: "a7k2", name: undefined, type: "reply", body: "done" });

	assert.equal(parseAgentEnvelope("hello world"), undefined);
	assert.equal(parseAgentEnvelope('<pi-agent from="a" addr="t7" kind="ask">\nx'), undefined);
	assert.equal(parseAgentEnvelope("<agent>\nx"), undefined);
	// 旧格式（`<agent …>` / `<from agent …>` / `result` 位）一律不认。
	assert.equal(parseAgentEnvelope('<agent a7k2 "boss">\ndone'), undefined);
	assert.equal(parseAgentEnvelope('<from agent a7k2 "boss">\ndone'), undefined);
	// 没有 <content> 的也不认。
	assert.equal(parseAgentEnvelope('<agent_message from="a7k2" type="ask">\nhi\n</agent_message>'), undefined);
	// 旧类型 task 不再认：升级时所有 agent 一起重启。
	assert.equal(
		parseAgentEnvelope('<agent_message from="a7k2" type="task">\n  <content>\n    hi\n  </content>\n</agent_message>'),
		undefined,
	);

	// 空正文：content 里只有换行，解析回空串。
	assert.equal(parseAgentEnvelope(formatAgentEnvelope({ from: "a7k2", body: "" }))?.body, "");
});

test("agent names follow the herdr-core terminal rule", () => {
	assert.equal(validateAgentName("reviewer"), undefined);
	assert.equal(validateAgentName("fix-login.2"), undefined);
	for (const bad of ["", "Reviewer", "fix login", "代码审查", "a".repeat(33)]) {
		assert.match(String(validateAgentName(bad)), /name must be/);
	}
});

test("readSessionFacts reads cwd, name, model and thinking from a session file", () => {
	const dir = process.env.TEMP ?? "/tmp";
	const path = `${dir}/pi-herdr-agent-test-${Date.now()}.jsonl`;
	const lines = [
		{ type: "session", version: 3, id: "pi-a7k2", cwd: "D:\\repo" },
		{ type: "model_change", provider: "p", modelId: "m" },
		{ type: "thinking_level_change", thinkingLevel: "high" },
		{ type: "session_info", name: "reviewer" },
	];
	writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n"));
	try {
		assert.deepEqual(readSessionFacts(path), {
			cwd: "D:\\repo",
			provider: "p",
			modelId: "m",
			thinking: "high",
			name: "reviewer",
		});
	} finally {
		rmSync(path, { force: true });
	}
});

test("depth counts labeled agents only: a root under an agent is depth 0", () => {
	const root = terminal({ address: "t4m", labels: {} });
	const nestedRoot = terminal({ address: "t5m", labels: {}, parent: "t4m" });
	const child = terminal({ address: "t10", labels: { "pi.agent": "aaaa" }, parent: "t5m" });
	const grandchild = terminal({ address: "t11", labels: { "pi.agent": "bbbb" }, parent: "t10" });

	const rows = buildRows([root, nestedRoot, child, grandchild], "aaaa", "t10");
	const byId = new Map(rows.map((row) => [row.id, row]));
	assert.equal(byId.get("t5m")?.depth, 0);
	assert.equal(byId.get("aaaa")?.depth, 1);
	assert.equal(byId.get("bbbb")?.depth, 2);
});

test("isDescendant walks the terminal parent chain", () => {
	const terminals = [
		terminal({ address: "t4m" }),
		terminal({ address: "t10", parent: "t4m" }),
		terminal({ address: "t11", parent: "t10" }),
		terminal({ address: "t20" }),
	];
	assert.equal(isDescendant(terminals[2], terminals, "t4m"), true);
	assert.equal(isDescendant(terminals[0], terminals, "t4m"), false);
	assert.equal(isDescendant(terminals[3], terminals, "t4m"), false);
});

test("rows include a stable sort and table header", () => {
	const rows: AgentRow[] = [
		{ id: "b", name: "b", relation: "other", status: "idle", parent: null, depth: 0, cwd: "x", orphan: false },
	];
	assert.match(formatRows(rows), /^id/);
	assert.match(formatRows([]), /No agents are running/);
});

test("hc transport wrapper is unwrapped before the envelope", () => {
	const wrapped = `<hc from="t4m">${formatAgentEnvelope({
		from: "a7k2",
		body: "hi",
	})}</hc>`;
	assert.deepEqual(parseAgentEnvelope(wrapped), {
		from: "a7k2",
		name: undefined,
		type: "ask",
		body: "hi",
	});
	assert.equal(stripHcTransport(wrapped), formatAgentEnvelope({ from: "a7k2", body: "hi" }));
});

function treeText(line: TreeLine): string {
	const right = line.right.map((segment) => segment.text).join("");
	return line.left.map((segment) => segment.text).join("") + (right ? `  ${right}` : "");
}

test("formatAgentTree renders cards with self, parent and orphan marks", () => {
	const root = terminal({ address: "t4m", labels: {}, title: "π - root - repo" });
	const child = terminal({ address: "t10", name: "reviewer", labels: { "pi.agent": "aaaa" }, parent: "t4m" });
	const grandchild = terminal({ address: "t11", name: "deep", labels: { "pi.agent": "bbbb" }, parent: "t10" });
	const sibling = terminal({ address: "t12", name: "helper", labels: { "pi.agent": "cccc" }, parent: "t4m" });
	const orphan = terminal({ address: "t13", name: "lost", labels: { "pi.agent": "dddd" }, parent: "t99" });

	const rows = buildRows([root, child, grandchild, sibling, orphan], "aaaa", "t10");
	const text = formatAgentTree(rows).map(treeText);

	assert.equal(text[0], "agent 树 · 5 个 agent");
	assert.ok(text.some((line) => line.includes("▌ ↑ root (t4m)")));
	assert.ok(text.some((line) => line.includes("● reviewer (aaaa)")));
	assert.ok(text.some((line) => line.includes("└─ deep (bbbb)")));
	assert.ok(text.some((line) => line.includes("lost (dddd)") && line.includes("失联")));
	assert.equal(text.at(-1), "● 自己   ↑ 父 agent   失联 = 父终端已消失");

	assert.deepEqual(formatAgentTree([]).map(treeText), ["没有正在运行的 agent。"]);
});

test("root name follows the pi title: session name, else the default π - cwd title", () => {
	const named = terminal({ address: "t4m", labels: {}, title: "π - herdr-agent - repo", cwd: "D:\\x\\repo" });
	const unnamed = terminal({ address: "t4n", labels: {}, title: "π - repo", cwd: "D:\\x\\repo" });
	// hc 终端名（比如 herdr 标签自动起的编号/旧名）不参与根的显示名。
	const renamed = terminal({ address: "t4p", name: "verify-1", labels: {}, title: "π - repo", cwd: "D:\\x\\repo" });
	// 标题被别的程序改写成非 pi 格式时，退回 hc 终端名。
	const foreign = terminal({ address: "t4q", name: "shell", labels: {}, title: "pwsh", cwd: "D:\\x\\repo" });
	const rows = buildRows([named, unnamed, renamed, foreign], "t4m", "t4m");
	const byId = new Map(rows.map((row) => [row.id, row]));
	assert.equal(byId.get("t4m")?.name, "herdr-agent");
	assert.equal(byId.get("t4n")?.name, "π - repo");
	assert.equal(byId.get("t4p")?.name, "π - repo");
	assert.equal(byId.get("t4q")?.name, "shell");
});

test("root short id is the tail of its session id", () => {
	assert.equal(rootIdOf("0193a5c4-8f2b-7c3d-9e01-2b3c4d5e6f70"), "5e6f70");
	assert.equal(rootIdOf("pi-a7k2f9"), "a7k2f9");
	assert.equal(rootIdOf("my.SESSION_id"), "sionid");
});

test("root writes its short id as a terminal label on session_start", async () => {
	const hc = new FakeHc();
	hc.terminals = [terminal({ address: "t4m", labels: {}, title: "π - repo", cwd: "D:\\repo" })];
	const { pi } = await setup({ hc });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	assert.deepEqual(hc.callsOf("label")[0]?.params, {
		terminal: "t4m",
		labels: { "pi.agent.root": "5e6f70" },
	});

	// 会话切换（/new、/resume）：扩展实例重建，session_start 带新会话 id，label 重写。
	await pi.emit(
		"session_start",
		{ type: "session_start", reason: "new" },
		context({
			sessionManager: {
				getSessionName: () => undefined,
				getSessionId: () => "0193a5c4-8f2b-7c3d-9e01-000000000001",
			},
		}),
	);
	assert.equal(hc.callsOf("label")[1]?.params.labels["pi.agent.root"], "000001");
});

test("warns once on session_start when a queue mode is one-at-a-time", async () => {
	const { pi } = await setup();
	pi.settings.steeringMode = "one-at-a-time";
	pi.settings.followUpMode = "one-at-a-time";
	const notes: { message: string; type?: string }[] = [];
	const ctx = context({ ui: { notify: (message, type) => notes.push({ message, type }) } });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	assert.equal(notes.length, 1);
	assert.match(notes[0].message, /steeringMode \/ followUpMode/);
	assert.match(notes[0].message, /all/);
	assert.equal(notes[0].type, "warning");

	// 同一进程里的 /new、/resume 不再重复提醒。
	await pi.emit("session_start", { type: "session_start", reason: "new" }, ctx);
	assert.equal(notes.length, 1);
});

test("names only the queue mode that is actually set to one-at-a-time", async () => {
	const { pi } = await setup();
	pi.settings.followUpMode = "one-at-a-time";
	const notes: string[] = [];
	const ctx = context({ ui: { notify: (message) => notes.push(message) } });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	assert.equal(notes.length, 1);
	assert.match(notes[0], /^followUpMode 当前为/);
});

test("does not warn when both queue modes are all or unset", async () => {
	const { pi } = await setup();
	const notes: string[] = [];
	const ctx = context({ ui: { notify: (message) => notes.push(message) } });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	assert.deepEqual(notes, []);
});

test("root short id is used for list, launch env and message envelopes", async () => {
	const hc = new FakeHc();
	const labeledRoot = () =>
		terminal({ address: "t4m", labels: { "pi.agent.root": "5e6f70" }, title: "π - repo", cwd: "D:\\repo" });
	hc.terminals = [labeledRoot()];
	const { pi } = await setup({ hc });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());

	// 子 agent 拿到的 parent/root 就是这个短 id。
	await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());
	assert.equal(hc.callsOf("run")[0].params.env.PI_AGENT_PARENT, "5e6f70");
	assert.equal(hc.callsOf("run")[0].params.env.PI_AGENT_ROOT, "5e6f70");

	// 自己的树按短 id 认识自己：row id 是 label 值，名字仍按标题推导。
	const rows = buildRows([labeledRoot()], "5e6f70", "t4m");
	assert.equal(rows[0].id, "5e6f70");
	assert.equal(rows[0].relation, "self");
	assert.equal(rows[0].name, "π - repo");

	const handler = pi.commands.get("agent")!;
	await handler("list", context());
	const text = ((pi.entries.at(-1)?.data.lines ?? []) as TreeLine[]).map(treeText).join("\n");
	assert.ok(text.includes("π - repo") || text.includes("repo"));
	assert.ok(text.includes("5e6f70"));
});

test("sub-agents keep the injected id and never relabel; a failed label keeps the address id", async () => {
	const hc = new FakeHc();
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1" } });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	assert.equal(hc.callsOf("label").length, 0);

	const failing = new FakeHc();
	failing.label = async () => {
		throw new HcError("unavailable", "no labels here");
	};
	failing.terminals = [terminal({ address: "t4m", labels: {}, title: "π - repo", cwd: "D:\\repo" })];
	const root = await setup({ hc: failing });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());

	// label 没写进去：本轮进程仍用地址当 id，树里靠地址认自己，不出现“自己消失”。
	const rows = buildRows([failing.terminals[0]], "t4m", "t4m");
	assert.equal(rows[0].id, "t4m");
	assert.equal(rows[0].relation, "self");
});

test("a stale pi.agent.root label on a kept shell is not an agent", () => {
	const shell = terminal({
		address: "t4z",
		labels: { "pi.agent.root": "5e6f70" },
		status: { app: "pwsh", state: "idle" },
		name: "shell",
		title: "pwsh",
	});
	assert.deepEqual(buildRows([shell], "t4z", "t4z"), []);
});

test("currentTree keeps only self's component", () => {
	const root = terminal({ address: "t4m", labels: {}, title: "π - repo" });
	const child = terminal({ address: "t10", name: "reviewer", labels: { "pi.agent": "aaaa" }, parent: "t4m" });
	const sibling = terminal({ address: "t11", name: "helper", labels: { "pi.agent": "bbbb" }, parent: "t4m" });
	const otherRoot = terminal({ address: "t9x", labels: {}, title: "π - other" });
	const otherChild = terminal({ address: "t90", name: "stranger", labels: { "pi.agent": "cccc" }, parent: "t9x" });
	const orphan = terminal({ address: "t13", name: "lost", labels: { "pi.agent": "dddd" }, parent: "t99" });

	const rows = buildRows([root, child, sibling, otherRoot, otherChild, orphan], "aaaa", "t10");
	const ids = (subset: AgentRow[]) => subset.map((row) => row.id).sort();

	// 子 agent 视角：向上爬到根，再把根下整棵子树收进来；别的树与孤儿不在内。
	assert.deepEqual(ids(currentTree(rows, "aaaa")), ["aaaa", "bbbb", "t4m"]);
	// 根视角：自己的整棵树。
	assert.deepEqual(ids(currentTree(rows, "t4m")), ["aaaa", "bbbb", "t4m"]);
	// 找不到自己时：能靠 relation 找到就用它，否则宁可全部显示。
	assert.deepEqual(ids(currentTree(rows, "nope")), ["aaaa", "bbbb", "t4m"]);
	const foreign = buildRows([root, child, sibling, otherRoot, otherChild, orphan], "nope", "t99");
	assert.equal(currentTree(foreign, "nope").length, foreign.length);

	assert.equal(treeText(formatAgentTree(currentTree(rows, "aaaa"))[0]), "agent 树 · 3 个 agent");
	assert.equal(treeText(formatAgentTree(rows, "全部 agent 树")[0]), "全部 agent 树 · 6 个 agent");
});

test("/agent list shows the current tree, /agent list-all shows every tree", async () => {
	const hc = new FakeHc();
	hc.terminals = [
		terminal({ address: "t4m", labels: {}, title: "π - repo" }),
		terminal({ address: "t10", name: "reviewer", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
		terminal({ address: "t9x", labels: {}, title: "π - other" }),
		terminal({ address: "t90", name: "stranger", labels: { "pi.agent": "cccc" }, parent: "t9x" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1" } });

	const handler = pi.commands.get("agent");
	assert.ok(handler);
	await handler("list", context());

	const entry = pi.entries.at(-1);
	assert.equal(entry?.type, "pi-herdr-agent:tree");
	const text = (entry?.data.lines as TreeLine[]).map(treeText);
	assert.ok(text.some((line) => line.startsWith("agent 树")));
	assert.ok(text.some((line) => line.includes("● reviewer (aaaa)")));
	assert.ok(!text.some((line) => line.includes("stranger")));

	await handler("list-all", context());
	const all = (pi.entries.at(-1)?.data.lines as TreeLine[]).map(treeText);
	assert.ok(all.some((line) => line.startsWith("全部 agent 树")));
	assert.ok(all.some((line) => line.includes("stranger (cccc)")));
});

test("splitDraftFromEnvelope finds the real envelope after a draft", () => {
	const reply = formatAgentEnvelope({ from: "aaaa", type: "reply", body: "done" });
	const wire = `<hc from="t10">${reply}</hc>`;

	// 草稿里也带 <agent_message 字样时，跳过它，找能完整解析的那一段。
	assert.deepEqual(splitDraftFromEnvelope(`draft <agent_message broken ${wire}`), {
		draft: "draft <agent_message broken ",
		envelope: wire,
	});
	// 正常消息从 0 开始：交给原来的 parseAgentEnvelope，不走拆分。
	assert.equal(splitDraftFromEnvelope(wire), undefined);
	assert.equal(splitDraftFromEnvelope("just a human message"), undefined);
});

test("subagent OSC done is not rewritten anymore", async () => {
	await setup({ hc: new FakeHc(), env: childEnv("180") });
	const original = process.stdout.write;
	const chunks: string[] = [];
	process.stdout.write = ((chunk: unknown) => {
		chunks.push(String(chunk));
		return true;
	}) as typeof process.stdout.write;
	try {
		const done = "]7501;state=done:app=pi:msg=Y2hpbGQ=\\";
		process.stdout.write(done);
		assert.deepEqual(chunks, [done]);
	} finally {
		process.stdout.write = original;
	}
});

test("destroy_time normalizes tool input and parses the child env", () => {
	assert.equal(normalizeDestroyTime(undefined), 180);
	assert.equal(normalizeDestroyTime(0), 0);
	assert.equal(normalizeDestroyTime(42.9), 42);
	assert.equal(normalizeDestroyTime(-1), 180);
	assert.equal(normalizeDestroyTime(Number.NaN), 180);

	assert.equal(parseDestroyTime(undefined), 0);
	assert.equal(parseDestroyTime("0"), 0);
	assert.equal(parseDestroyTime(" 90 "), 90);
	assert.equal(parseDestroyTime("-5"), 0);
	assert.equal(parseDestroyTime("abc"), 0);
});
