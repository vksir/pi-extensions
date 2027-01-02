/**
 * pi-herdr-terminal 的服务层：把工具动作映射到 hc 终端 API + 输出代理（broker）。
 *
 * 范围规则：
 * - 所有读写关目标都必须属于当前 owner（`pi.term.owner` label）且不是 pi 自己；
 * - agent 开终端有上限（默认 8），`open` 写 owner/opener 与 herdr 继承 label；
 * - `read` 严格增量（broker 的环 + 每 owner 游标），`capture` 是显式屏幕/历史快照、不动游标；
 * - `send` / `keys` 写前记下游标，结果只含写前游标之后的输出；等待用 broker 的 waitFor；
 * - `close` kill + rm + 停跟踪；`quit` 时只杀扩展创建的子终端，adopted 外部终端只摘 label。
 */

import { resolve as resolvePath } from "node:path";
import {
	piHerdrTerminalPrompt,
	type TerminalListRowView,
	type TerminalPromptView,
	type TerminalWaitArg,
} from "../prompt/pi-herdr-terminal.ts";
import { HcError, type HcClient, type HcRunResult, type HcTerminal } from "./hc.ts";
import type { TerminalBroker, TerminalTrack } from "./terminal/broker.ts";
import { MAX_TIMEOUT_S, type TerminalWait, type Waited, waitFor } from "./terminal/output-wait.ts";
import { plainText } from "./terminal/plain-text.ts";
import { diffByJoinedPrefix, diffNewLines } from "./terminal/snapshot-diff.ts";
import { resolveWindowsShellFront } from "./terminal/windows-foreground.ts";

/** 会话归属 label。 */
export const TERMINAL_OWNER_LABEL = "pi.term.owner";
/** 谁打开的：agent / person。 */
export const TERMINAL_OPENER_LABEL = "pi.term.opener";
/** agent 终端默认上限。 */
export const DEFAULT_MAX_AGENT_TERMINALS = 8;
/** read 结果最多带多少字符（与 Pi Roam 的 TOOL_OUTPUT_CHARS 一致）。 */
export const TOOL_OUTPUT_CHARS = 16 * 1024;
/** capture 允许的最大 scrollback 行数。 */
export const MAX_SCROLLBACK_LINES = 2000;
/** 读取增量时向 hc 请求的快照历史行数上限。 */
const MAX_SNAPSHOT_HISTORY = 1000;
/** 终端名规则（hc 同款）。 */
const TERMINAL_NAME_RE = /^[a-z0-9._-]{1,32}$/;

const prompt = piHerdrTerminalPrompt;

/** 工具层面的可读错误；扩展把它拼上 `ERROR_PREFIX` 交给模型。 */
export class TerminalError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TerminalError";
	}
}

export interface TerminalServiceOptions {
	broker: TerminalBroker;
	selfAddress: string;
	maxTerminals?: number;
}

export interface TerminalWindowInfo extends TerminalPromptView {
	terminal: string;
}

export interface TerminalReadResult extends TerminalWindowInfo {
	output: string;
	screen: boolean;
	skipped: number;
	waited?: Waited;
	gap?: true;
	screenOnly?: string;
}

export interface TerminalCaptureResult extends TerminalWindowInfo {
	output: string;
	complete: boolean;
	how: string;
	why?: string;
}

export interface TerminalListRow extends TerminalWindowInfo, TerminalListRowView {
	opener: "agent" | "person";
	cwd: string;
}

export interface WaitArgs {
	wait?: TerminalWaitArg;
	match?: string;
	ignoreCase?: boolean;
	timeout?: number;
}

export interface TerminalOpenParams extends WaitArgs {
	name?: string;
	cwd?: string;
	command?: string;
}

export interface TerminalSendParams extends WaitArgs {
	terminal: string;
	text: string;
}

export interface TerminalKeysParams extends WaitArgs {
	terminal: string;
	keys: string[];
}

export interface TerminalReadParams extends WaitArgs {
	terminal: string;
}

export interface TerminalCaptureParams {
	terminal: string;
	scrollback?: number;
}

export interface TerminalCloseParams {
	terminal: string;
}

/** 从会话 id 推导 6 位根 id（与 pi-herdr-agent 的 rootIdOf 同算法）。 */
export function rootIdOf(sessionId: string): string {
	return sessionId.replace(/[^A-Za-z0-9]/g, "").slice(-6).toLowerCase();
}

/** 当前进程的终端 owner id：子 agent 取 PI_AGENT_ROOT，根进程取会话 id 短码。 */
export function resolveOwnerId(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_AGENT_ROOT?.trim() || rootIdOf(sessionId);
}

/** 把工具参数里的 wait/match/ignoreCase/timeout 变成 TerminalWait；非法正则立即抛 TerminalError。 */
export function buildWait(
	args: WaitArgs,
	fallback: { until: "quiet" | "none"; timeoutS: number },
): TerminalWait | undefined {
	const rawTimeout = typeof args.timeout === "number" && Number.isFinite(args.timeout) ? args.timeout : fallback.timeoutS;
	const timeoutS = Math.min(Math.max(rawTimeout, 0), MAX_TIMEOUT_S);
	const timeoutMs = Math.round(timeoutS * 1000);
	if (args.match !== undefined) {
		const inline = args.match.startsWith("(?i)");
		const pattern = inline ? args.match.slice(4) : args.match;
		if (pattern === "") throw new TerminalError(prompt.errors.invalidPattern());
		try {
			new RegExp(pattern, inline || args.ignoreCase === true ? "mi" : "m");
		} catch {
			throw new TerminalError(prompt.errors.invalidPattern());
		}
		return { until: "match", pattern, ignoreCase: inline || args.ignoreCase === true, timeoutMs };
	}
	const until = args.wait ?? fallback.until;
	if (until === "none") return undefined;
	if (until === "exit") return { until: "exit", timeoutMs };
	return { until: "quiet", timeoutMs };
}

export class TerminalService {
	readonly broker: TerminalBroker;
	readonly hc: HcClient;
	readonly selfAddress: string;
	readonly maxTerminals: number;

	constructor(options: TerminalServiceOptions) {
		this.broker = options.broker;
		this.hc = options.broker.hc;
		this.selfAddress = options.selfAddress;
		this.maxTerminals = options.maxTerminals ?? DEFAULT_MAX_AGENT_TERMINALS;
	}

	// ─── 查询 ───

	/** 本 owner 的全部终端（含已结束）。 */
	async list(owner: string): Promise<TerminalListRow[]> {
		let terminals: HcTerminal[];
		try {
			terminals = await this.hc.list({ labels: { [TERMINAL_OWNER_LABEL]: owner }, all: true });
		} catch (error) {
			throw this.mapHcError(error);
		}
		const mine = terminals.filter((t) => t.labels[TERMINAL_OWNER_LABEL] === owner);
		const windows = await Promise.all(mine.map((t) => this.windowInfoFor(t)));
		return mine.map((t, i) => ({
			...windows[i]!,
			opener: t.labels[TERMINAL_OPENER_LABEL] === "person" ? ("person" as const) : ("agent" as const),
			cwd: t.cwd,
		}));
	}

	// ─── 工具动作 ───

	async open(owner: string, cwd: string, params: TerminalOpenParams, signal?: AbortSignal): Promise<TerminalReadResult> {
		const waitSpec = buildWait(params, { until: "quiet", timeoutS: 10 });
		if (params.name !== undefined && !TERMINAL_NAME_RE.test(params.name)) {
			throw new TerminalError(prompt.errors.invalidName(params.name));
		}
		let resolvedCwd = cwd;
		if (params.cwd !== undefined && params.cwd !== "") {
			if (params.cwd.startsWith("~")) throw new TerminalError(prompt.errors.cwdHome());
			resolvedCwd = resolvePath(cwd, params.cwd);
		}
		const live = await this.list(owner);
		const agentRunning = live.filter((row) => row.running && row.opener === "agent").length;
		if (agentRunning >= this.maxTerminals) throw new TerminalError(prompt.errors.tooMany(this.maxTerminals));

		// 不写 herdr.space / herdr.tab label：终端以 parent=本终端的子终端形式存在，
		// herdr-app 会像子代理（helpers）一样把它列在父级下一层，而不是在 tab 里分屏。
		const labels: Record<string, string> = {
			[TERMINAL_OWNER_LABEL]: owner,
			[TERMINAL_OPENER_LABEL]: "agent",
		};
		let launched: HcRunResult;
		try {
			launched = await this.hc.run({
				argv: [],
				cwd: resolvedCwd,
				name: params.name,
				parent: this.selfAddress,
				labels,
				no_notify: true,
				keep: true,
			});
		} catch (error) {
			if (error instanceof HcError && error.kind === "name_taken" && params.name) {
				throw new TerminalError(prompt.errors.nameTaken(params.name));
			}
			throw this.mapHcError(error);
		}
		const terminal: HcTerminal = launched;
		const track = await this.broker.ensureTracked(terminal, { owner, discardPaint: false });
		// 等首帧 paint 沉淀完再打命令，保证环里顺序是「首帧基线 + 命令输出」。
		await this.broker.ready(track, 500);
		if (params.command !== undefined && params.command !== "") {
			try {
				await this.hc.send({ terminal: terminal.address, text: params.command });
			} catch (error) {
				try {
					await this.hc.kill(terminal.address);
				} catch {
					// 清理尽力而为
				}
				this.broker.untrack(terminal.address);
				throw this.mapHcError(error, terminal.address);
			}
		}
		return this.readFrom(owner, terminal, track, 0, waitSpec, signal);
	}

	async send(owner: string, params: TerminalSendParams, signal?: AbortSignal): Promise<TerminalReadResult> {
		const waitSpec = buildWait(params, { until: "quiet", timeoutS: 5 });
		if (typeof params.text !== "string") throw new TerminalError(prompt.errors.textRequired());
		const target = await this.resolveTarget(owner, params.terminal);
		const track = await this.ensureTracked(owner, target, 2000);
		const from = this.broker.cursor(owner, target.address);
		try {
			await this.hc.send({ terminal: target.address, text: params.text });
		} catch (error) {
			throw this.mapHcError(error, target.address);
		}
		return this.readFrom(owner, target, track, from, waitSpec, signal);
	}

	async keys(owner: string, params: TerminalKeysParams, signal?: AbortSignal): Promise<TerminalReadResult> {
		const waitSpec = buildWait(params, { until: "quiet", timeoutS: 5 });
		if (!Array.isArray(params.keys) || params.keys.length === 0) {
			throw new TerminalError(prompt.errors.keysRequired());
		}
		const target = await this.resolveTarget(owner, params.terminal);
		const track = await this.ensureTracked(owner, target, 2000);
		const from = this.broker.cursor(owner, target.address);
		try {
			await this.hc.keys({ terminal: target.address, keys: params.keys });
		} catch (error) {
			throw this.mapHcError(error, target.address);
		}
		return this.readFrom(owner, target, track, from, waitSpec, signal);
	}

	async read(owner: string, params: TerminalReadParams, signal?: AbortSignal): Promise<TerminalReadResult> {
		const waitSpec = buildWait(params, { until: "none", timeoutS: 10 });
		const target = await this.resolveTarget(owner, params.terminal);
		const track = await this.ensureTracked(owner, target, 500);
		const from = this.broker.cursor(owner, target.address);
		return this.readFrom(owner, target, track, from, waitSpec, signal);
	}

	async capture(owner: string, params: TerminalCaptureParams): Promise<TerminalCaptureResult> {
		const target = await this.resolveTarget(owner, params.terminal);
		const scrollback = clampInt(params.scrollback ?? 0, 0, MAX_SCROLLBACK_LINES);
		let read;
		try {
			read = await this.hc.read({ terminal: target.address, lines: scrollback });
		} catch (error) {
			throw this.mapHcError(error, target.address);
		}
		const fresh = await this.refresh(target.address, target);
		return {
			...(await this.windowInfoFor(fresh)),
			output: read.text,
			complete: read.complete,
			how: read.how,
			...(read.why ? { why: read.why } : {}),
		};
	}

	async close(owner: string, params: TerminalCloseParams): Promise<{ terminal: string }> {
		const target = await this.resolveTarget(owner, params.terminal);
		const address = target.address;
		try {
			if (target.state === "live") await this.hc.kill(address);
		} catch (error) {
			if (!(error instanceof HcError && error.kind === "not_found")) throw this.mapHcError(error, address);
		}
		try {
			await this.hc.rm(address);
		} catch (error) {
			if (!(error instanceof HcError && (error.kind === "not_found" || error.kind === "live"))) {
				throw this.mapHcError(error, address);
			}
		}
		this.broker.untrack(address);
		this.broker.clearMarkersForTerminal(address);
		return { terminal: address };
	}

	// ─── 人类命令用 ───

	/** 解析并校验本会话的终端（人工命令用）。 */
	async resolveTerminal(owner: string, rawTarget: unknown): Promise<HcTerminal> {
		return this.resolveTarget(owner, rawTarget);
	}

	/** `/terminal adopt`：把已有 hc 终端纳入当前会话（opener=person）。 */
	async adopt(owner: string, rawTarget: string): Promise<HcTerminal> {
		const targetName = this.requireTarget(rawTarget);
		if (targetName === this.selfAddress) throw new TerminalError(prompt.errors.notAvailable(targetName));
		let terminal: HcTerminal;
		try {
			terminal = await this.hc.get(targetName);
		} catch (error) {
			throw this.mapHcError(error, targetName);
		}
		const currentOwner = terminal.labels[TERMINAL_OWNER_LABEL];
		if (currentOwner && currentOwner !== owner) {
			throw new TerminalError(prompt.errors.noTerminal(targetName));
		}
		if (terminal.state !== "live") throw new TerminalError(prompt.errors.finished(terminal.address));
		try {
			return await this.hc.label({
				terminal: terminal.address,
				labels: { [TERMINAL_OWNER_LABEL]: owner, [TERMINAL_OPENER_LABEL]: "person" },
			});
		} catch (error) {
			throw this.mapHcError(error, terminal.address);
		}
	}

	/** `/terminal new`：由人打开一个本会话终端（opener=person，不占 agent 上限）。 */
	async newPersonTerminal(owner: string, cwd: string): Promise<HcTerminal> {
		const labels: Record<string, string> = {
			[TERMINAL_OWNER_LABEL]: owner,
			[TERMINAL_OPENER_LABEL]: "person",
		};
		try {
			return await this.hc.run({
				argv: [],
				cwd,
				parent: this.selfAddress,
				labels,
				no_notify: true,
				keep: true,
			});
		} catch (error) {
			throw this.mapHcError(error);
		}
	}

	/** 退出清理：只杀扩展创建的子终端；adopted 外部终端只摘 session label。 */
	async cleanupOwner(owner: string, selfAddress: string = this.selfAddress): Promise<void> {
		let terminals: HcTerminal[];
		try {
			terminals = await this.hc.list({ labels: { [TERMINAL_OWNER_LABEL]: owner }, all: true });
		} catch {
			return;
		}
		for (const terminal of terminals) {
			if (terminal.labels[TERMINAL_OWNER_LABEL] !== owner) continue;
			try {
				if (terminal.parent === selfAddress) {
					if (terminal.state === "live") await this.hc.kill(terminal.address).catch(() => undefined);
					await this.hc.rm(terminal.address).catch(() => undefined);
				} else {
					await this.hc.label({
						terminal: terminal.address,
						labels: { [TERMINAL_OWNER_LABEL]: "", [TERMINAL_OPENER_LABEL]: "" },
					});
				}
			} catch {
				// 退出清理尽力而为
			}
			this.broker.untrack(terminal.address);
			this.broker.clearMarkersForTerminal(terminal.address);
		}
	}

	// ─── 内部 ───

	private async readFrom(
		owner: string,
		terminal: HcTerminal,
		track: TerminalTrack,
		from: number,
		waitSpec: TerminalWait | undefined,
		signal?: AbortSignal,
	): Promise<TerminalReadResult> {
		let waited: Waited | undefined;
		if (waitSpec) waited = await waitFor(track, from, waitSpec, signal);
		const { bytes, skipped } = track.ring.since(from);
		const next = track.ring.end;
		this.broker.setCursor(owner, terminal.address, next);
		const fresh = await this.refresh(terminal.address, terminal);
		let output = "";
		let screen = false;
		if (bytes.length > 0 && !track.closed && !track.ended && track.alt.active) {
			// 全屏程序读屏幕（Pi Roam 语义），但本次没有任何新字节时返回空结果，避免把同一屏
			// 在连续 read 里重复塞回上下文。
			try {
				const snap = await this.hc.read({ terminal: terminal.address, lines: 0 });
				output = snap.text;
				screen = true;
			} catch (error) {
				if (!(error instanceof HcError && (error.kind === "not_found" || error.kind === "finished"))) {
					throw this.mapHcError(error, terminal.address);
				}
			}
		} else if (bytes.length > 0) {
			// 正常输出：不做原始字节 plainText（会把 PowerShell 等行编辑器的光标定位重绘展开成大量重复），
			// 而是拿 hc 终端仿真器给出的干净屏幕快照做增量差集。
			output = await this.cleanIncrement(owner, terminal.address, bytes, fresh);
		}
		this.broker.markRead(owner, terminal.address);
		const cut = Math.max(0, output.length - TOOL_OUTPUT_CHARS);
		output = output.slice(cut);
		const result: TerminalReadResult = {
			...(await this.windowInfoFor(fresh)),
			output,
			screen,
			skipped: skipped + cut,
			...(waited !== undefined ? { waited } : {}),
		};
		if (track.gap) {
			track.gap = false;
			result.gap = true;
		}
		return result;
	}

	/**
	 * 从 hc 的屏幕快照提取本次新增的干净文本。
	 * - 首次读取（该 owner 无快照且未读过）：返回当前屏幕+历史快照全文，作为未读基线；
	 * - 正常增量：按行差集只返回新增/改写的行；尺寸变化时按无换行字符前缀差集避开重排噪声；
	 * - 读到过但内存快照丢失（进程重启/淘汰）：不重复当前屏幕，仅返回本轮 raw 增量的 plainText。
	 */
	private async cleanIncrement(
		owner: string,
		address: string,
		raw: Uint8Array,
		terminal: HcTerminal,
	): Promise<string> {
		const cols = terminal.cols ?? 120;
		const rows = terminal.rows ?? 30;
		const newlines = countNewlines(raw);
		const estimate = newlines + Math.ceil(raw.length / Math.max(1, cols));
		const historyLines = Math.min(MAX_SNAPSHOT_HISTORY, Math.max(50, estimate + 80));
		const hadMarker = this.broker.hasReadMarker(owner, address);
		let text: string;
		try {
			const snap = await this.hc.read({ terminal: address, lines: historyLines });
			text = snap.text;
		} catch (error) {
			if (error instanceof HcError && (error.kind === "not_found" || error.kind === "finished")) {
				return plainText(new TextDecoder().decode(raw));
			}
			throw this.mapHcError(error, address);
		}
		const curr = text === "" ? [] : text.split("\n");
		const prev = this.broker.readState(owner, address);
		this.broker.setReadState(owner, address, { lines: curr, cols, rows });
		if (!prev) {
			if (hadMarker) return plainText(new TextDecoder().decode(raw));
			return text;
		}
		const dimsChanged =
			prev.cols !== undefined && prev.rows !== undefined && (prev.cols !== cols || prev.rows !== rows);
		return dimsChanged ? diffByJoinedPrefix(prev.lines, curr) : diffNewLines(prev.lines, curr);
	}

	private async ensureTracked(owner: string, terminal: HcTerminal, readyMs: number): Promise<TerminalTrack> {
		let track: TerminalTrack;
		try {
			track = await this.broker.ensureTracked(terminal, { owner });
		} catch (error) {
			throw this.mapHcError(error, terminal.address);
		}
		await this.broker.ready(track, readyMs);
		return track;
	}

	private async resolveTarget(owner: string, rawTarget: unknown): Promise<HcTerminal> {
		const target = this.requireTarget(rawTarget);
		if (target === this.selfAddress) throw new TerminalError(prompt.errors.notAvailable(target));
		let terminal: HcTerminal;
		try {
			terminal = await this.hc.get(target);
		} catch (error) {
			throw this.mapHcError(error, target);
		}
		if (terminal.labels[TERMINAL_OWNER_LABEL] !== owner) {
			throw new TerminalError(prompt.errors.noTerminal(target));
		}
		if (terminal.address === this.selfAddress) throw new TerminalError(prompt.errors.notAvailable(target));
		return terminal;
	}

	private requireTarget(rawTarget: unknown): string {
		if (typeof rawTarget !== "string" || rawTarget.trim() === "") {
			throw new TerminalError(prompt.errors.requiredTerminal());
		}
		return rawTarget.trim();
	}

	private async refresh(address: string, fallback: HcTerminal): Promise<HcTerminal> {
		try {
			return await this.hc.get(address);
		} catch {
			return fallback;
		}
	}

	/** 工具结果用的窗口字段：Windows 上 hc 只能报回 shell 时，用进程表补查真正的前台子进程。 */
	private async windowInfoFor(terminal: HcTerminal): Promise<TerminalWindowInfo> {
		if (process.platform !== "win32" || terminal.state !== "live") return windowInfo(terminal);
		if (!isShellTerminal(terminal)) return windowInfo(terminal);
		const foreground = terminal.foreground;
		const sameProcess = !foreground || terminal.pid == null || foreground.pid === terminal.pid;
		if (!sameProcess) return windowInfo(terminal);
		const pid = terminal.pid ?? foreground?.pid;
		if (pid == null) return windowInfo(terminal, { kind: "unknown" });
		const front = await resolveWindowsShellFront(pid);
		if (!front.ok) return windowInfo(terminal, { kind: "unknown" });
		return windowInfo(terminal, front.child ? { kind: "running", name: front.child.name } : { kind: "prompt" });
	}

	private mapHcError(error: unknown, target?: string): unknown {
		if (error instanceof TerminalError) return error;
		if (error instanceof HcError) {
			if (error.kind === "blocked") {
				const kind = /blocked \(([^)]+)\)/.exec(error.message)?.[1];
				return new TerminalError(prompt.errors.blocked(target ?? "", kind));
			}
			if (error.kind === "finished") return new TerminalError(prompt.errors.finished(target ?? ""));
			if (error.kind === "not_found") return new TerminalError(prompt.errors.noTerminal(target ?? ""));
			if (error.kind === "needs_framed" || error.kind === "unsupported") {
				return new TerminalError(prompt.errors.attachUnsupported());
			}
			return new TerminalError(prompt.errors.herdr(error.message));
		}
		const message = error instanceof Error ? error.message : String(error);
		return new TerminalError(prompt.errors.herdr(message));
	}
}

function clampInt(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(Math.max(Math.floor(value), min), max);
}

/** 是否是 shell 程序（根据终端启动 argv 判断；用于区分「shell 在提示符」与「直接跑的程序」）。 */
function isShellTerminal(terminal: HcTerminal): boolean {
	const first = terminal.argv[0] ?? "";
	const name = first.replace(/\\/g, "/").split("/").pop()?.toLowerCase().replace(/\.exe$/, "") ?? "";
	return ["sh", "bash", "zsh", "fish", "dash", "ksh", "pwsh", "powershell", "cmd", "nu"].includes(name);
}

/** Windows 上 hc 只报回 shell 时的前台解析结果（由进程表补查得到）。 */
export type ShellFrontResolution =
	| { kind: "running"; name: string }
	| { kind: "prompt" }
	| { kind: "unknown" };

/** hc 终端记录 → 工具结果用的窗口字段。`resolution` 仅 Windows shell 同 pid 时使用。 */
export function windowInfo(terminal: HcTerminal, resolution?: ShellFrontResolution): TerminalWindowInfo {
	const running = terminal.state === "live";
	const info: TerminalWindowInfo = {
		terminal: terminal.address,
		...(terminal.name ? { name: terminal.name } : {}),
		running,
		...(terminal.cwd ? { cwd: terminal.cwd } : {}),
		...(terminal.status?.state ? { status: terminal.status.state } : {}),
		...(terminal.status?.kind ? { statusKind: terminal.status.kind } : {}),
	};
	if (running) {
		const foreground = terminal.foreground;
		const shell = isShellTerminal(terminal);
		if (foreground) {
			const sameProcess = terminal.pid == null || foreground.pid === terminal.pid;
			if (!sameProcess) {
				info.foreground = foreground.name;
			} else if (!shell) {
				// 直接启动的程序（不是 shell）：foreground 就是终端程序本身
				info.foreground = foreground.name;
			} else if (process.platform !== "win32") {
				// Unix：shell 自己是前台进程时就是在提示符
			} else if (resolution?.kind === "running") {
				info.foreground = resolution.name;
			} else if (resolution?.kind === "prompt") {
				// 进程表确认没有子程序：在提示符
			} else {
				// Windows 上 hc 只能报回 shell 本身，且进程表补查也没成功
				info.foregroundUnknown = true;
			}
		} else if (shell && process.platform === "win32") {
			if (resolution?.kind === "running") info.foreground = resolution.name;
			else if (resolution?.kind === "prompt") {
				// 在提示符
			} else {
				info.foregroundUnknown = true;
			}
		} else {
			info.foregroundUnknown = true;
		}
	} else if (typeof terminal.exit_code === "number") {
		info.exitCode = terminal.exit_code;
	}
	return info;
}

function countNewlines(bytes: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a) count++;
	return count;
}
