import assert from "node:assert/strict";
import { test } from "node:test";

import { ACTIVITY_CHANNELS } from "../extensions/lib/activity.ts";

type SettleHandler = (event: { aborted?: boolean }, ctx: { mode: string }) => Promise<void> | void;

interface Setup {
	/** 触发已注册的 agent_settled handler，并等通知的 setTimeout 落地。 */
	fire: (options?: { aborted?: boolean; mode?: string }) => Promise<void>;
	/** 扩展被 enabled: false 关掉时不会注册 handler。 */
	hasHandler: () => boolean;
	/** handler 期间写进 stdout 的转义序列（即通知报文），取后不清零。 */
	oscWrites: () => string[];
	/** 发布一个活动源快照。 */
	emit: (channel: string, data: unknown) => void;
	/** 还原 stdout、platform 与环境变量。 */
	restore: () => void;
}

/**
 * pi-notify 在 default() 里读环境并注册 handler；带 cache-busting 地重新导入
 * 模块，保证每个 setup 拿到干净的注册流程。
 */
let moduleSeq = 0;
async function setup(settings: Record<string, unknown> = {}): Promise<Setup> {
	// 本进程可能带着 herdr 的环境变量，先摘掉再导入，让 inHerdrEnv 按否处理。
	const herdrEnvKeys = ["HERDR_ENV", "HERDR_TAB_ID", "HERDR_BIN_PATH", "HC_TERMINAL_ID", "PI_AGENT_ID"] as const;
	const savedEnv = new Map(herdrEnvKeys.map((k) => [k, process.env[k]]));
	for (const k of herdrEnvKeys) delete process.env[k];

	const { default: notifyExtension } = await import(`../extensions/pi-notify.ts?run=${moduleSeq++}`);

	const handlers = new Map<string, SettleHandler>();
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
		on: (event: string, handler: SettleHandler) => {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
		getSettings: () => settings,
		events,
	};
	notifyExtension(pi as never);

	// 本机是 Windows，真通知走 powershell + BurntToast；测试里改成 linux，让
	// notify 走可观测的 OSC 777 路径，报文从假 stdout 写出里捕获。
	const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { value: "linux" });
	const kittyWindowId = process.env.KITTY_WINDOW_ID;
	delete process.env.KITTY_WINDOW_ID;

	const chunks: string[] = [];
	const originalWrite = process.stdout.write;
	process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
		const text = String(chunk);
		// 只拦截 OSC 报文；其它输出（包括 node:test reporter）必须原样转发，
		// 否则 process 隔离下测试事件会被吞掉。
		if (text.includes("]")) {
			chunks.push(text);
			return true;
		}
		return originalWrite.call(process.stdout, chunk as string, ...(rest as any[]));
	}) as typeof process.stdout.write;

	return {
		hasHandler: () => handlers.has("agent_settled"),
		async fire({ aborted = false, mode = "tui" } = {}) {
			chunks.length = 0;
			await handlers.get("agent_settled")?.({ aborted }, { mode });
			await new Promise((resolve) => setTimeout(resolve, 5));
		},
		oscWrites: () => chunks.filter((chunk) => chunk.includes("\x1b]")),
		emit: (channel, data) => events.emit(channel, data),
		restore() {
			process.stdout.write = originalWrite;
			Object.defineProperty(process, "platform", platformDescriptor);
			if (kittyWindowId !== undefined) process.env.KITTY_WINDOW_ID = kittyWindowId;
			for (const [k, v] of savedEnv) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		},
	};
}

test("enabled: false 时不注册 agent_settled", async () => {
	const t = await setup({ extensionSetting: { "pi-notify": { enabled: false } } });
	try {
		assert.equal(t.hasHandler(), false);
		await t.fire();
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("没有活动源时 settle 照常通知", async () => {
	const t = await setup();
	try {
		await t.fire();
		const writes = t.oscWrites();
		assert.equal(writes.length, 1);
		assert.match(writes[0]!, /\x1b\]777;notify;/);
		assert.match(writes[0]!, /Task Completed/);
	} finally {
		t.restore();
	}
});

test("有限 bg 任务仍在跑时 settle 不通知", async () => {
	const t = await setup();
	try {
		t.emit(ACTIVITY_CHANNELS.bg, { running: 1, services: 0 });
		await t.fire();
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("正在工作的子代理仍算任务 working，settle 不通知", async () => {
	const t = await setup();
	try {
		t.emit(ACTIVITY_CHANNELS.children, { working: 1, live: 1 });
		await t.fire();
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("idle 子代理只保活，不压完成通知", async () => {
	const t = await setup();
	try {
		t.emit(ACTIVITY_CHANNELS.children, { working: 0, live: 1 });
		await t.fire();
		assert.equal(t.oscWrites().length, 1);
	} finally {
		t.restore();
	}
});

test("bg service 不参与 working，settle 照常通知", async () => {
	const t = await setup();
	try {
		t.emit(ACTIVITY_CHANNELS.bg, { running: 0, services: 1 });
		await t.fire();
		assert.equal(t.oscWrites().length, 1);
	} finally {
		t.restore();
	}
});

test("待触发的 cron 仍在跑时 settle 不通知", async () => {
	const t = await setup();
	try {
		t.emit(ACTIVITY_CHANNELS.cron, { pending: 1, scheduled: 1 });
		await t.fire();
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("herdr 子 agent 会话的 settle 不通知", async () => {
	const t = await setup();
	try {
		process.env.PI_AGENT_ID = "abcd";
		await t.fire();
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("aborted 的 settle 不通知（既有行为）", async () => {
	const t = await setup();
	try {
		await t.fire({ aborted: true });
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});

test("非 TUI 模式不通知（既有行为）", async () => {
	const t = await setup();
	try {
		await t.fire({ mode: "rpc" });
		assert.deepEqual(t.oscWrites(), []);
	} finally {
		t.restore();
	}
});
