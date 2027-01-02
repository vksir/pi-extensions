import assert from "node:assert/strict";
import { test } from "node:test";

import { ACTIVITY_CHANNELS, createActivityView } from "../extensions/lib/activity.ts";

const STORE_KEY = Symbol.for("vksir.pi-cron.jobs");
let moduleSeq = 0;

interface FakePi {
	on: (event: string, handler: (...args: unknown[]) => unknown) => () => void;
	events: {
		emit: (channel: string, data: unknown) => void;
		on: (channel: string, handler: (data: unknown) => void) => () => void;
	};
	registerTool: (definition: any) => void;
	registerCommand: (name: string, options: any) => void;
	registerEntryRenderer: () => void;
	registerMessageRenderer: () => void;
	appendEntry: (type: string, data: unknown) => void;
	sendMessage: (message: any, options?: unknown) => void;
	getSettings: () => Record<string, unknown>;
	commands: Map<string, any>;
	sent: Array<{ message: any; options?: unknown }>;
	entries: Array<{ type: string; data: unknown }>;
	emit: (event: string, ...args: unknown[]) => Promise<void>;
}

function fakePi(): FakePi {
	const handlers = new Map<string, Set<(...args: unknown[]) => unknown>>();
	const eventHandlers = new Map<string, Set<(data: unknown) => void>>();
	const commands = new Map<string, any>();
	const sent: FakePi["sent"] = [];
	const entries: FakePi["entries"] = [];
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
	const pi: FakePi = {
		on(event, handler) {
			const set = handlers.get(event) ?? new Set();
			handlers.set(event, set);
			set.add(handler);
			return () => set.delete(handler);
		},
		events,
		registerTool() {},
		registerCommand(name, options) {
			commands.set(name, options);
		},
		registerEntryRenderer() {},
		registerMessageRenderer() {},
		appendEntry(type, data) {
			entries.push({ type, data });
		},
		sendMessage(message, options) {
			sent.push({ message, options });
		},
		getSettings: () => ({}),
		commands,
		sent,
		entries,
		async emit(event, ...args) {
			for (const handler of handlers.get(event) ?? []) await handler(...args);
		},
	};
	return pi;
}

function context(): Record<string, unknown> {
	return {
		mode: "tui",
		isIdle: () => true,
		ui: { select: async () => undefined },
	};
}

test("cron 在 bg 忙时只记 backlog，空闲后补一条", async () => {
	delete (globalThis as Record<symbol, unknown>)[STORE_KEY];
	const { default: cronExtension } = await import(`../extensions/pi-cron.ts?run=${moduleSeq++}`);
	const pi = fakePi();
	cronExtension(pi as never);

	const activity = createActivityView(pi as never);
	const ctx = context();
	await pi.emit("session_start", { type: "session_start" }, ctx);

	// 先让整棵树忙起来：cron 创建循环任务时不应立即注入。
	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
	const command = pi.commands.get("cron");
	assert.ok(command);
	await command.handler("1m Say CRON-WAKE exactly.", ctx);

	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(pi.sent.length, 0);
	assert.equal(activity.state.cronScheduled, 1);
	assert.equal(activity.state.cronPending, 1);

	// bg 结束：活动状态变空闲，补跑一条。
	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 0, services: 0 });
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(pi.sent.length, 1);
	assert.equal(pi.sent[0]!.message.customType, "pi-cron");
	assert.match(String(pi.sent[0]!.message.content), /CRON-WAKE exactly\./);
	assert.equal(activity.state.cronPending, 0);

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
	delete (globalThis as Record<symbol, unknown>)[STORE_KEY];
});

test("Esc 中止的 settle 丢弃 backlog，不补跑", async () => {
	delete (globalThis as Record<symbol, unknown>)[STORE_KEY];
	const { default: cronExtension } = await import(`../extensions/pi-cron.ts?run=${moduleSeq++}`);
	const pi = fakePi();
	cronExtension(pi as never);
	const activity = createActivityView(pi as never);
	const ctx = context();
	await pi.emit("session_start", { type: "session_start" }, ctx);

	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
	await pi.commands.get("cron").handler("1m Say NEVER.", ctx);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(activity.state.cronPending, 1);

	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, ctx);
	assert.equal(activity.state.cronPending, 0);

	pi.events.emit(ACTIVITY_CHANNELS.bg, { running: 0, services: 0 });
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(pi.sent.length, 0);

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
	delete (globalThis as Record<symbol, unknown>)[STORE_KEY];
});

test("cron 触发消息使用 XML 信封，并可还原 prompt 原文", async () => {
	const { framePrompt, unframePrompt } = await import("../extensions/lib/cron/presentation.ts");
	const recurring = framePrompt({
		id: "abcd1234",
		cron: "* * * * *",
		prompt: "sleep 3",
		recurring: true,
		fireCount: 2,
	});
	assert.equal(
		recurring,
		[
			'<cron_job id="abcd1234" cron="* * * * *" fire="2">',
			"  <content>",
			"    sleep 3",
			"  </content>",
			"  <note>",
			"    Delivered by a scheduled cron job. Cancel this job only when the prompt's stated completion condition is met.",
			"  </note>",
			"</cron_job>",
		].join("\n"),
	);
	assert.equal(unframePrompt(recurring), "sleep 3");

	const once = framePrompt({
		id: "beef0001",
		cron: "*/5 * * * *",
		prompt: "line one\n\nline three",
		recurring: false,
		fireCount: 1,
	});
	assert.match(once, /<note>\n {4}Delivered by a scheduled cron job\. Run the prompt below\.\n {2}<\/note>/);
	assert.match(once, / {4}line one\n\n {4}line three/);
	assert.equal(unframePrompt(once), "line one\n\nline three");
	assert.equal(unframePrompt("plain text"), "plain text");
});
