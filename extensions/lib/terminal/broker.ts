/**
 * 终端输出代理（broker）：为每个被跟踪的 hc 终端维持一条 framed `terminal.attach({observe:true})`
 * 原始输出流，维护 OutputRing、alt-screen 状态、每 owner 读游标与等待者。
 *
 * 这是「只读上次未读内容」的承载者，语义照搬 Pi Roam 的 RunningTerminal + OutputRing + 游标：
 * - 首次接入：attach 流从首帧 paint 开始记录进环；首帧是当前屏幕快照，对这个 owner 来说从未读过，
 *   只会在第一次读里出现一次。
 * - 正常增量：之后每帧 live bytes 追加进环，游标推进到 ring.end 后不再回头。
 * - 断流重连 / 进程重启后已读过的终端：走 discard-until-quiet —— 新流的首帧 paint 全部丢弃，
 *   直到连续 quietMs 没有 DATA 才恢复 append，绝不把已读过的整屏内容塞回环里；缺口用 gap 标记。
 * - `/reload`：broker 挂在 globalThis 上，流/环/游标跨重载保留。
 * - observer 不传 resize_notifications：herdr-core 不会因其他 viewer 改尺寸而发 repaint，
 *   用户拖动 herdr-app 窗格不会污染增量输出。
 */

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createHcClient, HcError, type HcAttachStream, type HcClient, type HcTerminal } from "../hc.ts";
import { AltScreenTracker } from "./alt-screen.ts";
import { OutputRing } from "./output-ring.ts";
import type { WaitTerminal } from "./output-wait.ts";

/** 每个终端输出环容量（Pi Roam 同款 1 MiB）。 */
export const RING_BYTES = 1024 * 1024;
/** 首次接入首帧 paint 的沉淀：连续 30ms 无新帧或最多 150ms。 */
const INITIAL_SETTLE_MS = 30;
const INITIAL_MAX_MS = 150;
/** 重连/丢弃 paint 时等多久没有 DATA 才算 paint 已结束（150ms 与 Pi Roam shellReady 的 settle 同量级）。 */
const DISCARD_QUIET_MS = 150;
/** Ghostty 首帧/重绘 paint 的开头：0x18 CAN + ESC[!p（软重置）。 */
function looksLikePaint(payload: Buffer): boolean {
	return payload.length >= 4 && payload[0] === 0x18 && payload[1] === 0x1b && payload[2] === 0x5b && payload[3] === 0x21;
}

type TrackState = "attaching" | "live" | "discarding" | "lost" | "ended" | "closed";

/** 一个被跟踪终端的全部输出状态；满足 WaitTerminal，可直接交给 waitFor。 */
export class TerminalTrack implements WaitTerminal {
	readonly address: string;
	readonly ring: OutputRing;
	readonly alt = new AltScreenTracker();
	state: TrackState = "attaching";
	stream: HcAttachStream | undefined;
	/** 结束/丢失的原始原因（CLOSE 帧 payload 解析结果或错误消息）。 */
	reason: unknown;
	/** 重连/丢弃 paint 后提示模型缺口；下次 read 消费并清掉。 */
	gap = false;
	/** 首次接入是否已完成（首帧沉淀或 discard 结束）；read/写操作等待它一小会儿。 */
	initialResolved = false;
	initialPromise: Promise<void>;
	private resolveInitial!: () => void;

	private readonly quietDiscardMs: number;
	private readonly settleMs: number;
	private readonly maxSettleMs: number;
	private readonly listeners = new Set<() => void>();
	private streamCloseEmitted = false;

	// 首次 baseline 的 settle 计时器
	private settleTimer: ReturnType<typeof setTimeout> | undefined;
	private maxTimer: ReturnType<typeof setTimeout> | undefined;
	private sawData = false;
	// discard-until-quiet 计时器
	private discardTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		address: string,
		options: { ringBytes?: number; settleMs?: number; maxSettleMs?: number; quietDiscardMs?: number } = {},
	) {
		this.address = address;
		this.ring = new OutputRing(options.ringBytes ?? RING_BYTES);
		this.settleMs = options.settleMs ?? INITIAL_SETTLE_MS;
		this.maxSettleMs = options.maxSettleMs ?? INITIAL_MAX_MS;
		this.quietDiscardMs = options.quietDiscardMs ?? DISCARD_QUIET_MS;
		this.initialPromise = new Promise<void>((resolve) => {
			this.resolveInitial = resolve;
		});
	}

	get ended(): boolean {
		return this.state === "ended";
	}

	get closed(): boolean {
		return this.state === "closed";
	}

	watch(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	notify(): void {
		for (const listener of [...this.listeners]) listener();
	}

	/** 标记首次接入完成（只生效一次）。 */
	markInitialReady(): void {
		if (this.initialResolved) return;
		this.initialResolved = true;
		if (this.state === "attaching") this.state = "live";
		this.clearBaselineTimers();
		this.resolveInitial();
	}

	/** 开始一次 attach：决定首帧处理方式。 */
	beginAttach(mode: "baseline" | "discard"): void {
		this.streamCloseEmitted = false;
		this.clearDiscardTimer();
		this.clearBaselineTimers();
		this.sawData = false;
		if (mode === "discard") {
			this.state = "discarding";
			this.gap = true;
			this.resetDiscardTimer();
		} else {
			this.state = "attaching";
			this.maxTimer = setTimeout(() => this.markInitialReady(), this.maxSettleMs);
			this.maxTimer.unref?.();
		}
	}

	/** 收到 DATA 帧的入口：更新 alt-screen、按状态 append 或丢弃，并处理 paint 检测与 settle。 */
	onData(payload: Buffer): void {
		if (this.state === "closed") return;
		const bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
		this.alt.write(bytes);

		if (this.state === "discarding") {
			this.resetDiscardTimer();
			return;
		}

		// 正常首帧之后的 paint 前缀只可能是 core 因 4 MiB 溢出/重绘塞进来的整屏 repaint：
		// 丢掉它并切到 discard-until-quiet，绝不把整屏重复写进增量环。
		if (this.initialResolved && looksLikePaint(payload)) {
			this.state = "discarding";
			this.gap = true;
			this.resetDiscardTimer();
			return;
		}

		this.ring.append(bytes);
		this.notify();

		if (!this.initialResolved) {
			this.sawData = true;
			clearTimeout(this.settleTimer);
			this.settleTimer = setTimeout(() => this.markInitialReady(), this.settleMs);
			this.settleTimer.unref?.();
		}
	}

	/** core 发来 CLOSE 帧：程序结束或丢失。 */
	onClose(reason: unknown): void {
		if (this.state === "closed") return;
		this.stream = undefined;
		this.state = "ended";
		this.reason = reason;
		this.clearBaselineTimers();
		this.clearDiscardTimer();
		this.markInitialReady();
		this.notify();
	}

	/** 连接断开导致流丢失（不是程序结束）。 */
	onLost(reason: string): void {
		if (this.state === "closed" || this.state === "ended") return;
		this.stream = undefined;
		this.state = "lost";
		this.reason = reason;
		this.clearBaselineTimers();
		this.clearDiscardTimer();
		this.markInitialReady();
		// 流丢失不结束 wait（等重连或超时）；不 notify 以免 quiet 误判。
	}

	/** 关闭/移除跟踪。 */
	markClosed(): void {
		if (this.state === "closed") return;
		this.state = "closed";
		this.stream?.close();
		this.stream = undefined;
		this.clearBaselineTimers();
		this.clearDiscardTimer();
		this.markInitialReady();
		this.notify();
	}

	private resetDiscardTimer(): void {
		clearTimeout(this.discardTimer);
		this.discardTimer = setTimeout(() => {
			this.discardTimer = undefined;
			if (this.state !== "discarding") return;
			this.state = "live";
			this.markInitialReady();
		}, this.quietDiscardMs);
		this.discardTimer.unref?.();
	}

	private clearDiscardTimer(): void {
		clearTimeout(this.discardTimer);
		this.discardTimer = undefined;
	}

	private clearBaselineTimers(): void {
		clearTimeout(this.settleTimer);
		clearTimeout(this.maxTimer);
		this.settleTimer = undefined;
		this.maxTimer = undefined;
	}
}

export interface TerminalBrokerOptions {
	hc: HcClient;
	/** 本 pi 终端的 HC_TERMINAL_ID；作为 attach caller（防止环回）。 */
	selfAddress?: string;
	/** 已读标记文件根目录；默认 `~/.pi/agent/pi-herdr-terminal/read`。 */
	markerRoot?: string;
	ringBytes?: number;
	initialSettleMs?: number;
	initialMaxMs?: number;
	discardQuietMs?: number;
}

/** 某个 owner 对某个终端的读取快照（用于从 hc 屏幕快照里提取增量纯文本）。 */
export interface TerminalReadState {
	lines: string[];
	cols?: number;
	rows?: number;
}

/** 终端输出代理；负责 attach 生命周期、环、游标、读标记与等待。 */
export class TerminalBroker {
	readonly hc: HcClient;
	readonly selfAddress?: string;
	readonly markerRoot: string;
	private readonly tracks = new Map<string, TerminalTrack>();
	private readonly attaching = new Map<string, Promise<TerminalTrack>>();
	private readonly cursors = new Map<string, number>();
	private readonly readStates = new Map<string, TerminalReadState>();
	private readonly ringBytes?: number;
	private readonly initialSettleMs?: number;
	private readonly initialMaxMs?: number;
	private readonly discardQuietMs?: number;

	constructor(options: TerminalBrokerOptions) {
		this.hc = options.hc;
		this.selfAddress = options.selfAddress;
		this.markerRoot = options.markerRoot ?? join(getAgentDir(), "pi-herdr-terminal", "read");
		this.ringBytes = options.ringBytes;
		this.initialSettleMs = options.initialSettleMs;
		this.initialMaxMs = options.initialMaxMs;
		this.discardQuietMs = options.discardQuietMs;
	}

	track(address: string): TerminalTrack | undefined {
		return this.tracks.get(address);
	}

	cursor(owner: string, address: string): number {
		return this.cursors.get(`${owner}\u0000${address}`) ?? 0;
	}

	setCursor(owner: string, address: string, offset: number): void {
		this.cursors.set(`${owner}\u0000${address}`, offset);
	}

	readState(owner: string, address: string): TerminalReadState | undefined {
		return this.readStates.get(`${owner}\u0000${address}`);
	}

	setReadState(owner: string, address: string, state: TerminalReadState): void {
		this.readStates.set(`${owner}\u0000${address}`, state);
	}

	/** 确保终端已被跟踪（attach 流已建立）；`discardPaint` 为真时首帧 paint 丢弃（重连/已读终端）。 */
	async ensureTracked(
		terminal: HcTerminal,
		options: { owner: string; discardPaint?: boolean },
	): Promise<TerminalTrack> {
		const address = terminal.address;
		const inflight = this.attaching.get(address);
		if (inflight) return inflight;
		const existing = this.tracks.get(address);
		if (existing) {
			if (existing.state === "ended" || existing.state === "closed") return existing;
			if (existing.state === "live" || existing.state === "attaching" || existing.state === "discarding") {
				return existing;
			}
			// state === "lost"：重连，新首帧必须丢弃，避免重复已读内容。
			return this.attach(existing, terminal, true);
		}
		const discard = options.discardPaint ?? this.hasReadMarker(options.owner, address);
		const track = new TerminalTrack(address, {
			ringBytes: this.ringBytes,
			settleMs: this.initialSettleMs,
			maxSettleMs: this.initialMaxMs,
			quietDiscardMs: this.discardQuietMs,
		});
		this.tracks.set(address, track);
		return this.attach(track, terminal, discard);
	}

	/** 等首次接入沉淀到可用状态，最多 `timeoutMs`；超时不算错误（读/写照常继续）。 */
	async ready(track: TerminalTrack, timeoutMs = 500): Promise<void> {
		if (track.initialResolved) return;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, timeoutMs);
			track.initialPromise.then(() => {
				clearTimeout(timer);
				resolve();
			});
		});
	}

	/** 停止跟踪并释放流/环/游标（close 动作或终端消失时）。 */
	untrack(address: string): void {
		const track = this.tracks.get(address);
		if (track) {
			this.tracks.delete(address);
			track.markClosed();
		}
		this.attaching.delete(address);
		for (const key of [...this.cursors.keys()]) {
			if (key.endsWith(`\u0000${address}`)) this.cursors.delete(key);
		}
		for (const key of [...this.readStates.keys()]) {
			if (key.endsWith(`\u0000${address}`)) this.readStates.delete(key);
		}
	}

	/** 关闭全部流与 hc 连接（进程退出时用；`/reload` 不要调）。 */
	close(): void {
		for (const track of this.tracks.values()) track.markClosed();
		this.tracks.clear();
		this.attaching.clear();
		this.cursors.clear();
		this.readStates.clear();
		this.hc.close?.();
	}

	hasReadMarker(owner: string, address: string): boolean {
		return existsSync(this.markerPath(owner, address));
	}

	markRead(owner: string, address: string): void {
		if (this.hasReadMarker(owner, address)) return;
		try {
			const path = this.markerPath(owner, address);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, JSON.stringify({ readAt: Date.now() }), "utf-8");
		} catch {
			// 读标记只是防跨进程重启重复，写不进去不影响本进程增量读。
		}
	}

	clearMarker(owner: string, address: string): void {
		try {
			rmSync(this.markerPath(owner, address), { force: true });
		} catch {
			// ignore
		}
	}

	/** 终端关闭时清掉任意 owner 下的读标记。 */
	clearMarkersForTerminal(address: string): void {
		let owners: string[];
		try {
			owners = readdirSync(this.markerRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
		} catch {
			return;
		}
		for (const owner of owners) this.clearMarker(owner, address);
	}

	private markerPath(owner: string, address: string): string {
		const safeOwner = owner.replace(/[^A-Za-z0-9._-]/g, "_");
		const safeAddress = address.replace(/[^A-Za-z0-9._-]/g, "_");
		return join(this.markerRoot, safeOwner, `${safeAddress}.json`);
	}

	private async attach(track: TerminalTrack, terminal: HcTerminal, discard: boolean): Promise<TerminalTrack> {
		const inflight = this.attaching.get(track.address);
		if (inflight) return inflight;
		if (!this.hc.attach) {
			throw new HcError("needs_framed", "terminal.attach is not available (upgrade herdr-core)");
		}
		track.beginAttach(discard ? "discard" : "baseline");
		const promise = (async () => {
			try {
				const stream = await this.hc.attach!(
					{
						terminal: track.address,
						cols: Math.max(1, terminal.cols ?? 80),
						rows: Math.max(1, terminal.rows ?? 24),
						observe: true,
						history: 0,
						...(this.selfAddress ? { caller: this.selfAddress } : {}),
					},
					{
						onData: (payload) => track.onData(payload),
						onClose: (reason) => track.onClose(reason),
						onLost: (reason) => track.onLost(reason),
					},
				);
				// 若等待回复期间流已被丢掉/关闭（core 很快发 CLOSE 或连接断），stream 句柄可能已无用。
				if (track.state === "closed" || track.state === "ended" || track.state === "lost") {
					stream.close();
					return track;
				}
				track.stream = stream;
				return track;
			} catch (error) {
				// attach 失败：若是已存在的 track（重连），标 lost 并保留环/游标；新 track 也一样可重试。
				if (track.state !== "closed" && track.state !== "ended") {
					track.onLost(error instanceof Error ? error.message : String(error));
				}
				throw error;
			} finally {
				this.attaching.delete(track.address);
			}
		})();
		this.attaching.set(track.address, promise);
		return promise;
	}
}

// ─── 进程级单例（跨 `/reload` 保留） ───

interface SharedBroker {
	socketPath: string;
	broker: TerminalBroker;
}

const SHARED_KEY = Symbol.for("pi-herdr-terminal:broker");

/** 取当前 pi 进程共享的 broker；同一 socket 复用（`/reload` 后流/环/游标都在）。 */
export function getSharedBroker(options: { socketPath: string; selfAddress: string; markerRoot?: string }): TerminalBroker {
	const g = globalThis as unknown as Record<symbol, SharedBroker | undefined>;
	const existing = g[SHARED_KEY];
	if (existing && existing.socketPath === options.socketPath) return existing.broker;
	if (existing) existing.broker.close();
	const broker = new TerminalBroker({
		hc: createHcClient(options.socketPath),
		selfAddress: options.selfAddress,
		markerRoot: options.markerRoot,
	});
	g[SHARED_KEY] = { socketPath: options.socketPath, broker };
	return broker;
}

/** 停掉共享 broker（quit 时调用）；`/reload` 不调用。 */
export function closeSharedBroker(): void {
	const g = globalThis as unknown as Record<symbol, SharedBroker | undefined>;
	const existing = g[SHARED_KEY];
	if (!existing) return;
	delete g[SHARED_KEY];
	existing.broker.close();
}
