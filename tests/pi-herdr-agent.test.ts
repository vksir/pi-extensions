import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
	formatAgentEnvelope,
	formatGroupSync,
	parseAgentEnvelope,
	parseInboxEntry,
	validateAgentName,
} from "../extensions/lib/agent-protocol.ts";
import {
	groupArchivePath,
	groupDocName,
	memberStateDocName,
	parseGroupMentions,
	readArchivedMessages,
	truncateGroupMessages,
} from "../extensions/lib/agent-groups.ts";
import { ACTIVITY_CHANNELS } from "../extensions/lib/activity.ts";
import {
	buildRows,
	currentTree,
	firstLine,
	formatAgentTree,
	formatRows,
	isDescendant,
	normalizeDestroyTime,
	normalizeGroupHistoryMaxBytes,
	normalizeMaxDepth,
	parseDestroyTime,
	parseMaxDepth,
	readSessionFacts,
	rootIdOf,
	inboxDocName,
	parseInboxMessages,
	workStateOf,
	type AgentRow,
} from "../extensions/pi-herdr-agent.ts";
import { type TreeLine } from "../extensions/lib/tui/agent-tree.ts";
import { piHerdrAgentPrompt } from "../extensions/prompt/pi-herdr-agent.ts";
import { GROUP_MANAGEMENT, groupManagementRenderer } from "../extensions/lib/tui/group-management.ts";
import { groupMessageRenderer } from "../extensions/lib/tui/group-message.ts";
import { createAgentLaunchRenderers } from "../extensions/lib/tui/agent-launch.ts";
import { createGroupOpsRenderCall, groupOpsResultRenderer } from "../extensions/lib/tui/group-ops.ts";
import { agentLabel, groupLabel, meaningfulAgentName } from "../extensions/lib/tui/names.ts";
import { GROUP_MESSAGE } from "../extensions/lib/tui/group-message.ts";
import { GROUP_NOTICE } from "../extensions/lib/tui/group-notice.ts";
import { GROUP_COMMAND_ENTRY, groupCommandEntryRenderer } from "../extensions/lib/tui/group-command.ts";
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

	/** `events: true` 时才有 subscribe：默认让老轮询路径继续跑原有断言。 */
	constructor(options: { events?: boolean } = {}) {
		if (!options.events) return;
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

	async docGet(name: string) {
		this.record("doc.get", { name });
		const entry = this.docs.get(name);
		return entry ? { value: entry.value, version: entry.version } : { value: null, version: 0 };
	}

	async docSet(name: string, value: unknown, version: number) {
		this.record("doc.set", { name, value, version });
		const current = this.docs.get(name)?.version ?? 0;
		if (version !== current) throw new HcError("conflict", "version conflict");
		const next = current + 1;
		this.docs.set(name, { value, version: next });
		this.emitDoc(name, next);
		return { version: next };
	}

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

	async read(params: { terminal: string; lines?: number }) {
		this.record("read", params);
		return { text: "", complete: true, how: "screen" };
	}

	async rm(name: string) {
		this.record("rm", { terminal: name });
		return {};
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
		agentDir?: string;
		exportDir?: string;
		groupHistoryMaxBytes?: number;
		managementDebounceMs?: number;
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
		agentDir: options.agentDir,
		exportDir: options.exportDir,
		groupHistoryMaxBytes: options.groupHistoryMaxBytes,
		managementDebounceMs: options.managementDebounceMs ?? 0,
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
async function flush(ms = 30): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询等待异步管理刷新/消息落地（避免重定时器抖动）。 */
async function waitUntil(predicate: () => boolean, timeoutMs = 3000, stepMs = 10): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await flush(stepMs);
	}
	assert.fail("waitUntil timed out");
}

function inboxTexts(hc: FakeHc, id: string): string[] {
	return parseInboxMessages(hc.docs.get(inboxDocName(id))?.value).map((message) => message.text);
}

function inboxEnvelopes(hc: FakeHc, id: string) {
	return inboxTexts(hc, id).map((text) => parseAgentEnvelope(text));
}

let inboxMessageSeq = 0;

/** 让当前 agent 订阅自己的收件箱文档。 */
async function subscribeInbox(pi: FakePi): Promise<void> {
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
}

/** 向当前 agent 的收件箱投一条信封并等它被取走；调用前要先 subscribeInbox。 */
async function deliverInbox(hc: FakeHc, selfId: string, text: string): Promise<void> {
	const name = inboxDocName(selfId);
	const current = hc.docs.get(name);
	const next = [
		...parseInboxMessages(current?.value),
		{ id: `m${++inboxMessageSeq}`, text },
	];
	await hc.docSet(name, next, current?.version ?? 0);
	await flush();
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
	assert.deepEqual([...root.pi.tools.keys()].sort(), ["agent", "agent_ops", "group_ops"]);

	// 默认五层：深度 3 的曾孙辈还能再开一层，深度 4 只留 agent_ops。
	const deep = await setup({ env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "3" } });
	assert.deepEqual([...deep.pi.tools.keys()].sort(), ["agent", "agent_ops", "group_ops"]);

	const deepest = await setup({ env: { PI_AGENT_ID: "abce", PI_AGENT_DEPTH: "4" } });
	assert.deepEqual([...deepest.pi.tools.keys()].sort(), ["agent_ops", "group_ops"]);
});

test("maxDepth caps the tree from settings and from the inherited env", async () => {
	const settings = (maxDepth: number) => ({ extensionSetting: { "pi-herdr-agent": { maxDepth } } });

	// 0 表示连直接子 agent 也不允许。
	const none = await setup({ settings: settings(0) });
	assert.deepEqual([...none.pi.tools.keys()].sort(), ["agent_ops", "group_ops"]);

	const child = await setup({
		settings: settings(1),
		env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1" },
	});
	assert.deepEqual([...child.pi.tools.keys()].sort(), ["agent_ops", "group_ops"]);

	// env 覆盖本地配置：子树里另写 maxDepth 也涨不过 root 的上限。
	const inherited = await setup({
		settings: settings(6),
		env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1", PI_AGENT_MAX_DEPTH: "1" },
	});
	assert.deepEqual([...inherited.pi.tools.keys()].sort(), ["agent_ops", "group_ops"]);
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

test("守则挂在 agent_ops / group_ops 上，agent 不再带守则", async () => {
	const { pi } = await setup();
	const agent = pi.tools.get("agent") as unknown as { promptGuidelines?: string[] };
	const job = pi.tools.get("agent_ops") as unknown as { promptGuidelines?: string[] };
	const group = pi.tools.get("group_ops") as unknown as { promptGuidelines?: string[] };
	assert.equal(agent.promptGuidelines, undefined);
	assert.deepEqual(job.promptGuidelines, [
		"Never sleep, poll, or wait for an agent you started or messaged. " +
			"Its reply arrives automatically as a message when it finishes.",
	]);
	assert.equal(group.promptGuidelines?.length, 1);
	assert.match(group.promptGuidelines![0]!, /call group_ops create, then group_ops add/);
	assert.match(group.promptGuidelines![0]!, /always pass their ids in mentions/);
	assert.match(group.promptGuidelines![0]!, /only mentioned members are woken/);
	assert.match(group.promptGuidelines![0]!, /owner also receives unread member messages/);
	const groupDescription = pi.tools.get("group_ops")?.description ?? "";
	assert.ok(!/first member becomes owner/i.test(groupDescription), groupDescription);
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

	assert.equal(hc.callsOf("send").length, 0);
	const sent = inboxTexts(hc, id);
	assert.equal(sent.length, 1);
	const envelope = parseAgentEnvelope(sent[0]);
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

	const started = await pi.tools.get("agent")!.execute("call", { prompt: "x" }, undefined, undefined, context());
	const id = String(started.details.id);

	const sent = inboxTexts(hc, id)[0];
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
	const replyText = inboxTexts(hc, "aaaa")[0];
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
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({
			address: "t10",
			name: "reviewer",
			parent: "t4m",
			labels: { "pi.agent": "aaaa" },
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

test("launch delivers the initial ask through the child's inbox doc", async () => {
	const hc = new FakeHc({ events: true });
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

test("session_start subscribes to the inbox doc and drains pending messages", async () => {
	const hc = new FakeHc({ events: true });
	const oldText = formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "queued" });
	hc.docs.set("am.cccc", { value: [{ id: "m0", text: oldText }], version: 1 });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush();

	assert.ok(hc.watchers.some((watcher) => watcher.params.docs?.includes("am.cccc")));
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
	const hc = new FakeHc({ events: true });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush();

	const text = formatAgentEnvelope({ from: "aaaa", name: "asker", type: "reply", body: "done" });
	await hc.docSet("am.cccc", [{ id: "m1", text }], 0);
	await flush();

	assert.equal(pi.messages.length, 1);
	assert.equal(String(pi.messages[0].message.content), text);
	assert.deepEqual(pi.messages[0].options, { deliverAs: "steer", triggerTurn: true });
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 2 });
});

test("an inbox drain that loses the CAS race retries and delivers each message once", async () => {
	const hc = new FakeHc({ events: true });
	const textA = formatAgentEnvelope({ from: "aaaa", type: "ask", body: "A" });
	const textB = formatAgentEnvelope({ from: "aaaa", type: "ask", body: "B" });
	hc.docs.set("am.cccc", { value: [{ id: "m1", text: textA }], version: 1 });
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });

	const originalSet = hc.docSet.bind(hc);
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
	await flush(60);

	assert.equal(raced, true);
	assert.deepEqual(
		pi.messages.map((entry) => parseAgentEnvelope(String(entry.message.content))?.body.trim()),
		["A", "B"],
	);
	assert.deepEqual(hc.docs.get("am.cccc"), { value: null, version: 3 });
});

test("a lost inbox subscription reconnects and drains messages queued while offline", async () => {
	const hc = new FakeHc({ events: true });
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
	await hc.docSet("am.cccc", [{ id: "m1", text }], 0);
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
	const hc = new FakeHc({ events: true });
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
	assert.equal(hc.callsOf("send").length, 0);

	const sent = inboxTexts(hc, "aaaa");
	assert.equal(sent.length, 1);
	const envelope = parseAgentEnvelope(sent[0]);
	assert.equal(envelope?.body, "hi");
	assert.equal(envelope?.type, "ask"); // 没给 type：按 ask
	assert.match(sent[0], /<note>/);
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
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t7", labels: { "pi.agent": "aaaa" } }),
		terminal({ address: "t8", labels: { "pi.agent": "bbbb" } }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	// 空闲：信封转成自定义消息（triggerTurn 起一轮）。
	const first = formatAgentEnvelope({ from: "aaaa", type: "send", body: "note A" });
	await deliverInbox(hc, "cccc", first);
	assert.equal(pi.messages.length, 1);
	assert.equal(pi.messages[0].message.content, first);
	assert.deepEqual(pi.messages[0].options, { deliverAs: "steer", triggerTurn: true });
	await pi.emit("agent_start");

	// 忙时同样转成自定义消息：插不插队交给 pi。
	const more = formatAgentEnvelope({ from: "bbbb", type: "reply", body: "task B" });
	await deliverInbox(hc, "cccc", more);
	assert.equal(pi.messages.length, 2);
	assert.equal(pi.messages[1].message.content, more);

	// 收工：扩展一条消息也不发，也不自己起下一轮。
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	assert.equal(hc.callsOf("send").length, 0);
	assert.deepEqual(pi.userMessages, []);
});

test("a message arriving while the previous round is settling is still passed through", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t7", labels: { "pi.agent": "aaaa" } }),
		terminal({ address: "t8", labels: { "pi.agent": "bbbb" } }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "cccc", formatAgentEnvelope({ from: "aaaa", type: "send", body: "note A" }));
	await pi.emit("agent_start");

	const settled = pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	const arrivingText = formatAgentEnvelope({ from: "bbbb", type: "send", body: "note B" });
	const arriving = deliverInbox(hc, "cccc", arrivingText);
	await Promise.all([settled, arriving]);
	assert.equal(pi.messages.length, 2);
	assert.equal(pi.messages[1].message.content, arrivingText);
	assert.equal(hc.callsOf("send").length, 0);
	assert.deepEqual(pi.userMessages, []);
});

test("a send without a debt never messages anyone on settle", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [terminal({ address: "t7", labels: { "pi.agent": "aaaa" } })];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "abcd", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "abcd", formatAgentEnvelope({ from: "aaaa", type: "send", body: "q" }));
	await pi.emit("agent_start");
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	await deliverInbox(hc, "abcd", formatAgentEnvelope({ from: "aaaa", type: "send", body: "q2" }));
	await pi.emit("agent_start");
	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, context());
	assert.equal(hc.callsOf("send").length, 0);

	const result = await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "the answer" }, undefined, undefined, context());
	assert.match(toolResultText(result), /^Sent to aaaa/);

	assert.equal(hc.callsOf("send").length, 0);
	const envelopes = inboxEnvelopes(hc, "aaaa");
	assert.equal(envelopes.length, 1);
	assert.equal(envelopes[0]?.from, "abcd");
	assert.equal(envelopes[0]?.body, "the answer");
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
	await subscribeInbox(pi);
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	await deliverInbox(hc, "5e6f70", formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }));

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
	await subscribeInbox(pi);
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	await deliverInbox(
		hc,
		"5e6f70",
		formatAgentEnvelope({ from: "aaaa", name: "kid", type: "notice", body: "I stopped without replying." }),
	);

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
	await subscribeInbox(pi);
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	// 对方发来的是新活，不是对我那条 ask 的回答：账不销。
	await deliverInbox(hc, "5e6f70", formatAgentEnvelope({ from: "aaaa", name: "kid", type: "ask", body: "another job" }));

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
	await subscribeInbox(pi);

	await sendTo(pi, "aaaa");
	await sendTo(pi, "aaaa");
	await new Promise((resolve) => setImmediate(resolve));

	// 对方常把几条 ask 合成一条结论回：一条 reply 就把账销干净。
	await deliverInbox(hc, "5e6f70", formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }));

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
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "cccc", formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }));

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
	const envelopes = inboxEnvelopes(hc, "aaaa");
	assert.equal(envelopes.length, 1);
	assert.equal(envelopes[0]?.type, "notice");
	assert.equal(envelopes[0]?.from, "cccc");
	assert.equal(envelopes[0]?.body, "I stopped without replying.");
	assert.equal(pi.messages.length, shown, "give-up notice does not enter the local context");
});

test("replying clears the inbound ask before settling", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "cccc", formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }));
	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "done", type: "reply" }, undefined, undefined, context());

	assert.equal(await pi.emit("agent_before_settle", settleBoundary(), context()), undefined);
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());

	const envelopes = inboxEnvelopes(hc, "aaaa");
	assert.equal(envelopes.length, 1, "only the reply, no give-up notice");
	assert.equal(envelopes[0]?.type, "reply");
});

test("an inbound send creates no debt", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "cccc", formatAgentEnvelope({ from: "aaaa", name: "asker", type: "send", body: "just so you know" }));
	assert.equal(await pi.emit("agent_before_settle", settleBoundary(), context()), undefined);
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, context());
	assert.equal(inboxEnvelopes(hc, "aaaa").length, 0);
});

test("an aborted settle still gives up with a notice", async () => {
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		terminal({ address: "t4m", labels: {} }),
		terminal({ address: "t7", name: "asker", labels: { "pi.agent": "aaaa" }, parent: "t4m" }),
	];
	const { pi } = await setup({ hc, env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" } });
	await subscribeInbox(pi);

	await deliverInbox(hc, "cccc", formatAgentEnvelope({ from: "aaaa", name: "asker", type: "ask", body: "do it" }));

	// aborted 的 run 不会跑 agent_before_settle，直接 settle。
	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, context());
	const envelopes = inboxEnvelopes(hc, "aaaa");
	assert.equal(envelopes.length, 1);
	assert.equal(envelopes[0]?.type, "notice");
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
	await subscribeInbox(pi);

	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: "aaaa", message: "hi" }, undefined, undefined, context());
	await new Promise((resolve) => setImmediate(resolve));

	await deliverInbox(hc, "5e6f70", formatAgentEnvelope({ from: "aaaa", name: "kid", type: "reply", body: "done" }));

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
		assert.equal(validateAgentName(bad), "use 1-32 chars of a-z, 0-9, '.', '_' or '-'.");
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


// ─── 群聊 ───

const GROUP_E2E_DIRS: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	GROUP_E2E_DIRS.push(dir);
	return dir;
}

function cleanupGroupDirs(): void {
	while (GROUP_E2E_DIRS.length > 0) rmSync(GROUP_E2E_DIRS.pop()!, { recursive: true, force: true });
}

function groupIdOfResult(result: ToolCallResult): string {
	const match = /g[0-9a-f]{5}/.exec(toolResultText(result));
	assert.ok(match, `no group id in ${toolResultText(result)}`);
	return match[0];
}

function groupTool(pi: FakePi) {
	const tool = pi.tools.get("group_ops");
	assert.ok(tool);
	return tool!;
}

async function createGroup(pi: FakePi, args: Record<string, unknown> = {}): Promise<string> {
	const result = await groupTool(pi).execute(
		"call",
		{ action: "create", ...args },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(result), /^Created group g[0-9a-f]{5}\.$/);
	return groupIdOfResult(result);
}

async function addMember(pi: FakePi, group: string, id: string, role?: string): Promise<string> {
	const result = await groupTool(pi).execute(
		"call",
		{ action: "add", group, id, ...(role ? { role } : {}) },
		undefined,
		undefined,
		context(),
	);
	const text = toolResultText(result);
	assert.match(text, new RegExp(`^Added ${id} `));
	return text;
}

function groupMessages(pi: FakePi, type: string): { content: string; details: any }[] {
	return pi.messages
		.filter((entry) => entry.message.customType === type)
		.map((entry) => ({ content: String(entry.message.content), details: entry.message.details }));
}

function groupTerminals(): HcTerminal[] {
	return [
		terminal({
			address: "t4m",
			name: null,
			labels: { "pi.agent.root": "5e6f70" },
			title: "π - root",
		}),
		terminal({ address: "t10", name: "kid", parent: "t4m", labels: { "pi.agent": "aaaa" } }),
		terminal({ address: "t11", name: "helper", parent: "t4m", labels: { "pi.agent": "bbbb" } }),
	];
}

test("group id and mention parsing pure helpers", () => {
	const members = [
		{ id: "aaaa", name: "kid", role: "role a" },
		{ id: "bbbb", name: "helper" },
	];
	assert.deepEqual(parseGroupMentions("@kid @bbbb", members, "aaaa"), ["bbbb"]);
	assert.deepEqual(parseGroupMentions("@aaaa @kid @missing", members, "aaaa"), []);
	assert.deepEqual(parseGroupMentions("@kid hello @KID", members, "bbbb"), ["aaaa"]);
	assert.deepEqual(parseGroupMentions("请 @kid 看一下", members, "bbbb"), ["aaaa"]);
	assert.equal(normalizeGroupHistoryMaxBytes(undefined), 51200);
	assert.equal(normalizeGroupHistoryMaxBytes(0), 51200);
	assert.equal(normalizeGroupHistoryMaxBytes(200), 200);
	assert.equal(normalizeGroupHistoryMaxBytes(99999999), 1024 * 1024);

	const messages = [
		{ seq: 1, from: "a", at: 0, body: "x".repeat(200), mentions: [] },
		{ seq: 2, from: "a", at: 0, body: "y".repeat(200), mentions: [] },
		{ seq: 3, from: "a", at: 0, body: "z".repeat(200), mentions: [] },
	];
	const { kept, evicted } = truncateGroupMessages(messages, 450);
	assert.ok(kept.length >= 1 && kept.length < messages.length);
	assert.equal(evicted[0]!.seq, 1);
	assert.equal(kept.at(-1)!.seq, 3);
	assert.equal(kept.at(-1)!.body.length, 200);
});

test("group_ops create is empty, first added member becomes owner, owner action transfers it", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const { pi } = await setup({ hc, agentDir });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const group = groupTool(pi);

	const empty = await group.execute("call", { action: "list" }, undefined, undefined, context());
	assert.equal(toolResultText(empty), "No groups.");

	const created = await group.execute(
		"call",
		{ action: "create", join: false, name: "方案评审" },
		undefined,
		undefined,
		context(),
	);
	const gid = groupIdOfResult(created);
	const emptyGroup = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(emptyGroup.owner, undefined);
	assert.equal(emptyGroup.createdBy, "5e6f70");
	assert.deepEqual(emptyGroup.members, []);
	assert.equal(emptyGroup.name, "方案评审");
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].owner, undefined);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].name, "方案评审");
	await flush();
	assert.equal(groupMessages(pi, GROUP_MANAGEMENT).length, 0);

	const shownEmpty = await group.execute("call", { action: "show", group: gid }, undefined, undefined, context());
	const emptyText = toolResultText(shownEmpty);
	assert.match(emptyText, new RegExp(`^group ${gid}`));
	assert.ok(emptyText.includes("owner: none"));
	assert.ok(!emptyText.includes("方案评审"));
	const listedEmpty = await group.execute("call", { action: "list" }, undefined, undefined, context());
	assert.equal(toolResultText(listedEmpty), `${gid} — owner none · 0 members · 0 messages`);

	// 第一个进群的人成为群主，返回必须明确提示已成为群主。
	const firstAddText = await addMember(pi, gid, "aaaa", "负责实现\n注意并发安全");
	assert.match(
		firstAddText,
		new RegExp(`^Added aaaa to group ${gid}\\. aaaa is now the group owner\\.$`),
	);
	const afterFirstAdd = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(afterFirstAdd.owner, "aaaa");
	assert.equal(afterFirstAdd.members[0].role, "负责实现\n注意并发安全");
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].owner, "aaaa");
	assert.deepEqual((hc.docs.get(memberStateDocName("aaaa"))?.value as any).groups[gid], {
		seenSeq: 0,
		rosterVersion: 1,
	});
	assert.equal((hc.docs.get(memberStateDocName("5e6f70"))?.value as any)?.groups?.[gid], undefined);
	assert.ok(
		parseInboxMessages(hc.docs.get(inboxDocName("aaaa"))?.value).some((entry) =>
			entry.text.startsWith("<group_sync"),
		),
	);
	// 建群者不是成员，暂时收不到管理卡片。
	await flush();
	assert.equal(groupMessages(pi, GROUP_MANAGEMENT).length, 0);

	// 建群者把自己加入群后，管理信息直接注入（含完整成员表与 role 原文，不含群名）。
	await addMember(pi, gid, "5e6f70", "负责主持\n第二行");
	await flush();
	const firstManagement = groupMessages(pi, GROUP_MANAGEMENT).at(-1);
	assert.ok(firstManagement);
	assert.match(firstManagement.content, new RegExp(`<group_management group="${gid}" owner="aaaa">`));
	assert.ok(firstManagement.content.includes("负责主持"));
	assert.ok(firstManagement.content.includes("第二行"));
	assert.ok(firstManagement.content.includes("负责实现"));
	assert.ok(!firstManagement.content.includes("方案评审"));
	assert.equal(firstManagement.details.you.id, "5e6f70");
	// 进群只注入管理信息，不触发轮次。
	const managementEntry = pi.messages
		.filter((entry) => entry.message.customType === GROUP_MANAGEMENT)
		.at(-1);
	assert.deepEqual(managementEntry?.options, { deliverAs: "followUp", triggerTurn: false });

	await addMember(pi, gid, "bbbb", "负责风险审查");
	await flush();
	const afterAddMember = groupMessages(pi, GROUP_MANAGEMENT).at(-1)!;
	assert.ok(afterAddMember.content.includes("负责风险审查"));
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).members.length, 3);

	const shown = await group.execute("call", { action: "show", group: gid }, undefined, undefined, context());
	const showText = toolResultText(shown);
	assert.match(showText, new RegExp(`^group ${gid}`));
	assert.ok(!showText.includes("方案评审"));
	assert.ok(showText.includes("负责风险审查"));
	const listed = await group.execute("call", { action: "list" }, undefined, undefined, context());
	assert.equal(toolResultText(listed), `${gid} — owner aaaa · 3 members · 0 messages`);

	const roleCleared = await group.execute(
		"call",
		{ action: "role", group: gid, id: "bbbb" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(roleCleared), new RegExp(`^Cleared role for bbbb in group ${gid}\\.$`));
	await flush();
	assert.ok(!groupMessages(pi, GROUP_MANAGEMENT).at(-1)!.content.includes("负责风险审查"));

	const ownerSet = await group.execute(
		"call",
		{ action: "owner", group: gid, id: "5e6f70" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(ownerSet), new RegExp(`^Set owner of group ${gid} to 5e6f70\\.$`));
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).owner, "5e6f70");
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].owner, "5e6f70");
	await flush();
	assert.ok(groupMessages(pi, GROUP_MANAGEMENT).at(-1)!.content.includes(`owner="5e6f70"`));

	const removed = await group.execute(
		"call",
		{ action: "remove", group: gid, id: "aaaa" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(removed), new RegExp(`^Removed aaaa from group ${gid}\\.$`));
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).members.length, 2);
	assert.equal((hc.docs.get(memberStateDocName("aaaa"))?.value as any).groups[gid], undefined);
	await flush();
	const aaaaInbox = parseInboxMessages(hc.docs.get(inboxDocName("aaaa"))?.value).map((entry) =>
		parseInboxEntry(entry.text),
	);
	assert.ok(aaaaInbox.some((entry) => entry?.kind === "group_notice" && entry.noticeKind === "removed"));
});

test("roundtable: mentions trigger unread increments and plain messages do not wake anyone", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	const childB = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "bbbb", PI_AGENT_NAME: "helper", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { name: "圆桌", join: false });
	await addMember(root.pi, gid, "aaaa", "先发言");
	await addMember(root.pi, gid, "bbbb", "后发言");
	await addMember(root.pi, gid, "5e6f70", "主持圆桌");
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await childB.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(60);

	const sent = await root.pi.tools
		.get("agent_ops")!
		.execute(
			"call",
			{ action: "send", id: gid, message: "@aaaa 请先说你的方案", type: "ask" },
			undefined,
			undefined,
			context(),
		);
	assert.match(toolResultText(sent), new RegExp(`^Sent to group ${gid}\\. Triggered aaaa\\.$`));
	await flush(60);
	const aMsgs = groupMessages(childA.pi, GROUP_MESSAGE);
	assert.equal(aMsgs.length, 1);
	assert.match(aMsgs[0]!.content, new RegExp(`<group_messages group="${gid}">`));
	assert.ok(aMsgs[0]!.content.includes('seq="1"'));
	assert.ok(aMsgs[0]!.content.includes("请先说你的方案"));
	assert.ok(!aMsgs[0]!.content.includes("圆桌"));
	assert.deepEqual((hc.docs.get(memberStateDocName("aaaa"))?.value as any).groups[gid], {
		seenSeq: 1,
		rosterVersion: (hc.docs.get(groupDocName(gid))?.value as any).rosterVersion,
	});
	assert.deepEqual((hc.docs.get(groupDocName(gid))?.value as any).pendingMentions, []);

	// A 发言并 @B。
	const aSends = await childA.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "我建议先做 A。@bbbb 你怎么看？" }, undefined, undefined, context());
	assert.match(toolResultText(aSends), new RegExp(`^Sent to group ${gid}\\. Triggered bbbb\\.$`));
	await flush(60);
	const bMsgs = groupMessages(childB.pi, GROUP_MESSAGE);
	assert.equal(bMsgs.length, 1);
	assert.ok(bMsgs[0]!.content.includes('seq="1"'));
	assert.ok(bMsgs[0]!.content.includes('seq="2"'));
	assert.ok(bMsgs[0]!.content.includes("请先说你的方案"));
	assert.ok(bMsgs[0]!.content.includes("我建议先做 A"));
	assert.ok(!bMsgs[0]!.content.includes("圆桌"));

	// 普通发言不触发任何人。
	const beforeA = groupMessages(childA.pi, GROUP_MESSAGE).length;
	const beforeB = groupMessages(childB.pi, GROUP_MESSAGE).length;
	await root.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "大家补充一下" }, undefined, undefined, context());
	await flush(60);
	assert.equal(groupMessages(childA.pi, GROUP_MESSAGE).length, beforeA);
	assert.equal(groupMessages(childB.pi, GROUP_MESSAGE).length, beforeB);

	// 再次触发 A 只投递未读增量（seq 3 的普通发言 + seq 4 的触发）。
	await root.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "@aaaa 继续" }, undefined, undefined, context());
	await flush(60);
	const nextA = groupMessages(childA.pi, GROUP_MESSAGE).at(-1)!;
	assert.ok(nextA.content.includes('seq="3"'));
	assert.ok(nextA.content.includes("大家补充一下"));
	assert.ok(nextA.content.includes('seq="4"'));
	assert.ok(!nextA.content.includes("我建议先做 A"));
	assert.ok(!nextA.content.includes("请先说你的方案"));
});

test("group history keeps newest messages, archives complete old ones, and export merges both", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const exportDir = tempDir("pi-herdr-agent-export-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const { pi } = await setup({ hc, agentDir, exportDir, groupHistoryMaxBytes: 700 });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(pi, { name: "长历史", join: false });
	await addMember(pi, gid, "5e6f70", "主持人");
	const bodies = [1, 2, 3, 4].map((index) => `MSG-${index}-` + "x".repeat(180));
	for (const body of bodies) {
		await pi.tools
			.get("agent_ops")!
			.execute("call", { action: "send", id: gid, message: body }, undefined, undefined, context());
	}
	const doc = hc.docs.get(groupDocName(gid))?.value as any;
	assert.ok(doc.messages.length >= 1 && doc.messages.length < 4);
	assert.equal(doc.messages.at(-1).seq, 4);
	assert.equal(doc.messages.at(-1).body, bodies[3]);
	assert.ok(doc.archive);
	assert.ok(doc.archive.through >= 1);
	assert.ok(doc.archive.path === groupArchivePath(agentDir, gid));
	const archived = readArchivedMessages(doc.archive.path);
	assert.equal(archived.length, doc.archive.through);
	assert.equal(archived[0]!.body, bodies[0]);
	for (const message of archived) {
		assert.ok(bodies.includes(message.body));
	}
	assert.ok(doc.messages.every((message: any) => message.body === bodies[message.seq - 1]));

	// 子成员被触发时看到归档截断提示和保留窗口内的最新消息。
	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	await addMember(pi, gid, "aaaa", "新人");
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(60);
	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "@aaaa 看一下" }, undefined, undefined, context());
	await flush(60);
	const injected = groupMessages(childA.pi, GROUP_MESSAGE).at(-1);
	assert.ok(injected);
	assert.match(
		injected.content,
		new RegExp(`<truncated count="${doc.archive.through}" path="${doc.archive.path.replace(/\\/g, "\\\\")}"/>`),
	);
	assert.ok(!injected.content.includes("MSG-1-"));
	assert.ok(injected.content.includes("看一下"));

	// /group 命令（人看）含群名、导出文件到 Temp/exportDir，包含全部消息。
	const handler = pi.commands.get("group")!;
	const entryText = (): string => {
		const data = pi.entries.at(-1)?.data as { lines?: { text: string }[] } | undefined;
		return (data?.lines ?? []).map((line) => line.text).join("\n");
	};
	// `/group` 无参数默认等价 /group list。
	await handler("", context());
	assert.ok(entryText().includes("长历史"));
	assert.ok(entryText().includes("群列表"));
	await handler("list", context());
	assert.ok(entryText().includes("长历史"));
	await handler(`show ${gid}`, context());
	assert.ok(entryText().includes("长历史"));
	assert.ok(entryText().includes("owner"));
	await handler(`history ${gid} 2`, context());
	const histData = pi.entries.at(-1)?.data as { lines?: { text: string }[] } | undefined;
	const histText = (histData?.lines ?? []).map((line) => line.text).join("\n");
	assert.ok(histText.includes("MSG-4-"));
	assert.ok(histText.includes(doc.archive.path));
	assert.ok(/#4\s+.*→/.test(histText), histText);
	await handler(`export ${gid}`, context());
	const exportData = pi.entries.at(-1)?.data as { lines?: { text: string }[] } | undefined;
	const exportLine = exportData?.lines?.find((line) => line.text.includes(".md"))?.text ?? "";
	const actualPath = exportLine.replace(/^文件\s+/, "").trim();
	assert.ok(actualPath.endsWith(".md") && statSync(actualPath).isFile(), JSON.stringify(exportData));
	const content = readFileSync(actualPath, "utf8");
	assert.ok(content.startsWith("# "), content.slice(0, 200));
	assert.ok(content.includes("### #"), content.slice(0, 400));
	assert.ok(content.includes("→"), content.slice(0, 400));
	assert.ok(content.includes("长历史"));
	for (const body of bodies) assert.ok(content.includes(body));
	// 模型可见的 show 不含群名。
	const shown = await groupTool(pi).execute("call", { action: "show", group: gid }, undefined, undefined, context());
	assert.ok(!toolResultText(shown).includes("长历史"));
	await childA.pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, context());
});

test("group_ops list and /group list scope to own groups; /group list-all shows all groups", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	const other = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await other.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const own = await createGroup(root.pi, { name: "本群" });
	const foreign = await createGroup(other.pi, { name: "外群" });
	await flush(60);

	const rootList = toolResultText(
		await groupTool(root.pi).execute("call", { action: "list" }, undefined, undefined, context()),
	);
	assert.ok(rootList.includes(own), rootList);
	assert.ok(!rootList.includes(foreign), rootList);
	const otherList = toolResultText(
		await groupTool(other.pi).execute("call", { action: "list" }, undefined, undefined, context()),
	);
	assert.ok(otherList.includes(foreign), otherList);
	assert.ok(!otherList.includes(own), otherList);

	const handler = root.pi.commands.get("group")!;
	const entryText = (): string => {
		const data = root.pi.entries.at(-1)?.data as { lines?: { text: string }[] } | undefined;
		return (data?.lines ?? []).map((line) => line.text).join("\n");
	};
	await handler("", context());
	assert.ok(entryText().includes("群列表"));
	assert.ok(entryText().includes("本群"));
	assert.ok(!entryText().includes("外群"));
	await handler("list", context());
	assert.ok(entryText().includes("本群"));
	assert.ok(!entryText().includes("外群"));
	await handler("list-all", context());
	assert.ok(entryText().includes("全部群聊"));
	assert.ok(entryText().includes("本群"));
	assert.ok(entryText().includes("外群"));
});

test("members in a group never auto-destroy; owner shutdown deletes group; member termination leaves", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { join: false });
	await addMember(root.pi, gid, "bbbb");
	await addMember(root.pi, gid, "aaaa");
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).owner, "bbbb");

	let scheduled = 0;
	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1", PI_AGENT_DESTROY_TIME: "1" },
		schedule: () => {
			scheduled += 1;
			return () => undefined;
		},
	});
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(60);
	await childA.pi.emit("agent_settled", { type: "agent_settled" }, context());
	await flush(60);
	assert.equal(scheduled, 0);

	// 成员正常退出 → 自动退群，群还在。
	await childA.pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, context());
	await flush(60);
	const afterLeave = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(afterLeave.members.length, 1);
	assert.ok(afterLeave.members.some((member: any) => member.id === "bbbb"));
	assert.equal((hc.docs.get(memberStateDocName("aaaa"))?.value as any)?.groups?.[gid], undefined);

	// /reload 不清理群；建群者不是群主，/new 也不删别人的群。
	await root.pi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, context());
	assert.ok(hc.docs.get(groupDocName(gid))?.value);
	await root.pi.emit("session_shutdown", { type: "session_shutdown", reason: "new" }, context());
	assert.ok(hc.docs.get(groupDocName(gid))?.value);

	// 建群者把自己加入并指定为群主；根切会话导致 id 变化 → 群主删除自己的群。
	const root2 = await setup({ hc, agentDir });
	await root2.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await addMember(root2.pi, gid, "5e6f70");
	await groupTool(root2.pi).execute(
		"call",
		{ action: "owner", group: gid, id: "5e6f70" },
		undefined,
		undefined,
		context(),
	);
	await root2.pi.emit("session_shutdown", { type: "session_shutdown", reason: "new" }, context());
	await flush(60);
	assert.equal(hc.docs.get(groupDocName(gid))?.value, null);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid], undefined);
});

test("quiet group notifies owner once when all members stop with no pending mention", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const { pi } = await setup({ hc, agentDir });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(pi, { join: false });
	await addMember(pi, gid, "5e6f70");
	await pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "没人被 @" }, undefined, undefined, context());
	await flush(60);
	await pi.emit("agent_settled", { type: "agent_settled" }, context());
	await flush(60);
	const notices = groupMessages(pi, GROUP_MESSAGE);
	assert.equal(notices.length, 1);
	assert.equal((notices[0]!.details as any).notice, "idle");
	assert.equal((notices[0]!.details as any).source, "stopped");
	assert.match(notices[0]!.content, /<group_notice kind="idle">/);
	assert.match(notices[0]!.content, /All group members have stopped\. No member is mentioned\./);
	assert.equal(groupMessages(pi, GROUP_NOTICE).length, 0);
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).ownerNotifiedSeq, 1);

	await pi.emit("agent_settled", { type: "agent_settled" }, context());
	await flush(60);
	assert.equal(groupMessages(pi, GROUP_MESSAGE).length, 1);
});

test("group_ops enforces creator/owner/member permissions and group send ignores type", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		...groupTerminals(),
		terminal({ address: "t12", name: "outsider", parent: "t4m", labels: { "pi.agent": "cccc" } }),
	];
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { name: "perm", join: false });
	await addMember(root.pi, gid, "aaaa");
	await addMember(root.pi, gid, "bbbb");

	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1" },
	});
	const childB = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "bbbb", PI_AGENT_DEPTH: "1" },
	});
	const childC = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" },
	});
	for (const child of [childA, childB, childC]) {
		await child.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	}
	await flush(60);

	// aaaa 是第一个进群的，自动成为群主；bbbb 只是普通成员。
	const denied = await groupTool(childB.pi).execute(
		"call",
		{ action: "add", group: gid, id: "cccc" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(denied), new RegExp(`^Error: you are not the owner or creator of group '${gid}'\\.$`));

	const deniedOwner = await groupTool(childB.pi).execute(
		"call",
		{ action: "owner", group: gid, id: "bbbb" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(deniedOwner), new RegExp(`^Error: you are not the owner or creator of group '${gid}'\\.$`));

	const removeOwner = await groupTool(root.pi).execute(
		"call",
		{ action: "remove", group: gid, id: "aaaa" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(removeOwner), new RegExp(`^Error: the owner cannot be removed from group '${gid}'\\.$`));

	const outsiderShow = await groupTool(childC.pi).execute(
		"call",
		{ action: "show", group: gid },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(outsiderShow), new RegExp(`^Error: you are not a member of group '${gid}'\\.$`));

	const outsiderShowRoot = await groupTool(root.pi).execute(
		"call",
		{ action: "show", group: gid },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(outsiderShowRoot), new RegExp(`^group ${gid}`));

	// 建群者和群主不是成员时都不能发群消息；只有成员能发。
	const rootSend = await root.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "hello" }, undefined, undefined, context());
	assert.match(toolResultText(rootSend), new RegExp(`^Error: you are not a member of group '${gid}'\\.$`));

	const ownerSend = await childA.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "hello", type: "ask" }, undefined, undefined, context());
	assert.match(toolResultText(ownerSend), new RegExp(`^Sent to group ${gid}\\. Triggered none\\.$`));
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).pendingMentions.length, 0);

	const outsiderSend = await childC.pi.tools
		.get("agent_ops")!
		.execute("call", { action: "send", id: gid, message: "hi" }, undefined, undefined, context());
	assert.match(toolResultText(outsiderSend), new RegExp(`^Error: you are not a member of group '${gid}'\\.$`));

	// 建群者可以指定群主（转给成员 bbbb）。
	const transfer = await groupTool(root.pi).execute(
		"call",
		{ action: "owner", group: gid, id: "bbbb" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(transfer), new RegExp(`^Set owner of group ${gid} to bbbb\\.$`));
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).owner, "bbbb");
});

test("mentioning an offline roster member resumes its pi session; failure removes the member", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const sessionDir = tempDir("pi-herdr-agent-sessions-");
	const sessionFile = join(sessionDir, "2026-01-01T00-00-00-000Z_pi-aaaa.jsonl");
	writeFileSync(
		sessionFile,
		[
			{ type: "session", id: "pi-aaaa", cwd: "D:\\repo", timestamp: "2026-01-01T00:00:00.000Z" },
			{ type: "model_change", provider: "p", modelId: "m" },
			{ type: "thinking_level_change", thinkingLevel: "high" },
		]
			.map((line) => JSON.stringify(line))
			.join("\n"),
	);
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const { pi } = await setup({ hc, agentDir, sessionDir });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(pi, { join: false });
	await addMember(pi, gid, "aaaa");
	await addMember(pi, gid, "5e6f70");
	await addMember(pi, gid, "bbbb");

	// aaaa 终端消失但仍在成员表里：group_ops send 显式 mentions 触发时自动 resume。
	hc.terminals = hc.terminals.filter((face) => face.address !== "t10");
	const sent = await groupTool(pi).execute(
		"call",
		{ action: "send", group: gid, message: "回来", mentions: ["aaaa"] },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(sent), new RegExp(`^Sent to group ${gid}\\. Triggered aaaa\\.$`));
	const run = hc.callsOf("run").at(-1)?.params;
	assert.ok(run);
	assert.ok((run.argv as string[]).includes("pi-aaaa"));
	assert.equal(run.env.PI_AGENT_ID, "aaaa");
	assert.ok((hc.docs.get(groupDocName(gid))?.value as any).members.some((member: any) => member.id === "aaaa"));

	// 没有会话可 resume：按终止退群，结果没有 trigger 它。
	hc.run = async () => {
		throw new HcError("spawn_failed", "cannot start");
	};
	hc.terminals = hc.terminals.filter((face) => face.address !== "t11");
	const sentB = await groupTool(pi).execute(
		"call",
		{ action: "send", group: gid, message: "回来", mentions: ["bbbb"] },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(sentB), new RegExp(`^Sent to group ${gid}\\. Triggered none\\.$`));
	assert.ok(!(hc.docs.get(groupDocName(gid))?.value as any).members.some((member: any) => member.id === "bbbb"));
});

test("hard-killing a member or the owner updates the group through terminal watchers", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { join: false });
	await addMember(root.pi, gid, "aaaa");
	await addMember(root.pi, gid, "bbbb");
	const ownerA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1" },
	});
	const memberB = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "bbbb", PI_AGENT_DEPTH: "1" },
	});
	await ownerA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await memberB.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(70);

	// 成员 bbbb 终端结束：群主 aaaa 的观察者把它移出群。
	hc.terminals = hc.terminals.map((t) => (t.address === "t11" ? { ...t, state: "finished" as const } : t));
	hc.emit("finished", "t11");
	await flush(70);
	const afterMemberGone = hc.docs.get(groupDocName(gid))?.value as any;
	assert.ok(afterMemberGone);
	assert.ok(!afterMemberGone.members.some((member: any) => member.id === "bbbb"));
	assert.ok(afterMemberGone.members.some((member: any) => member.id === "aaaa"));

	// 另起一个群验证「群主终端结束 → 在线成员观察者删群，且观察者自己收到 disbanded 通知」。
	hc.terminals = [
		...hc.terminals,
		terminal({ address: "t12", name: "owner2", parent: "t4m", labels: { "pi.agent": "cccc" } }),
		terminal({ address: "t13", name: "member2", parent: "t4m", labels: { "pi.agent": "dddd" } }),
	];
	const gid2 = await createGroup(root.pi, { join: false });
	await addMember(root.pi, gid2, "cccc");
	await addMember(root.pi, gid2, "dddd");
	const owner2 = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" },
	});
	const member2 = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "dddd", PI_AGENT_DEPTH: "1" },
	});
	await owner2.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await member2.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(70);

	hc.terminals = hc.terminals.map((t) => (t.address === "t12" ? { ...t, state: "finished" as const } : t));
	hc.emit("finished", "t12");
	await flush(50);
	assert.equal(hc.docs.get(groupDocName(gid2))?.value, null);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid2], undefined);
	// 由成员观察者删除群时，观察者自己也要收到 disbanded 通知（不触发新轮）。
	const disbanded = groupMessages(member2.pi, GROUP_NOTICE).find((entry) => entry.details.kind === "disbanded");
	assert.ok(disbanded);
	assert.match(disbanded.content, /The group owner stopped and the group was deleted\./);
	assert.deepEqual(
		member2.pi.messages.find((entry) => entry.message.customType === GROUP_NOTICE)?.options,
		{ deliverAs: "followUp", triggerTurn: false },
	);
});

test("group_ops schema exposes create roster, send mentions, and add spawn parameters", async () => {
	const { pi } = await setup();
	const schema = pi.tools.get("group_ops")?.parameters as {
		properties: Record<string, { description?: string }>;
	};
	const group = pi.tools.get("group_ops") as unknown as { promptGuidelines?: string[] };
	assert.deepEqual(Object.keys(schema.properties).sort(), [
		"action",
		"cwd",
		"destroy_time",
		"group",
		"id",
		"join",
		"members",
		"mentions",
		"message",
		"model",
		"name",
		"owner",
		"role",
		"thinking",
	]);
	assert.match(schema.properties.join.description ?? "", /Defaults to true/);
	assert.match(schema.properties.mentions.description ?? "", /mention on send/);
	assert.match(schema.properties.name.description ?? "", /must be 1-32 chars of a-z, 0-9/);
	assert.match(schema.properties.name.description ?? "", /unique among running agents/);
	assert.match(schema.properties.model.description ?? "", /started by add/);
	assert.match(schema.properties.thinking.description ?? "", /started by add/);
	assert.match(schema.properties.destroy_time.description ?? "", /started by add/);
	assert.equal(schema.properties.cwd.description, undefined);
	assert.equal(group.promptGuidelines?.length, 1);
});

test("group_ops prompt copy clarifies field rules, errors, and list pluralization", () => {
	const { declarations, system, results } = piHerdrAgentPrompt;
	assert.match(declarations.groupOps.parameters.name, /^Group name for create \(display only\)\./);
	assert.ok(!/Display only\.$/.test(declarations.groupOps.parameters.name));
	assert.match(declarations.groupOps.parameters.members, /Each must be running\./);
	assert.match(system.guidelines.groupOps, /with a notice after everyone stops/);
	assert.equal(results.errors.noGroupId(), "could not allocate an unused group id.");
	assert.equal(results.errors.noId(), "could not allocate an unused agent id.");
	assert.equal(
		results.errors.spawnWithId(),
		"id cannot be combined with name, model, thinking, cwd, or destroy_time.",
	);
	assert.equal(results.groupListRow("g12345", "none", 1, 1), "g12345 — owner none · 1 member · 1 message");
	assert.equal(results.groupListRow("g12345", "aaaa", 2, 0), "g12345 — owner aaaa · 2 members · 0 messages");
});

test("group_ops create joins creator as owner by default and supports join, owner, and members", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = [
		...groupTerminals(),
		terminal({ address: "t12", name: "outsider", parent: "t4m", labels: { "pi.agent": "cccc" } }),
	];
	const { pi } = await setup({ hc, agentDir });
	await pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const group = groupTool(pi);

	// 默认 join=true：建群者自动入群并成为群主，直接收到管理信息（不含群名）。
	const created = await group.execute(
		"call",
		{ action: "create", name: "默认群" },
		undefined,
		undefined,
		context(),
	);
	const gid = groupIdOfResult(created);
	const doc = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(doc.owner, "5e6f70");
	assert.deepEqual(doc.members, [{ id: "5e6f70", name: "root" }]);
	assert.equal(doc.rosterVersion, 2);
	assert.equal(doc.createdBy, "5e6f70");
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].owner, "5e6f70");
	await flush(60);
	const management = groupMessages(pi, GROUP_MANAGEMENT).at(-1)!;
	assert.match(management.content, new RegExp(`<group_management group="${gid}" owner="5e6f70">`));
	assert.ok(management.content.includes('<you id="5e6f70"'));
	assert.ok(!management.content.includes("默认群"));
	assert.deepEqual(
		pi.messages.find((entry) => entry.message.customType === GROUP_MANAGEMENT)?.options,
		{ deliverAs: "followUp", triggerTurn: false },
	);
	assert.deepEqual((hc.docs.get(memberStateDocName("5e6f70"))?.value as any).groups[gid], {
		seenSeq: 0,
		rosterVersion: doc.rosterVersion,
	});

	// join=false 且无成员：允许空群，建群者不入群。
	const createdEmpty = await group.execute(
		"call",
		{ action: "create", join: false, name: "空群" },
		undefined,
		undefined,
		context(),
	);
	const emptyId = groupIdOfResult(createdEmpty);
	const emptyDoc = hc.docs.get(groupDocName(emptyId))?.value as any;
	assert.equal(emptyDoc.owner, undefined);
	assert.deepEqual(emptyDoc.members, []);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[emptyId].owner, undefined);
	const managementCount = groupMessages(pi, GROUP_MANAGEMENT).length;
	await flush(60);
	assert.equal(groupMessages(pi, GROUP_MANAGEMENT).length, managementCount);

	// 建群时原子加入成员并指定 owner；重复 id 去重。
	const createdRoster = await group.execute(
		"call",
		{ action: "create", join: false, name: "初始", owner: "bbbb", members: ["aaaa", "bbbb", "aaaa"] },
		undefined,
		undefined,
		context(),
	);
	const rosterId = groupIdOfResult(createdRoster);
	const rosterDoc = hc.docs.get(groupDocName(rosterId))?.value as any;
	assert.equal(rosterDoc.owner, "bbbb");
	assert.deepEqual(
		rosterDoc.members.map((member: any) => [member.id, member.name]),
		[
			["aaaa", "kid"],
			["bbbb", "helper"],
		],
	);
	assert.equal(rosterDoc.rosterVersion, 3);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[rosterId].owner, "bbbb");
	assert.ok((hc.docs.get(memberStateDocName("aaaa"))?.value as any).groups[rosterId]);
	assert.ok((hc.docs.get(memberStateDocName("bbbb"))?.value as any).groups[rosterId]);

	// 默认加入的建群者也可以把 owner 指定给另一个人。
	const createdOwnerOther = await group.execute(
		"call",
		{ action: "create", owner: "bbbb", members: ["bbbb", "aaaa"] },
		undefined,
		undefined,
		context(),
	);
	const otherId = groupIdOfResult(createdOwnerOther);
	const otherDoc = hc.docs.get(groupDocName(otherId))?.value as any;
	assert.equal(otherDoc.owner, "bbbb");
	assert.deepEqual(
		otherDoc.members.map((member: any) => member.id),
		["5e6f70", "bbbb", "aaaa"],
	);
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[otherId].owner, "bbbb");
	await flush(60);
	assert.ok(groupMessages(pi, GROUP_MANAGEMENT).at(-1)!.content.includes('owner="bbbb"'));

	// join=false 未指定 owner 时，第一个成员成为群主。
	const firstMember = await group.execute(
		"call",
		{ action: "create", join: false, members: ["aaaa", "bbbb"] },
		undefined,
		undefined,
		context(),
	);
	const firstId = groupIdOfResult(firstMember);
	assert.equal((hc.docs.get(groupDocName(firstId))?.value as any).owner, "aaaa");

	// 校验失败不留下半成品群。
	const groupsBefore = Object.keys((hc.docs.get("gr.index")?.value as any).groups).length;
	const badOwner = await group.execute(
		"call",
		{ action: "create", join: false, members: ["aaaa"], owner: "bbbb" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(badOwner), "Error: owner 'bbbb' must be a member of the group.");
	const badMember = await group.execute(
		"call",
		{ action: "create", members: ["dddd"] },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(badMember), "Error: agent 'dddd' is not running.");
	assert.equal(Object.keys((hc.docs.get("gr.index")?.value as any).groups).length, groupsBefore);
});

test("group_ops add without id starts an idle member with spawn options and falls back to first member owner", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { join: false });

	const added = await groupTool(root.pi).execute(
		"call",
		{
			action: "add",
			group: gid,
			name: "alice",
			role: "主持讨论",
			model: "p/m2",
			thinking: "low",
			cwd: "sub",
			destroy_time: 42,
		},
		undefined,
		undefined,
		context(),
	);
	const text = toolResultText(added);
	assert.match(text, new RegExp(`^Added [0-9a-f]{6} to group ${gid}\\. [0-9a-f]{6} is now the group owner\\.$`));
	const aliceId = String(added.details.id);
	assert.equal(added.details.name, "alice");
	const run = hc.callsOf("run").at(-1)!.params;
	const argv = run.argv as string[];
	assert.ok(argv.includes(`pi-${aliceId}`));
	assert.ok(argv.includes("--model") && argv.includes("p/m2"));
	assert.ok(argv.includes("--thinking") && argv.includes("low"));
	assert.equal(run.name, "alice");
	assert.equal(run.cwd, "D:\\repo\\sub");
	assert.equal(run.env.PI_AGENT_DESTROY_TIME, "42");
	// 闲置成员没有初始 ask；只有入群触发的 group_sync。
	const aliceEntries = parseInboxMessages(hc.docs.get(inboxDocName(aliceId))?.value)
		.map((entry) => parseInboxEntry(entry.text))
		.filter(Boolean);
	assert.equal(aliceEntries.length, 1);
	assert.equal(aliceEntries[0]!.kind, "group_sync");
	const docAfterSpawn = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(docAfterSpawn.owner, aliceId);
	const aliceMember = docAfterSpawn.members.find((member: any) => member.id === aliceId);
	assert.equal(aliceMember.name, "alice");
	assert.equal(aliceMember.role, "主持讨论");
	assert.equal((hc.docs.get("gr.index")?.value as any).groups[gid].owner, aliceId);
	await flush(60);

	// id 与创建参数不能同用；未知群/权限错误在拉起前拒绝。
	const runCount = hc.callsOf("run").length;
	const withIdAndSpawn = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, id: "aaaa", name: "bad" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(
		toolResultText(withIdAndSpawn),
		"Error: id cannot be combined with name, model, thinking, cwd, or destroy_time.",
	);
	const unknownGroup = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: "gfffff", name: "bad" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(unknownGroup), "Error: no group with id 'gfffff'.");
	assert.equal(hc.callsOf("run").length, runCount);

	// 普通成员不能往群里加人；建群者可以，并可直接加已有 agent。
	const memberGid = await createGroup(root.pi, {
		join: false,
		owner: "bbbb",
		members: ["aaaa", "bbbb"],
	});
	const memberA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_DEPTH: "1" },
	});
	await memberA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await flush(60);
	const denied = await groupTool(memberA.pi).execute(
		"call",
		{ action: "add", group: memberGid, name: "newbie" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(denied), `Error: you are not the owner or creator of group '${memberGid}'.`);
	const rootExisting = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: memberGid, id: "cccc", role: "外部" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(rootExisting), `Error: agent 'cccc' is not running.`);
});

test("group_ops add uses the same agent naming rule as the agent tool", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { join: false });

	const runCount = hc.callsOf("run").length;
	const rejected = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, name: "老张" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(
		toolResultText(rejected),
		"Error: invalid name '老张': use 1-32 chars of a-z, 0-9, '.', '_' or '-'.",
	);
	assert.equal(hc.callsOf("run").length, runCount);

	const added = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, name: "lao-zhang", role: "主持" },
		undefined,
		undefined,
		context(),
	);
	const text = toolResultText(added);
	assert.match(text, new RegExp(`^Added [0-9a-f]{6} to group ${gid}\\.`));
	const id = String(added.details.id);
	assert.equal(added.details.name, "lao-zhang");
	const run = hc.callsOf("run").at(-1)!.params;
	const argv = run.argv as string[];
	assert.equal(argv[argv.indexOf("--name") + 1], "lao-zhang");
	assert.equal(run.name, "lao-zhang", "群成员名同时是 hc 终端名 / tab 名");
	assert.equal(run.env.PI_AGENT_NAME, "lao-zhang");
	const doc = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(doc.members.find((member: any) => member.id === id).name, "lao-zhang");
});

test("group_ops add spawn failure leaves no membership behind and kills the terminal if the group vanishes", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, {});
	const before = structuredClone(hc.docs.get(groupDocName(gid))?.value);
	const realRun = hc.run.bind(hc);
	hc.run = async () => {
		throw new HcError("spawn_failed", "cannot start");
	};
	const failed = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, name: "alice", role: "主持" },
		undefined,
		undefined,
		context(),
	);
	assert.match(toolResultText(failed), /^Error: /);
	const after = hc.docs.get(groupDocName(gid))?.value as any;
	assert.deepEqual(after.members, (before as any).members);
	assert.equal(after.owner, (before as any).owner);
	assert.equal(after.rosterVersion, (before as any).rosterVersion);
	assert.equal(hc.callsOf("kill").length, 0);

	// 启动期间群被删除：子终端必须被回收。
	hc.run = async (params) => {
		const result = await realRun(params);
		await hc.docSet(groupDocName(gid), null, hc.docs.get(groupDocName(gid))!.version);
		return result;
	};
	const vanished = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, name: "bob", role: "主持" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(vanished), `Error: no group with id '${gid}'.`);
	assert.equal(hc.callsOf("kill").length, 1);
	assert.equal(hc.callsOf("kill")[0]!.params.terminal, "t10");
});

test("group_ops send triggers explicit mentions and merges body mentions", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	const childB = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "bbbb", PI_AGENT_NAME: "helper", PI_AGENT_DEPTH: "1" },
	});
	const outsider = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "cccc", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { name: "群发送" });
	await addMember(root.pi, gid, "aaaa", "A");
	await addMember(root.pi, gid, "bbbb", "B");
	for (const child of [childA, childB, outsider]) {
		await child.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	}
	await flush(60);

	const sent = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid, message: "开场", mentions: ["aaaa", "bbbb"] },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(sent), `Sent to group ${gid}. Triggered aaaa, bbbb.`);
	const doc1 = hc.docs.get(groupDocName(gid))?.value as any;
	assert.equal(doc1.head, 1);
	assert.deepEqual(doc1.messages[0].mentions, ["aaaa", "bbbb"]);
	assert.equal(doc1.messages[0].body, "开场");
	await flush(60);
	const chatA = groupMessages(childA.pi, GROUP_MESSAGE).at(-1)!;
	assert.ok(chatA.content.includes('seq="1"'));
	assert.ok(chatA.content.includes(`Reply with group_ops send using group="${gid}".`));
	assert.deepEqual(
		childA.pi.messages.find((entry) => entry.message.customType === GROUP_MESSAGE)?.options,
		{ deliverAs: "followUp", triggerTurn: true },
	);
	assert.ok(!chatA.content.includes("Use mentions to trigger members."));
	assert.equal(groupMessages(childB.pi, GROUP_MESSAGE).length, 1);

	// 去重、trim、自己 mention 自己忽略。
	const deduped = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid, message: "补充", mentions: [" aaaa ", "aaaa", "5e6f70"] },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(deduped), `Sent to group ${gid}. Triggered aaaa.`);
	const doc2 = hc.docs.get(groupDocName(gid))?.value as any;
	assert.deepEqual(doc2.messages.at(-1).mentions, ["aaaa"]);

	// 显式 mentions 与正文 @ 合并去重。
	const merged = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid, message: "请看 @bbbb", mentions: ["aaaa", "aaaa"] },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(merged), `Sent to group ${gid}. Triggered aaaa, bbbb.`);
	const doc3 = hc.docs.get(groupDocName(gid))?.value as any;
	assert.deepEqual(doc3.messages.at(-1).mentions, ["aaaa", "bbbb"]);

	// 显式 mentions 含非成员：报错且不写入消息。
	const headBefore = doc3.head;
	const badMention = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid, message: "bad", mentions: ["cccc"] },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(badMention), `Error: agent 'cccc' is not a member of group '${gid}'.`);
	assert.equal((hc.docs.get(groupDocName(gid))?.value as any).head, headBefore);

	// 非成员不能发群消息；缺参错误。
	const outsiderSend = await groupTool(outsider.pi).execute(
		"call",
		{ action: "send", group: gid, message: "hi" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(outsiderSend), `Error: you are not a member of group '${gid}'.`);
	const noMessage = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(noMessage), "Error: message is required for send.");
	const noGroup = await groupTool(root.pi).execute(
		"call",
		{ action: "send", message: "x" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(noGroup), "Error: group is required for send.");

	// 没有 mention 时结果明确写出 Triggered none。
	const silent = await groupTool(root.pi).execute(
		"call",
		{ action: "send", group: gid, message: "安静" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(silent), `Sent to group ${gid}. Triggered none.`);
});


test("default agent names are hidden in TUI labels and collapsed labels omit ids", () => {
	assert.equal(agentLabel("aaaa", "alice"), "alice (aaaa)");
	assert.equal(agentLabel("aaaa", "alice", false), "alice");
	assert.equal(agentLabel("aaaa", "aaaa"), "aaaa");
	assert.equal(agentLabel("aaaa", "π - workspace"), "aaaa");
	assert.equal(agentLabel("aaaa", "(root)"), "aaaa");
	assert.equal(groupLabel("g12345", "方案评审"), "方案评审 (g12345)");
	assert.equal(groupLabel("g12345", "方案评审", false), "方案评审");
	assert.equal(groupLabel("g12345", undefined, false), "g12345");
	assert.equal(meaningfulAgentName("aaaa", "π - root"), undefined);
	assert.equal(meaningfulAgentName("aaaa", "  "), undefined);
	assert.equal(meaningfulAgentName("aaaa", "主持人"), "主持人");
});

test("group management merges rapid roster changes into one card with all changes and no names", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir, managementDebounceMs: 30 });
	const childA = await setup({
		hc,
		agentDir,
		managementDebounceMs: 30,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	const childB = await setup({
		hc,
		agentDir,
		managementDebounceMs: 30,
		env: { PI_AGENT_ID: "bbbb", PI_AGENT_NAME: "helper", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await childB.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());

	const created = await groupTool(root.pi).execute(
		"call",
		{ action: "create", join: false, owner: "aaaa", members: ["aaaa"] },
		undefined,
		undefined,
		context(),
	);
	const gid = groupIdOfResult(created);
	await waitUntil(() => groupMessages(childA.pi, GROUP_MANAGEMENT).length >= 1);
	await flush(60);
	const firstMg = groupMessages(childA.pi, GROUP_MANAGEMENT);
	assert.equal(firstMg.length, 1);
	assert.match(firstMg[0]!.content, /<changes>/);
	assert.match(firstMg[0]!.content, new RegExp(`<change action="created" by="5e6f70" owner="aaaa"/>`));
	assert.ok(!firstMg[0]!.content.includes("name="));
	assert.ok(!firstMg[0]!.content.includes("kid"));
	assert.equal((firstMg[0]!.details as any).changes[0].action, "created");
	assert.equal((firstMg[0]!.details as any).groupName, undefined);

	// 快速连续变更：add bbbb(role) + role aaaa(role) + owner bbbb；30ms 合并窗口内只发一张最新管理卡。
	const mgBefore = groupMessages(childA.pi, GROUP_MANAGEMENT).length;
	const actions = [
		{ action: "add", group: gid, id: "bbbb", role: "负责实现\n第二行" },
		{ action: "role", group: gid, id: "aaaa", role: "主持" },
		{ action: "owner", group: gid, id: "bbbb" },
	];
	for (const args of actions) {
		const result = await groupTool(root.pi).execute("call", args, undefined, undefined, context());
		assert.ok(!toolResultText(result).startsWith("Error:"), toolResultText(result));
	}
	await waitUntil(() => groupMessages(childA.pi, GROUP_MANAGEMENT).length >= mgBefore + 1);
	await flush(80);
	const mergedList = groupMessages(childA.pi, GROUP_MANAGEMENT);
	assert.equal(mergedList.length, mgBefore + 1);
	const merged = mergedList.at(-1)!;
	assert.match(merged.content, /<group_management group="g[a-f0-9]{5}" owner="bbbb">/);
	assert.ok(!merged.content.includes("name="));
	assert.ok(!merged.content.includes("kid"));
	assert.ok(!merged.content.includes("helper"));
	assert.ok(merged.content.includes("负责实现"));
	assert.ok(merged.content.includes("主持"));
	assert.match(merged.content, /<change action="member_added" by="5e6f70" id="bbbb">/);
	assert.match(merged.content, /<change action="role_set" by="5e6f70" id="aaaa">/);
	assert.match(merged.content, /<change action="owner_set" by="5e6f70" id="bbbb"\/>/);
	const changeActions = (merged.details as any).changes.map((change: any) => change.action);
	assert.deepEqual(changeActions, ["member_added", "role_set", "owner_set"]);
	const details = merged.details as any;
	assert.deepEqual(details.members.map((member: any) => member.id), ["aaaa", "bbbb"]);
	assert.equal(details.members.find((member: any) => member.id === "bbbb").role, "负责实现\n第二行");
	assert.equal(details.members.find((member: any) => member.id === "aaaa").role, "主持");
	assert.equal(details.members.find((member: any) => member.id === "bbbb").name, "helper");
	assert.ok(merged.details.changes.find((change: any) => change.action === "member_added").name === "helper");
});

test("group model-visible messages omit agent names and tool results use ids only", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir });
	const childA = await setup({
		hc,
		agentDir,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const created = await groupTool(root.pi).execute(
		"call",
		{ action: "create", name: "机密群名" },
		undefined,
		undefined,
		context(),
	);
	const gid = groupIdOfResult(created);
	assert.equal(toolResultText(created), `Created group ${gid}.`);
	await flush(50);
	const added = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, id: "bbbb", role: "角色B" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(added), `Added bbbb to group ${gid}.`);
	const addedA = await groupTool(root.pi).execute(
		"call",
		{ action: "add", group: gid, id: "aaaa", role: "角色A" },
		undefined,
		undefined,
		context(),
	);
	assert.equal(toolResultText(addedA), `Added aaaa to group ${gid}.`);
	const shown = await groupTool(root.pi).execute("call", { action: "show", group: gid }, undefined, undefined, context());
	const showText = toolResultText(shown);
	assert.ok(showText.includes("- aaaa: 角色A"));
	assert.ok(showText.includes("- bbbb: 角色B"));
	assert.ok(!showText.includes("kid"));
	assert.ok(!showText.includes("helper"));
	assert.ok(!showText.includes("机密群名"));
	await root.pi.tools.get("group_ops")!.execute(
		"call",
		{ action: "send", group: gid, message: "hello", mentions: ["aaaa"] },
		undefined,
		undefined,
		context(),
	);
	await flush(80);
	const chat = groupMessages(childA.pi, GROUP_MESSAGE).at(-1)!;
	assert.ok(chat.content.includes('seq="1" from="5e6f70"'));
	assert.ok(!/name="/.test(chat.content));
	assert.ok(!chat.content.includes("机密群名"));
	const mgmt = groupMessages(childA.pi, GROUP_MANAGEMENT).at(-1)!;
	assert.ok(!/name="/.test(mgmt.content));
	assert.ok(!mgmt.content.includes("kid"));
	assert.ok(!mgmt.content.includes("helper"));
	assert.ok(!mgmt.content.includes("机密群名"));
});

test("idle notice injects unread group history to the owner before the notice", async () => {
	cleanupGroupDirs();
	const agentDir = tempDir("pi-herdr-agent-groups-");
	const hc = new FakeHc({ events: true });
	hc.terminals = groupTerminals();
	const root = await setup({ hc, agentDir, managementDebounceMs: 0 });
	const childA = await setup({
		hc,
		agentDir,
		managementDebounceMs: 0,
		env: { PI_AGENT_ID: "aaaa", PI_AGENT_NAME: "kid", PI_AGENT_DEPTH: "1" },
	});
	await root.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	await childA.pi.emit("session_start", { type: "session_start", reason: "startup" }, context());
	const gid = await createGroup(root.pi, { name: "静默测试" });
	await addMember(root.pi, gid, "aaaa", "成员");
	await flush(60);
	// 群主先发一条自己的消息，再由成员发一条不 mention 群主的消息并停止。
	await root.pi.tools.get("group_ops")!.execute(
		"call",
		{ action: "send", group: gid, message: "群主自己的开场" },
		undefined,
		undefined,
		context(),
	);
	await childA.pi.tools.get("group_ops")!.execute(
		"call",
		{ action: "send", group: gid, message: "成员发出的历史消息" },
		undefined,
		undefined,
		context(),
	);
	await flush(60);
	await childA.pi.emit("agent_settled", { type: "agent_settled" }, context());
	await waitUntil(() =>
		groupMessages(root.pi, GROUP_MESSAGE).some((entry) => (entry.details as any).notice === "idle"),
	);
	await flush(60);
	const chats = groupMessages(root.pi, GROUP_MESSAGE);
	assert.equal(chats.length, 1, "history and idle notice should be one merged card");
	const chat = chats[0]!;
	assert.ok(chat.content.includes("成员发出的历史消息"));
	assert.ok(!chat.content.includes("群主自己的开场"));
	assert.ok(chat.content.includes(`<group_messages group="${gid}">`));
	assert.ok(chat.content.includes('<group_notice kind="idle">'));
	assert.ok(chat.content.includes("All group members have stopped. No member is mentioned."));
	assert.equal((chat.details as any).notice, "idle");
	assert.equal((chat.details as any).source, "stopped");
	assert.equal((chat.details as any).you.id, "5e6f70");
	assert.equal(groupMessages(root.pi, GROUP_NOTICE).length, 0);
	assert.deepEqual(
		root.pi.messages.find((entry) => entry.message.customType === GROUP_MESSAGE)?.options,
		{ deliverAs: "followUp", triggerTurn: true },
	);
	const gp = hc.docs.get(memberStateDocName("5e6f70"))?.value as any;
	assert.equal(gp.groups[gid].seenSeq, 2);
	assert.ok(!chats.some((entry) => entry.content.includes("静默测试")));
});


test("group TUI call lines prioritize targets, collapse names, and show ids when expanded", () => {
	const theme: any = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const collapsed: any = { expanded: false, keyHint: () => "ctrl+o to expand" };
	const expanded: any = { expanded: true, keyHint: () => "ctrl+o to expand" };
	const resolveGroupName = (id: string) => (id === "g12345" ? "方案评审" : undefined);
	const resolveName = (id: string) =>
		id === "aaaa" ? "alice" : id === "bbbb" ? "bob" : undefined;

	const sendCall = createGroupOpsRenderCall(resolveGroupName, resolveName)(
		{ action: "send", group: "g12345", message: "hello", mentions: ["aaaa", "bbbb"] },
		theme,
		collapsed,
	)
		.render(120)
		.map((line) => line.trim());
	assert.equal(sendCall[0], "group_ops send [@alice @bob] · 方案评审");
	assert.ok(sendCall.some((line) => line === "hello"));

	const sendExpanded = createGroupOpsRenderCall(resolveGroupName, resolveName)(
		{ action: "send", group: "g12345", message: "hello", mentions: ["aaaa", "bbbb"] },
		theme,
		expanded,
	)
		.render(120)
		.map((line) => line.trim());
	assert.equal(sendExpanded[0], "group_ops send [@alice (aaaa) @bob (bbbb)] · 方案评审 (g12345)");

	const addCall = createGroupOpsRenderCall(resolveGroupName, resolveName)(
		{ action: "add", group: "g12345", id: "aaaa" },
		theme,
		collapsed,
	)
		.render(120)
		.map((line) => line.trim());
	assert.equal(addCall[0], "group_ops add alice · 方案评审");

	const addExpanded = createGroupOpsRenderCall(resolveGroupName, resolveName)(
		{ action: "add", group: "g12345", id: "aaaa" },
		theme,
		expanded,
	)
		.render(120)
		.map((line) => line.trim());
	assert.equal(addExpanded[0], "group_ops add alice (aaaa) · 方案评审 (g12345)");

	const unknownCall = createGroupOpsRenderCall(resolveGroupName, resolveName)(
		{ action: "send", group: "gzzzzz", message: "hello" },
		theme,
		collapsed,
	)
		.render(120)
		.map((line) => line.trim());
	assert.equal(unknownCall[0], "group_ops send gzzzzz");

	const agentRenderers = createAgentLaunchRenderers(() => undefined);
	const launchLines = agentRenderers
		.renderCall!({ name: "alice", prompt: "主持" }, theme, collapsed)
		.render(120)
		.map((line) => line.trim());
	assert.equal(launchLines[0], "agent alice");
	assert.ok(launchLines.some((line) => line === "主持"));

	const hidden = groupOpsResultRenderer(
		{ content: [{ type: "text", text: "Sent to group g12345. Triggered aaaa." }], details: { action: "send", group: "g12345" } } as any,
		{ expanded: false } as any,
		theme as any,
		{ isError: false } as any,
	);
	assert.equal(hidden.render(80).filter((line) => line.trim()).length, 0);
	const errorLine = groupOpsResultRenderer(
		{ content: [{ type: "text", text: "Error: bad" }], details: { action: "send", error: "bad" } } as any,
		{ expanded: false } as any,
		theme as any,
		{ isError: true } as any,
	).render(80).join("\n");
	assert.ok(errorLine.includes("Error: bad"));
	const otherLine = groupOpsResultRenderer(
		{ content: [{ type: "text", text: "Added aaaa to group g12345." }], details: { action: "add" } } as any,
		{ expanded: false } as any,
		theme as any,
		{ isError: false } as any,
	).render(80).join("\n");
	assert.ok(otherLine.includes("Added aaaa to group g12345."));
});

test("group message TUI emphasizes source/senders/targets, bold #seq and #! notice, blank lines, and collapse ids", () => {
	const bolded = new Set<string>();
	const theme: any = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => {
			bolded.add(text);
			return text;
		},
	};
	const message = {
		customType: GROUP_MESSAGE,
		content: "<group_messages>xml</group_messages>",
		display: true,
		details: {
			groupId: "g12345",
			groupName: "方案评审",
			owner: "aaaa",
			you: { id: "bbbb", name: "bob" },
			source: "mention",
			members: [
				{ id: "aaaa", name: "alice" },
				{ id: "bbbb", name: "bob" },
			],
			messages: [
				{ seq: 2, from: "aaaa", name: "alice", at: 0, body: "先做接口", mentions: ["bbbb"] },
				{ seq: 3, from: "bbbb", name: "bob", at: 0, body: "同意", mentions: [] },
			],
			notice: "idle",
		},
	};
	const card = groupMessageRenderer(
		message as any,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const rawLines = card.render(120);
	const bodyRaw = rawLines.find((line) => line.includes("先做接口")) ?? "";
	assert.equal(bodyRaw.indexOf("│"), 1, `quote rail should be flush after card padding: ${JSON.stringify(bodyRaw)}`);
	const lines = rawLines.map((line) => line.trim());
	const header = lines.find((line) => line.includes("group_message")) ?? "";
	assert.ok(
		header.includes("mention") &&
			header.includes("alice → @you") &&
			header.includes("2 new") &&
			!header.includes("bob"),
		lines.join("\n"),
	);
	assert.ok(!header.includes("方案评审") && !header.includes("g12345"), header);
	assert.ok(lines.includes("#2  alice · owner → @you"), lines.join("\n"));
	assert.ok(lines.includes("#3  bob → (no mention)"), lines.join("\n"));
	assert.ok(lines.includes("│ 先做接口"), lines.join("\n"));
	assert.ok(lines.includes("│ 同意"), lines.join("\n"));
	const idx2 = lines.findIndex((line) => line.startsWith("#2"));
	const idx3 = lines.findIndex((line) => line.startsWith("#3"));
	assert.ok(lines.slice(idx2 + 1, idx3).includes(""), "messages should be separated by a blank line");
	assert.ok(
		lines.includes("#!  All group members have stopped. No member is mentioned."),
		lines.join("\n"),
	);
	const noticeIndex = lines.findIndex((line) => line.startsWith("#!"));
	assert.ok(noticeIndex > 0 && lines[noticeIndex - 1] === "", "notice should be preceded by a blank line");
	assert.ok(bolded.has("#2") && bolded.has("#3") && bolded.has("#!"), [...bolded].join(","));
	assert.ok(!lines.some((line) => line.includes("<group_message")), lines.join("\n"));

	const expandedCard = groupMessageRenderer(
		message as any,
		{ expanded: true, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const expandedLines = expandedCard.render(120).map((line) => line.trim());
	const expandedHeader = expandedLines.find((line) => line.includes("group_message")) ?? "";
	assert.ok(
		expandedHeader.includes("mention") &&
			expandedHeader.includes("alice (aaaa) → @you") &&
			!expandedHeader.includes("bob (bbbb)"),
		expandedLines.join("\n"),
	);
	assert.ok(expandedLines.includes("#2  alice (aaaa) · owner → @you"), expandedLines.join("\n"));
	assert.ok(expandedLines.includes("#3  bob (bbbb) → (no mention)"), expandedLines.join("\n"));
	assert.ok(expandedLines.includes("│ 先做接口"), expandedLines.join("\n"));

	// 群主 stopped 触发的合并卡：头行只显示 stopped + 数量，不列发送方；没有 mention 时也显示 #! 行。
	const idleCard = groupMessageRenderer(
		{
			...message,
			details: {
				...message.details,
				you: { id: "aaaa", name: "alice" },
				source: "stopped",
				messages: [
					{ seq: 2, from: "aaaa", name: "alice", at: 0, body: "开场", mentions: [] },
					{ seq: 3, from: "bbbb", name: "bob", at: 0, body: "回复", mentions: [] },
				],
				notice: "idle",
			},
		} as any,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const idleLines = idleCard.render(120).map((line) => line.trim());
	const idleHeader = idleLines.find((line) => line.includes("group_message")) ?? "";
	assert.equal(idleHeader, "group_message  stopped · 2 new");
	assert.ok(idleLines.some((line) => line.startsWith("#!")), idleLines.join("\n"));

	// 多行正文：内部空行保留为 │ 轨道，不与消息之间的真空白混淆。
	const multiLine = groupMessageRenderer(
		{
			...message,
			details: {
				...message.details,
				source: "stopped",
				messages: [
					{ seq: 2, from: "aaaa", name: "alice", at: 0, body: "第一段\n\n第二段", mentions: [] },
					{ seq: 3, from: "bbbb", name: "bob", at: 0, body: "回复", mentions: [] },
				],
				notice: undefined,
			},
		} as any,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const multiLines = multiLine.render(120).map((line) => line.trim());
	const m2 = multiLines.findIndex((line) => line.startsWith("#2"));
	const m3 = multiLines.findIndex((line) => line.startsWith("#3"));
	const between = multiLines.slice(m2 + 1, m3);
	assert.ok(between.includes("│ 第一段"), between.join("|"));
	assert.ok(between.includes("│"), between.join("|"));
	assert.ok(between.includes("│ 第二段"), between.join("|"));
	assert.ok(between.includes(""), "messages separated by a real blank line");

	// 只有 stopped 通知：不打印原始 XML，只保留头行 + #! 行。
	const stoppedOnly = groupMessageRenderer(
		{
			...message,
			content: '<group_messages group="g12345">\n  <group_notice kind="idle">\n    All group members have stopped. No member is mentioned.\n  </group_notice>\n</group_messages>',
			details: {
				groupId: "g12345",
				you: { id: "bbbb", name: "bob" },
				source: "stopped",
				notice: "idle",
				members: [],
				messages: [],
			},
		} as any,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const stoppedLines = stoppedOnly.render(120).map((line) => line.trim());
	assert.equal(
		stoppedLines.find((line) => line.includes("group_message")),
		"group_message  stopped",
		stoppedLines.join("\n"),
	);
	assert.ok(
		stoppedLines.includes("#!  All group members have stopped. No member is mentioned."),
		stoppedLines.join("\n"),
	);
	assert.ok(!stoppedLines.some((line) => line.includes("<group_messages")), stoppedLines.join("\n"));

	const managementData = {
		customType: GROUP_MANAGEMENT,
		content: "<group_management/>",
		display: true,
		details: {
			groupId: "g12345",
			groupName: "方案评审",
			owner: "aaaa",
			you: { id: "aaaa", name: "alice", role: "主持" },
			members: [
				{ id: "aaaa", name: "alice", role: "主持" },
				{ id: "bbbb", name: "bob", role: "实现" },
			],
			changes: [
				{
					version: 1,
					at: 0,
					action: "member_added",
					by: "aaaa",
					id: "bbbb",
					name: "bob",
					role: "实现\n第二行",
				},
			],
		},
	};
	const management = groupManagementRenderer(
		managementData as any,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const ml = management.render(120).map((line) => line.trim());
	const mlHeader = ml.find((line) => line.includes("group_management")) ?? "";
	assert.ok(
		mlHeader.includes("方案评审") &&
			mlHeader.includes("owner alice") &&
			mlHeader.includes("1 change") &&
			!mlHeader.includes("←") &&
			!mlHeader.includes("(g12345)"),
		ml.join("\n"),
	);
	assert.ok(ml.includes("│ + member added  bob — 实现"), ml.join("\n"));
	assert.ok(ml.some((line) => line.includes("│") && line.includes("第二行")), ml.join("\n"));
	assert.ok(ml.includes("│ members  2"), ml.join("\n"));
	assert.ok(ml.includes("│   ★ alice · owner · you — 主持"), ml.join("\n"));
	assert.ok(ml.includes("│   · bob — 实现"), ml.join("\n"));

	const managementExpanded = groupManagementRenderer(
		managementData as any,
		{ expanded: true, outputPad: 0, keyHint: () => "ctrl+o to expand" } as any,
		theme as any,
	)!;
	const mle = managementExpanded.render(120).map((line) => line.trim());
	assert.ok(
		mle.some((line) => line.includes("group_management") && line.includes("方案评审 (g12345)") && line.includes("owner alice (aaaa)")),
		mle.join("\n"),
	);
	assert.ok(mle.includes("│   ★ alice (aaaa) · owner · you — 主持"), mle.join("\n"));
	assert.ok(mle.includes("│   · bob (bbbb) — 实现"), mle.join("\n"));
});


test("/group command entry renders tree-like rows and message direction segments", () => {
	const theme: any = {
		fg: (_token: string, text: string) => text,
		bold: (text: string) => text,
		bg: (_token: string, text: string) => text,
	};
	const entry = {
		customType: GROUP_COMMAND_ENTRY,
		data: {
			lines: [
				{ text: "群列表 · 1 个", tone: "accent" },
				{ text: "" },
				{
					text: "▌ 方案评审 · g1a2b3  owner alice (aaaa) · 2 人 · 12 条",
					segments: [
						{ text: "▌ ", tone: "borderAccent" },
						{ text: "方案评审", tone: "text", bold: true },
						{ text: " · g1a2b3", tone: "muted" },
					],
					right: [
						{ text: "owner ", tone: "dim" },
						{ text: "alice (aaaa)", tone: "text", bold: true },
						{ text: " · 2 人 · 12 条", tone: "muted" },
					],
				},
				{
					text: "#3  alice (aaaa) · owner → @bob (bbbb)",
					segments: [
						{ text: "#3", tone: "accent", bold: true },
						{ text: "  " },
						{ text: "alice (aaaa)", tone: "text", bold: true },
						{ text: " · owner", tone: "accent", bold: true },
						{ text: " → ", tone: "accent", bold: true },
						{ text: "@bob (bbbb)", tone: "text", bold: true },
					],
				},
			],
		},
	};
	const box = groupCommandEntryRenderer(entry as any, {} as any, theme)!;
	const rendered = box.render(80);
	assert.ok(rendered.every((line) => line.length <= 80));
	const joined = rendered.join("\n");
	assert.ok(joined.includes("▌ 方案评审 · g1a2b3"));
	assert.ok(joined.includes("owner alice (aaaa) · 2 人 · 12 条"));
	assert.ok(joined.includes("#3  alice (aaaa) · owner → @bob (bbbb)"));
});
