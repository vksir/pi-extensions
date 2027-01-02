import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	HcError,
	type HcAttachHandlers,
	type HcAttachParams,
	type HcAttachStream,
	type HcClient,
	type HcLabelParams,
	type HcListParams,
	type HcReadParams,
	type HcReadResult,
	type HcRunParams,
	type HcRunResult,
	type HcSendParams,
	type HcSendResult,
	type HcTerminal,
	type HcWaitParams,
	type HcWaitResult,
} from "../extensions/lib/hc.ts";
import { OutputRing } from "../extensions/lib/terminal/output-ring.ts";
import { plainText } from "../extensions/lib/terminal/plain-text.ts";
import { AltScreenTracker } from "../extensions/lib/terminal/alt-screen.ts";
import { waitFor, type TerminalWait } from "../extensions/lib/terminal/output-wait.ts";
import { diffByJoinedPrefix, diffNewLines } from "../extensions/lib/terminal/snapshot-diff.ts";
import { TerminalBroker, type TerminalTrack } from "../extensions/lib/terminal/broker.ts";
import {
	TerminalError,
	TerminalService,
	buildWait,
	resolveOwnerId,
	rootIdOf,
	windowInfo,
} from "../extensions/lib/terminal-service.ts";
import { piHerdrTerminalPrompt } from "../extensions/prompt/pi-herdr-terminal.ts";

// ─── 小工具 ───

function terminal(address: string, overrides: Partial<HcTerminal> = {}): HcTerminal {
	return {
		address,
		argv: [],
		cwd: "D:\\repo",
		name: null,
		labels: {},
		parent: null,
		state: "live",
		status: null,
		turn: 0,
		title: "",
		pid: 1000,
		foreground: { argv: ["sh"], cwd: "D:\\repo", name: "sh", pid: 1000 },
		cols: 120,
		rows: 30,
		exit_code: null,
		reason: null,
		...overrides,
	};
}

class FakeStream implements HcAttachStream {
	readonly channel: number;
	readonly address: string;
	readonly handlers: HcAttachHandlers;
	private readonly hc: FakeHc;
	closed = false;
	constructor(hc: FakeHc, address: string, channel: number, handlers: HcAttachHandlers) {
		this.hc = hc;
		this.address = address;
		this.channel = channel;
		this.handlers = handlers;
	}
	emitData(data: string | Uint8Array): void {
		if (this.closed) return;
		const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
		// 首帧/重绘 paint（0x18 ESC[!p...）替换整屏，不是追加文本
		if (text.startsWith("\x18\x1b[!p")) this.hc.raw.set(this.address, text);
		else this.hc.raw.set(this.address, (this.hc.raw.get(this.address) ?? "") + text);
		const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
		this.handlers.onData(bytes);
	}
	emitClose(reason: unknown): void {
		if (this.closed) return;
		this.closed = true;
		this.handlers.onClose?.(reason);
	}
	emitLost(reason: string): void {
		if (this.closed) return;
		this.closed = true;
		this.handlers.onLost?.(reason);
	}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.hc.streams.delete(this);
	}
}

class FakeHc implements HcClient {
	readonly calls: { method: string; params: any }[] = [];
	terminals: HcTerminal[] = [];
	readonly streams = new Set<FakeStream>();
	readonly attachParams: HcAttachParams[] = [];
	nextChannel = 1;
	nextId = 1;
	readonly raw = new Map<string, string>();
	onAttach?: (params: HcAttachParams, stream: FakeStream) => void;
	onSend?: (params: HcSendParams) => void | Promise<void>;
	onKeys?: (params: { terminal: string; keys: string[] }) => void | Promise<void>;
	onRead?: (params: HcReadParams, snapshot: HcReadResult) => HcReadResult;

	record(method: string, params: unknown): void {
		this.calls.push({ method, params });
	}

	add(t: HcTerminal): HcTerminal {
		this.terminals = this.terminals.filter((x) => x.address !== t.address);
		this.terminals.push(t);
		return t;
	}

	call(method: string): any[] {
		return this.calls.filter((c) => c.method === method);
	}

	async run(params: HcRunParams): Promise<HcRunResult> {
		this.record("run", params);
		const id = this.nextId++;
		const pid = 1000 + id;
		const t = terminal(`t${id}`, {
			argv: params.argv,
			cwd: params.cwd ?? "D:\\repo",
			name: params.name ?? null,
			labels: { ...(params.labels ?? {}) },
			parent: params.parent ?? null,
			pid,
			foreground: { argv: ["sh"], cwd: params.cwd ?? "D:\\repo", name: "sh", pid },
		});
		this.add(t);
		return { ...t, output: null, wait: null };
	}

	async send(params: HcSendParams): Promise<HcSendResult> {
		this.record("send", params);
		await this.onSend?.(params);
		return { started: null, status: null, turn: 0, wait: null };
	}

	async wait(params: HcWaitParams): Promise<HcWaitResult> {
		this.record("wait", params);
		return { terminal: params.terminal, ended: true, reason: "status", status: null, turn: 0, exit_code: null, signal: null, from: null, children: [] };
	}

	async get(name: string): Promise<HcTerminal> {
		this.record("get", { terminal: name });
		const found = this.terminals.find((t) => t.address === name || t.name === name);
		if (!found) throw new HcError("not_found", `no terminal "${name}"`);
		return found;
	}

	async list(params?: HcListParams): Promise<HcTerminal[]> {
		this.record("list", params ?? {});
		return this.terminals.filter((t) => {
			if (!params?.all && t.state !== "live") return false;
			for (const [key, value] of Object.entries(params?.labels ?? {})) {
				if (t.labels[key] !== value) return false;
			}
			return true;
		});
	}

	snapshot(address: string): HcReadResult {
		const text = plainText(this.raw.get(address) ?? "").replace(/\n+$/, "");
		return { text, complete: true, how: "screen" };
	}

	async read(params: HcReadParams): Promise<HcReadResult> {
		this.record("read", params);
		const snap = this.snapshot(params.terminal);
		if (this.onRead) return this.onRead(params, snap);
		return snap;
	}

	async label(params: HcLabelParams): Promise<HcTerminal> {
		this.record("label", params);
		const t = await this.get(params.terminal);
		for (const [key, value] of Object.entries(params.labels)) {
			if (value === "") delete t.labels[key];
			else t.labels[key] = value;
		}
		return t;
	}

	async keys(params: { terminal: string; keys: string[] }): Promise<unknown> {
		this.record("keys", params);
		await this.onKeys?.(params);
		return { status: null, turn: 0 };
	}

	async kill(address: string): Promise<HcTerminal> {
		this.record("kill", { terminal: address });
		const t = await this.get(address);
		t.state = "finished";
		t.exit_code = 0;
		t.foreground = null;
		this.emitClose(address, { reason: "killed", exit_code: 0 });
		return t;
	}

	async rm(address: string): Promise<unknown> {
		this.record("rm", { terminal: address });
		const t = await this.get(address);
		if (t.state === "live") throw new HcError("live", "terminal is live");
		this.terminals = this.terminals.filter((x) => x.address !== address);
		return {};
	}

	async docGet(name: string) {
		this.record("doc.get", { name });
		return { value: null, version: 0 };
	}

	async docSet(name: string, value: unknown, version: number) {
		this.record("doc.set", { name, value, version });
		return { version: version + 1 };
	}

	async attach(params: HcAttachParams, handlers: HcAttachHandlers): Promise<HcAttachStream> {
		this.record("attach", params);
		this.attachParams.push(params);
		const stream = new FakeStream(this, params.terminal, this.nextChannel++, handlers);
		this.streams.add(stream);
		this.onAttach?.(params, stream);
		return stream;
	}

	close(): void {
		this.record("close", {});
	}

	emit(address: string, data: string | Uint8Array): void {
		for (const stream of [...this.streams]) {
			if (stream.address === address && !stream.closed) stream.emitData(data);
		}
	}

	emitClose(address: string, reason: unknown): void {
		for (const stream of [...this.streams]) {
			if (stream.address === address && !stream.closed) stream.emitClose(reason);
		}
	}

	emitLost(address: string, reason = "connection closed"): void {
		for (const stream of [...this.streams]) {
			if (stream.address === address && !stream.closed) stream.emitLost(reason);
		}
	}
}

const FAST = { initialSettleMs: 2, initialMaxMs: 8, discardQuietMs: 10 };

function setup(overrides: { maxTerminals?: number; ringBytes?: number } = {}) {
	const hc = new FakeHc();
	const dir = mkdtempSync(join(tmpdir(), "pi-terminal-test-"));
	hc.add(terminal("t0", { labels: { "herdr.space": "s1", "herdr.tab": "tab1" } }));
	const broker = new TerminalBroker({
		hc,
		selfAddress: "t0",
		markerRoot: dir,
		ringBytes: overrides.ringBytes,
		...FAST,
	});
	const service = new TerminalService({
		broker,
		selfAddress: "t0",
		maxTerminals: overrides.maxTerminals ?? 8,
	});
	return { hc, dir, broker, service };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ─── 纯函数 ───

test("output ring tracks absolute offsets and skipped bytes", () => {
	const ring = new OutputRing(5);
	ring.append(Buffer.from("abc"));
	assert.equal(ring.end, 3);
	assert.equal(new TextDecoder().decode(ring.since(0).bytes), "abc");
	ring.append(Buffer.from("defgh"));
	assert.equal(ring.end, 8);
	assert.equal(ring.start, 3);
	const from0 = ring.since(0);
	assert.equal(from0.skipped, 3);
	assert.equal(new TextDecoder().decode(from0.bytes), "defgh");
	const from5 = ring.since(5);
	assert.equal(from5.skipped, 0);
	assert.equal(new TextDecoder().decode(from5.bytes), "fgh");
});

test("plain text strips escapes and applies CR / BS / erase-in-line", () => {
	assert.equal(plainText("a\x1b[31mb\x1b[0m\r\nnext"), "ab\nnext");
	assert.equal(plainText("progress 10%\rprogress 100%"), "progress 100%");
	assert.equal(plainText("abc\b\bX"), "aXc");
	assert.equal(plainText("abcdef\r\x1b[K"), "");
	assert.equal(plainText("line1\nline2  \n"), "line1\nline2\n");
});

test("alt-screen tracker handles DEC modes across chunk boundaries", () => {
	const tracker = new AltScreenTracker();
	const bytes = Buffer.from("x\x1b[?1049hfoo\x1b[?1049l y");
	for (let i = 0; i < bytes.length; i++) {
		tracker.write(bytes.subarray(i, i + 1));
		if (i >= 0 && i < bytes.indexOf(0x68) + 1 && i >= 2) {
			// after the h in 1049h
		}
	}
	assert.equal(tracker.active, false);
	const t2 = new AltScreenTracker();
	t2.write(Buffer.from("\x1b[?1049h"));
	assert.equal(t2.active, true);
	t2.write(Buffer.from("drawing"));
	assert.equal(t2.active, true);
	t2.write(Buffer.from("\x1b[?1049l"));
	assert.equal(t2.active, false);
	const t3 = new AltScreenTracker();
	t3.write(Buffer.from("\x1b[?47h"));
	assert.equal(t3.active, true);
	t3.write(Buffer.from("\x1b[?47l"));
	assert.equal(t3.active, false);
});

test("buildWait validates regex and maps quiet/exit/none", () => {
	assert.equal(buildWait({ wait: "none" }, { until: "quiet", timeoutS: 10 }), undefined);
	assert.deepEqual(buildWait({ wait: "quiet", timeout: 2 }, { until: "none", timeoutS: 10 }), {
		until: "quiet",
		timeoutMs: 2000,
	});
	assert.deepEqual(buildWait({ wait: "exit" }, { until: "none", timeoutS: 10 }), { until: "exit", timeoutMs: 10000 });
	assert.deepEqual(buildWait({ match: "(?i)ready" }, { until: "none", timeoutS: 10 }), {
		until: "match",
		pattern: "ready",
		ignoreCase: true,
		timeoutMs: 10000,
	});
	assert.throws(() => buildWait({ match: "(" }, { until: "none", timeoutS: 10 }), TerminalError);
	assert.throws(() => buildWait({ match: "(?i)" }, { until: "none", timeoutS: 10 }), TerminalError);
});

test("prompt copy is structured and follows the shared prompt file conventions", () => {
	assert.match(piHerdrTerminalPrompt.declarations.terminal.description, /shared with the person/);
	assert.match(piHerdrTerminalPrompt.system.snippets.terminal, /shared with the person/);
	assert.equal(piHerdrTerminalPrompt.results.listText([]), '<terminal_list count="0"/>');
	assert.equal(piHerdrTerminalPrompt.results.closed("t7"), '<terminal_result action="close" terminal="t7"/>');
	assert.equal(piHerdrTerminalPrompt.results.leftOut(12), "… 12 characters left out before this");
	assert.equal(piHerdrTerminalPrompt.errors.noTerminal("x"), "no terminal 'x' in this session.");
	const xml = piHerdrTerminalPrompt.results.readText(
		{ terminal: "t7", name: "dev", running: true, foreground: "node", cwd: "/repo" },
		{ action: "read", output: "line1\nline2", screen: false, skipped: 0 },
	);
	assert.equal(
		xml,
		[
			'<terminal_result action="read" terminal="t7" name="dev" state="running node" cwd="/repo">',
			"  <content>",
			"    line1",
			"    line2",
			"  </content>",
			"</terminal_result>",
		].join("\n"),
	);
	const withNotes = piHerdrTerminalPrompt.results.readText(
		{ terminal: "t7", running: true, foregroundUnknown: true },
		{ action: "send", output: "", screen: false, skipped: 5, waited: "timeout", gap: true },
	);
	assert.match(withNotes, /^<terminal_result action="send" terminal="t7" state="running \(this machine can't tell whether a program is in front\)">/);
	assert.match(withNotes, /<note>\n {4}\(output may be missing from a reconnect\)\n {4}… 5 characters left out before this\n {4}\(the wait timed out, still running \(this machine can't tell whether a program is in front\)\)\n {2}<\/note>/);
});

test("rootIdOf and resolveOwnerId follow pi-herdr-agent conventions", () => {
	assert.equal(rootIdOf("0190e6a0-1234-7abc-8def-a7k2f9"), "a7k2f9");
	assert.equal(resolveOwnerId("0190e6a0-1234-7abc-8def-a7k2f9", {}), "a7k2f9");
	assert.equal(resolveOwnerId("whatever", { PI_AGENT_ROOT: "root01" }), "root01");
});

// ─── waitFor ───

function waitHarness() {
	const ring = new OutputRing(1024);
	let ended = false;
	let closed = false;
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const l of [...listeners]) l();
	};
	return {
		terminal: {
			ring,
			get ended() {
				return ended;
			},
			get closed() {
				return closed;
			},
			watch(listener: () => void) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		},
		append(text: string) {
			ring.append(Buffer.from(text));
			notify();
		},
		end() {
			ended = true;
			notify();
		},
		close() {
			closed = true;
			notify();
		},
	};
}

test("waitFor quiet waits until output stays silent", async () => {
	const h = waitHarness();
	const wait: TerminalWait = { until: "quiet", quietMs: 20, timeoutMs: 500 };
	const promise = waitFor(h.terminal, 0, wait);
	setTimeout(() => h.append("a"), 5);
	setTimeout(() => h.append("b"), 12);
	const started = Date.now();
	const why = await promise;
	assert.equal(why, "quiet");
	assert.ok(Date.now() - started >= 25, "quiet timer must reset on each output");
});

test("waitFor match only tests output from the given offset", async () => {
	const h = waitHarness();
	h.append("READY old");
	const pending = waitFor(h.terminal, h.terminal.ring.end, {
		until: "match",
		pattern: "READY",
		ignoreCase: false,
		timeoutMs: 500,
	});
	assert.equal(await Promise.race([pending, sleep(60).then(() => "still-waiting")]), "still-waiting");
	h.append("READY new");
	assert.equal(await pending, "match");
});

test("waitFor timeout is a check-in and exit/closed end waiting", async () => {
	const h = waitHarness();
	assert.equal(await waitFor(h.terminal, 0, { until: "exit", timeoutMs: 10 }), "timeout");
	const exitPending = waitFor(h.terminal, 0, { until: "exit", timeoutMs: 500 });
	setTimeout(() => h.end(), 5);
	assert.equal(await exitPending, "exit");
	const h2 = waitHarness();
	const closedPending = waitFor(h2.terminal, 0, { until: "quiet", quietMs: 500, timeoutMs: 1000 });
	setTimeout(() => h2.close(), 5);
	assert.equal(await closedPending, "closed");
});

test("waitFor honors AbortSignal", async () => {
	const h = waitHarness();
	const controller = new AbortController();
	const pending = waitFor(h.terminal, 0, { until: "quiet", quietMs: 500, timeoutMs: 1000 }, controller.signal);
	controller.abort(new Error("stop"));
	await assert.rejects(pending, /stop/);
});

// ─── Service + broker：增量读取主链路 ───

test("open attaches before command and read returns each byte exactly once", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => {
			stream.emitData("\x18\x1b[!pPROMPT> \x1b[0m");
		};
		hc.onSend = () => {
			hc.emit("t1", "build output\r\nREADY\r\n");
		};
		const opened = await service.open("owner", "D:\\repo", { name: "dev", command: "npm run dev", wait: "none" });
		assert.equal(opened.terminal, "t1");
		assert.match(opened.output, /PROMPT>/);
		assert.match(opened.output, /READY/);
		// 第二次 read 没有新输出：绝不重复返回已读内容
		const again = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(again.output, "");
		assert.equal(again.skipped, 0);
		// 新输出只返回新的
		hc.emit("t1", "more\r\n");
		const next = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(next.output, "more");
		const third = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(third.output, "");
		// labels / parent / keep / no_notify / herdr 继承
		const run = hc.call("run")[0].params;
		assert.deepEqual(run.argv, []);
		assert.equal(run.parent, "t0");
		assert.equal(run.keep, true);
		assert.equal(run.no_notify, true);
		assert.equal(run.name, "dev");
		assert.equal(run.labels["pi.term.owner"], "owner");
		assert.equal(run.labels["pi.term.opener"], "agent");
		// 不再继承 herdr.space/herdr.tab：终端以 parent 子终端显示在下一层级，而不是分屏
		assert.equal(run.labels["herdr.space"], undefined);
		assert.equal(run.labels["herdr.tab"], undefined);
		// observer attach 不开 resize_notifications
		assert.equal(hc.attachParams[0].observe, true);
		assert.equal(hc.attachParams[0].resize_notifications, undefined);
		assert.equal(hc.attachParams[0].history, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("send and keys read from the cursor saved before writing", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		hc.onSend = () => hc.emit("t1", "sent output\r\n");
		hc.onKeys = () => hc.emit("t1", "key echo\r\n");
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" }); // 消费基线
		hc.emit("t1", "before send\r\n");
		const sent = await service.send("owner", { terminal: "t1", text: "ls", wait: "none" });
		assert.equal(sent.output, "before send\nsent output");
		const afterSend = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(afterSend.output, "");
		hc.emit("t1", "more\r\n");
		const keyed = await service.keys("owner", { terminal: "t1", keys: ["ctrl+c"], wait: "none" });
		assert.equal(keyed.output, "more\nkey echo");
		assert.equal((await service.read("owner", { terminal: "t1", wait: "none" })).output, "");
		assert.equal(hc.call("send")[0].params.text, "ls");
		assert.deepEqual(hc.call("keys")[0].params.keys, ["ctrl+c"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("capture does not advance the read cursor and full-screen read returns screen", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		hc.emit("t1", "unread delta\r\n");
		hc.onRead = (params, snap) => {
			if (params.lines === 10) return { text: "SCREEN SNAPSHOT", complete: true, how: "screen" };
			if (params.lines === 0) return { text: "VIM SCREEN", complete: true, how: "screen" };
			return snap;
		};
		const captured = await service.capture("owner", { terminal: "t1", scrollback: 10 });
		assert.equal(captured.output, "SCREEN SNAPSHOT");
		assert.equal(captured.complete, true);
		// capture 不动游标：之前未读的 delta 仍然会被 read 读出
		const read = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(read.output, "unread delta");
		// 全屏：alt-screen 进屏 → read 返回屏幕文本并推进游标；退出后恢复增量
		hc.emit("t1", "\x1b[?1049h");
		const full = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(full.screen, true);
		assert.equal(full.output, "VIM SCREEN");
		assert.equal((await service.read("owner", { terminal: "t1", wait: "none" })).output, "");
		hc.emit("t1", "\x1b[?1049l");
		await service.read("owner", { terminal: "t1", wait: "none" });
		hc.emit("t1", "back to shell\r\n");
		const back = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(back.screen, false);
		assert.match(back.output, /back to shell/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ring overflow reports skipped and never resends the dropped bytes", async () => {
	const { hc, dir, service } = setup({ ringBytes: 8 });
	try {
		hc.onAttach = () => {}; // 等 open 完成后再发
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		hc.emit("t1", "0123456789abcdefghij"); // 20 字节，环只留最后 8
		const read = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(read.output, "cdefghij");
		assert.ok(read.skipped >= 12, `skipped ${read.skipped}`);
		hc.emit("t1", "kl");
		const next = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(next.output, "kl");
		assert.equal(next.skipped, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("read wait match returns only new output and timeout keeps the cursor moving", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		setTimeout(() => hc.emit("t1", "booting\r\nREADY on 3000\r\n"), 10);
		const matched = await service.read("owner", {
			terminal: "t1",
			match: "(?i)ready on \\d+",
			timeout: 1,
		});
		assert.equal(matched.waited, "match");
		assert.equal(matched.output, "booting\nREADY on 3000");
		assert.equal((await service.read("owner", { terminal: "t1", wait: "none" })).output, "");
		const timedOut = await service.read("owner", { terminal: "t1", wait: "quiet", timeout: 0.01 });
		assert.equal(timedOut.waited, "timeout");
		assert.equal(timedOut.output, "");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("scope checks reject pi itself, other owners, and unknown names", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.add(terminal("t5", { labels: { "pi.term.owner": "other", "pi.term.opener": "agent" } }));
		await assert.rejects(service.read("owner", { terminal: "t0", wait: "none" }), /not available/);
		await assert.rejects(service.read("owner", { terminal: "t5", wait: "none" }), /no terminal 't5' in this session\./);
		await assert.rejects(service.read("owner", { terminal: "nope", wait: "none" }), /no terminal 'nope' in this session\./);
		await assert.rejects(service.send("owner", { terminal: "", text: "x" }), /terminal is required/);
		await assert.rejects(service.send("owner", { terminal: "t1", text: "x", match: "(" }), /not a valid/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("agent terminal cap counts only running agent terminals of the owner", async () => {
	const { hc, dir, service } = setup({ maxTerminals: 1 });
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		hc.add(terminal("t9", { labels: { "pi.term.owner": "owner", "pi.term.opener": "person" } }));
		await service.open("owner", "D:\\repo", { wait: "none" });
		await assert.rejects(service.open("owner", "D:\\repo", { wait: "none" }), /at most 1 agent terminals/);
		// 已结束的 agent 终端不计数
		const first = await service.close("owner", { terminal: "t1" });
		assert.equal(first.terminal, "t1");
		await service.open("owner", "D:\\repo", { wait: "none" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("new terminals stay in the parent-child hierarchy (no herdr space/tab labels)", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		await service.open("owner", "D:\\repo", { wait: "none" });
		const run = hc.call("run")[0].params;
		assert.equal(run.parent, "t0");
		assert.equal(run.labels["pi.term.owner"], "owner");
		assert.equal(run.labels["pi.term.opener"], "agent");
		// 不复制 herdr.space/herdr.tab：herdr-app 把带 parent 的子终端像子代理一样列在父级下一层，
		// 而不是在 pi 所在 tab 里分屏
		assert.equal(run.labels["herdr.space"], undefined);
		assert.equal(run.labels["herdr.tab"], undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reconnect discards the new paint, marks gap, and never repeats read content", async () => {
	const { hc, dir, service } = setup();
	try {
		let first = true;
		hc.onAttach = (_params, stream) => {
			if (first) {
				stream.emitData("\x18\x1b[!pinitial screen\r\n");
				first = false;
			} else {
				// 重连后的首帧 paint 是当前屏幕快照（旧内容仍在屏幕上），不是新增输出
				stream.emitData("\x18\x1b[!pinitial screen\r\n");
			}
		};
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		// 断流
		hc.emitLost("t1");
		// 重连：新 attach 发来旧屏 paint，必须丢弃
		setTimeout(() => hc.emit("t1", "new after reconnect\r\n"), 25);
		const read = await service.read("owner", { terminal: "t1", match: "new after reconnect", timeout: 1 });
		assert.equal(read.gap, true);
		assert.equal(read.output, "new after reconnect");
		assert.doesNotMatch(read.output, /REPEATED/);
		const next = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(next.output, "");
		assert.equal(next.gap, undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("overflow repaint frame is discarded instead of entering the incremental ring", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!pinitial\r\n");
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		hc.emit("t1", "\x18\x1b[!pinitial\r\n");
		setTimeout(() => hc.emit("t1", "fresh output\r\n"), 25);
		const read = await service.read("owner", { terminal: "t1", match: "fresh output", timeout: 1 });
		assert.equal(read.gap, true);
		assert.equal(read.output, "fresh output");
		assert.doesNotMatch(read.output, /initial/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reload keeps the same broker cursor: a second service instance reads only new output", async () => {
	const { hc, dir, broker, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!pbase");
		await service.open("owner", "D:\\repo", { wait: "none" });
		await service.read("owner", { terminal: "t1", wait: "none" });
		// 模拟 /reload：新 service 实例复用同一个 broker
		const service2 = new TerminalService({ broker, selfAddress: "t0" });
		hc.emit("t1", "only new\r\n");
		const result = await service2.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(result.output, "only new");
		assert.equal(hc.call("attach").length, 1, "reload must not reattach");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("read marker prevents a new process from repeating the screen of an already-read adopted terminal", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.add(terminal("t7", { labels: { "pi.term.owner": "owner", "pi.term.opener": "person" } }));
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!pOLD SCREEN ALREADY READ");
		// 第一次：正常返回基线并写读标记
		const first = await service.read("owner", { terminal: "t7", wait: "none" });
		assert.match(first.output, /OLD SCREEN ALREADY READ/);
		// 新进程：新 broker（新内存状态），同一 markerRoot
		const hc2 = new FakeHc();
		hc2.terminals = hc.terminals;
		const broker2 = new TerminalBroker({ hc: hc2, selfAddress: "t0", markerRoot: dir, ...FAST });
		const service2 = new TerminalService({ broker: broker2, selfAddress: "t0" });
		hc2.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!pOLD SCREEN ALREADY READ");
		setTimeout(() => hc2.emit("t7", "brand new\r\n"), 25);
		const second = await service2.read("owner", { terminal: "t7", match: "brand new", timeout: 1 });
		assert.equal(second.gap, true);
		assert.equal(second.output, "brand new\n");
		assert.doesNotMatch(second.output, /OLD SCREEN/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("adopt / new / cleanup owner lifecycle", async () => {
	const { hc, dir, service } = setup();
	try {
		// 用户自己开的终端（无 session label）
		hc.add(terminal("t6", { name: "mine" }));
		const adopted = await service.adopt("owner", "t6");
		assert.equal(adopted.labels["pi.term.owner"], "owner");
		assert.equal(adopted.labels["pi.term.opener"], "person");
		// 其他 owner 的终端不可 adopt
		hc.add(terminal("t5", { labels: { "pi.term.owner": "other" } }));
		await assert.rejects(service.adopt("owner", "t5"), /no terminal 't5' in this session/);
		// 新建人工终端
		const person = await service.newPersonTerminal("owner", "D:\\repo");
		assert.equal(person.labels["pi.term.opener"], "person");
		assert.equal(person.parent, "t0");
		// 扩展创建的子终端
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		const opened = await service.open("owner", "D:\\repo", { wait: "none" });
		const agentAddress = opened.terminal;
		// 退出清理：子终端 kill+rm；adopted 外部终端只摘 label 不杀
		await service.cleanupOwner("owner");
		assert.equal(hc.terminals.some((t) => t.address === agentAddress), false);
		const external = hc.terminals.find((t) => t.address === "t6");
		assert.ok(external, "adopted external terminal must survive cleanup");
		assert.equal(external.state, "live");
		assert.equal(external.labels["pi.term.owner"], undefined);
		assert.equal(external.labels["pi.term.opener"], undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("list returns session rows with opener, cwd and derived foreground/exit state", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.add(
			terminal("t2", {
				name: "dev",
				cwd: "D:\\proj",
				labels: { "pi.term.owner": "owner", "pi.term.opener": "agent" },
				foreground: { argv: ["node"], cwd: "D:\\proj", name: "node", pid: 2000 },
			}),
		);
		hc.add(
			terminal("t3", {
				labels: { "pi.term.owner": "owner", "pi.term.opener": "person" },
				state: "finished",
				exit_code: 2,
				foreground: null,
			}),
		);
		const rows = await service.list("owner");
		assert.equal(rows.length, 2);
		assert.equal(rows[0].opener, "agent");
		assert.equal(rows[0].foreground, "node");
		assert.equal(rows[1].opener, "person");
		assert.equal(rows[1].running, false);
		assert.equal(rows[1].exitCode, 2);
		const text = piHerdrTerminalPrompt.results.listText(rows);
		assert.match(text, /^<terminal_list count="2">/);
		assert.match(text, /<terminal address="t2" name="dev" cwd="D:\\proj" opener="agent" state="running node"\/>/);
		assert.match(text, /<terminal address="t3" cwd="D:\\repo" opener="person" state="exited with code 2"\/>/);
		assert.match(text, /<\/terminal_list>$/);
		// 直接启动的程序（argv 不是 shell）：即使 pid 相同也显示 running
		const direct = windowInfo(
			terminal("t4", {
				argv: ["python", "-c", "sleep"],
				foreground: { argv: ["python.exe"], cwd: "D:\\repo", name: "python.exe", pid: 1000 },
			}),
		);
		assert.equal(direct.foreground, "python.exe");
		// shell 且 pid 与终端相同：Unix 是 at prompt，Windows 无法判断 → foregroundUnknown
		const shell = windowInfo(
			terminal("t5", {
				argv: ["pwsh.exe"],
				foreground: { argv: ["pwsh.exe"], cwd: "D:\\repo", name: "pwsh.exe", pid: 1000 },
			}),
		);
		assert.equal(shell.foreground, undefined);
		if (process.platform === "win32") {
			// 没有进程表补查结果时才是未知；有 resolution 时能给出真实状态
			assert.equal(shell.foregroundUnknown, true);
			assert.equal(windowInfo(terminal("t5", { argv: ["pwsh.exe"], foreground: { argv: ["pwsh.exe"], cwd: "D:\\repo", name: "pwsh.exe", pid: 1000 } }), { kind: "prompt" }).foregroundUnknown, undefined);
			assert.equal(windowInfo(terminal("t5", { argv: ["pwsh.exe"], foreground: { argv: ["pwsh.exe"], cwd: "D:\\repo", name: "pwsh.exe", pid: 1000 } }), { kind: "running", name: "python.exe" }).foreground, "python.exe");
		} else {
			assert.equal(shell.foregroundUnknown, undefined);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("blocked send error is mapped to a readable message", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.add(terminal("t2", { labels: { "pi.term.owner": "owner", "pi.term.opener": "agent" } }));
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		hc.onSend = () => {
			throw new HcError("blocked", "t2 is blocked (permission)");
		};
		await assert.rejects(
			service.send("owner", { terminal: "t2", text: "y", wait: "none" }),
			/terminal 't2' is blocked \(permission\)\. Read its screen and ask the user\./,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("read marker file is created on first read and cleared on close", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!p");
		hc.onSend = () => hc.emit("t1", "x\r\n");
		await service.open("owner", "D:\\repo", { wait: "none" });
		const marker = join(dir, "owner", "t1.json");
		assert.equal(existsSync(marker), true);
		await service.close("owner", { terminal: "t1" });
		assert.equal(existsSync(marker), false);
		assert.equal(hc.call("kill").length, 1);
		assert.equal(hc.call("rm").length, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ─── 扩展注册与 TUI ───

function fakeExtensionPi(settings: Record<string, unknown> = {}) {
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const entryRenderers = new Map<string, any>();
	const handlers = new Map<string, Set<(...args: unknown[]) => unknown>>();
	const entries: Array<{ type: string; data: unknown }> = [];
	const pi = {
		on(event: string, handler: (...args: unknown[]) => unknown) {
			const set = handlers.get(event) ?? new Set();
			handlers.set(event, set);
			set.add(handler);
			return () => set.delete(handler);
		},
		registerTool(definition: any) {
			tools.set(definition.name, definition);
		},
		registerCommand(name: string, options: any) {
			commands.set(name, options);
		},
		registerEntryRenderer(type: string, renderer: any) {
			entryRenderers.set(type, renderer);
		},
		appendEntry(type: string, data: unknown) {
			entries.push({ type, data });
		},
		getSettings: () => settings,
		exec: async () => ({ code: 1, stdout: "", stderr: "" }),
	};
	return { pi, tools, commands, entryRenderers, entries };
}

test("extension gates on hc env and enabled setting, and registers one sequential terminal tool", async () => {
	const prevId = process.env.HC_TERMINAL_ID;
	const prevSocket = process.env.HC_TERMINAL_SOCKET;
	try {
		delete process.env.HC_TERMINAL_ID;
		delete process.env.HC_TERMINAL_SOCKET;
		const offEnv = fakeExtensionPi();
		const modOff = await import(`../extensions/pi-herdr-terminal.ts?gate=${Date.now()}`);
		modOff.default(offEnv.pi as never);
		assert.equal(offEnv.tools.size, 0, "outside hc env nothing is registered");
		assert.equal(offEnv.commands.size, 0);

		process.env.HC_TERMINAL_ID = "t0";
		process.env.HC_TERMINAL_SOCKET = "\\\\.\\pipe\\pi-terminal-test-unused";
		const disabled = fakeExtensionPi({ extensionSetting: { "pi-herdr-terminal": { enabled: false } } });
		const modDisabled = await import(`../extensions/pi-herdr-terminal.ts?disabled=${Date.now()}`);
		modDisabled.default(disabled.pi as never);
		assert.equal(disabled.tools.size, 0);
		assert.equal(disabled.commands.size, 0);

		const enabled = fakeExtensionPi({
			extensionSetting: { "pi-herdr-terminal": { maxTerminals: 4 } },
		});
		const mod = await import(`../extensions/pi-herdr-terminal.ts?enabled=${Date.now()}`);
		mod.default(enabled.pi as never);
		const tool = enabled.tools.get("terminal");
		assert.ok(tool, "terminal tool registered");
		assert.equal(tool.name, "terminal");
		assert.equal(tool.executionMode, "sequential");
		assert.equal(tool.description, piHerdrTerminalPrompt.declarations.terminal.description);
		assert.equal(tool.promptSnippet, piHerdrTerminalPrompt.system.snippets.terminal);
		assert.equal(tool.promptGuidelines.length, 5);
		assert.match(tool.promptGuidelines.join("\n"), /At most 4 agent terminals/);
		assert.deepEqual(Object.keys(tool.parameters.properties).sort(), [
			"action",
			"command",
			"cwd",
			"ignoreCase",
			"keys",
			"match",
			"name",
			"scrollback",
			"terminal",
			"text",
			"timeout",
			"wait",
		]);
		assert.ok(enabled.commands.get("terminal"));
		assert.ok(enabled.entryRenderers.get("pi-herdr-terminal:list"));
	} finally {
		if (prevId === undefined) delete process.env.HC_TERMINAL_ID;
		else process.env.HC_TERMINAL_ID = prevId;
		if (prevSocket === undefined) delete process.env.HC_TERMINAL_SOCKET;
		else process.env.HC_TERMINAL_SOCKET = prevSocket;
		const { closeSharedBroker } = await import("../extensions/lib/terminal/broker.ts");
		closeSharedBroker();
	}
});

test("terminal TUI call lines show action, target and arguments; errors render red", async () => {
	const { renderTerminalCall, renderTerminalResult } = await import("../extensions/lib/tui/terminal-tools.ts");
	const theme = {
		fg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const line = (call: any) => call.render(80).join("\n");
	assert.match(
		line(renderTerminalCall({ action: "open", name: "dev", command: "npm run dev" }, theme as never)),
		/terminal open dev · npm run dev/,
	);
	assert.match(
		line(renderTerminalCall({ action: "send", terminal: "t7", text: "npm test" }, theme as never)),
		/terminal send t7: npm test/,
	);
	assert.match(
		line(renderTerminalCall({ action: "read", terminal: "t7", match: "ready" }, theme as never)),
		/terminal read t7 · match \/ready\//,
	);
	const errorResult = renderTerminalResult(
		{ content: [{ type: "text", text: "Error: no terminal 'x' in this session." }], details: { error: "no terminal 'x' in this session." } },
		{ expanded: false, isPartial: false },
		theme as never,
		{ args: {}, keyHint: () => "ctrl+o" } as never,
	);
	assert.match(errorResult.render(80).join("\n"), /Error: no terminal 'x' in this session\./);
	const xmlResult = renderTerminalResult(
		{
			content: [
				{
					type: "text",
					text: '<terminal_result action="read" terminal="t7" name="dev" state="running node" cwd="/repo">\n  <content>\n    hello\n  </content>\n</terminal_result>',
				},
			],
			details: { action: "read", terminal: "t7" },
		},
		{ expanded: true, isPartial: false },
		theme as never,
		{ args: {}, keyHint: () => "ctrl+o" } as never,
	);
	const display = xmlResult.render(80).join("\n");
	assert.match(display, /terminal read t7 \(dev\) · running node · \/repo/);
	assert.match(display, /hello/);
	assert.doesNotMatch(display, /<terminal_result|<content>/);
});

test("terminal-list entry renderer draws the entry lines", async () => {
	const { terminalListEntryRenderer } = await import("../extensions/lib/tui/terminal-list.ts");
	const theme = { fg: (_token: string, text: string) => text };
	const comp = terminalListEntryRenderer(
		{ type: "custom", customType: "pi-herdr-terminal:list", data: { lines: [{ text: "No terminals in this session.", tone: "muted" }] } } as never,
		{ expanded: false } as never,
		theme as never,
	);
	assert.match(comp!.render(80).join("\n"), /No terminals in this session\./);
});


// ─── 屏幕快照差集（干净增量文本） ───

test("diffNewLines returns only new or changed lines, stripping appended prefixes", () => {
	// 光标定位重绘在快照里只是一行最终结果：不重复整屏，也不带中间重画片段
	assert.equal(
		diffNewLines(["PS> "], ["PS> echo CAP_ONE; echo CAP_TWO", "CAP_ONE", "CAP_TWO", "PS> "]),
		"PS> echo CAP_ONE; echo CAP_TWO\nCAP_ONE\nCAP_TWO",
	);
	// 行尾追加（打字/进度条）：旧行是新行的前缀时只给追加部分
	assert.equal(diffNewLines(["PS> "], ["PS> echo"]), "echo");
	assert.equal(diffNewLines(["base"], ["baseonly new"]), "only new");
	// 窗口滚动：旧行上移后仍能对齐，只返回新行
	assert.equal(diffNewLines(["a", "b", "c"], ["b", "c", "d", "e"]), "d\ne");
	// 清屏后只留 prompt
	assert.equal(diffNewLines(["old1", "old2"], ["PS> "]), "PS> ");
	// 无变化
	assert.equal(diffNewLines(["a", "b"], ["a", "b"]), "");
});

test("diffByJoinedPrefix handles reflow after resize without resending old content", () => {
	assert.equal(diffByJoinedPrefix(["abcdef", "ghij"], ["abcd", "efgh", "ij", "kl"]), "kl");
	assert.equal(diffByJoinedPrefix(["abc", "def"], ["abcdef"]), "");
});

test("read uses the terminal screen snapshot, not raw redraw bytes", async () => {
	const { hc, dir, service } = setup();
	try {
		hc.onAttach = (_params, stream) => stream.emitData("\x18\x1b[!pPS> \r\n");
		hc.onRead = (_params, snap) => snap;
		await service.open("owner", "D:\\repo", { wait: "none" });
		hc.emit("t1", "\x1b[?25l\x1b[1;4H\x1b[93me\x1b[0m\x1b[?25h");
		hc.emit("t1", "\x1b[?25l\x1b[1;4H\x1b[93mecho\x1b[0m\x1b[1;8H\x1b[?25h");
		hc.emit("t1", "\x1b[?25l\x1b[1;4H\x1b[93mecho READY\x1b[0m\x1b[1;14H\x1b[?25h");
		hc.emit("t1", "\r\nREADY\r\nPS> ");
		// 真实 hc 的屏幕快照是干净的一行；这里用 onRead 模拟 emulator 的结果
		const clean = ["PS> echo READY", "READY", "PS> "];
		hc.onRead = (params, snap) => ((params.lines ?? 0) >= 50 ? { text: clean.join("\n"), complete: true, how: "history" } : snap);
		const read = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.doesNotMatch(read.output, /echoREADY|echo READYecho|READYREADY/);
		// 已返回过的干净行不会第二次返回
		const again = await service.read("owner", { terminal: "t1", wait: "none" });
		assert.equal(again.output, "");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
