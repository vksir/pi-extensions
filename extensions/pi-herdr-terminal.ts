/**
 * pi-herdr-terminal —— 用 herdr-core（hc）的终端与用户共用交互式终端
 *
 * 模型工具：单个 `terminal` 工具，action 分派 open / send / keys / read / capture / list / close。
 * 读取走进程级 broker：每条被跟踪终端有一条 framed `terminal.attach({observe:true})` 原始输出流，
 * 环（OutputRing 1 MiB）+ 每 owner 读游标 + plainText 转换，严格只返回上次未读内容（Pi Roam 同款）。
 * 等待（quiet / exit / 正则 match / timeout）建在输出环 + 流事件上；capture 是显式屏幕快照、不动游标。
 *
 * 共享：
 * - 新建终端写 `pi.term.owner` / `pi.term.opener` label，`parent` 指向 pi 终端；不写
 *   `herdr.space` / `herdr.tab` label，herdr-app 把它像子代理（helpers）一样列在父级下一层级，
 *   不占 tab 分屏；需要 pane 时用 `/terminal show <t>`（terminal.keep）。
 * - hc 的 `terminal.send` 等人工草稿与输入安静、blocked 拒绝（不暴露 force）；observer attach 不开
 *   `resize_notifications`，用户调窗格尺寸不会污染增量流。
 * - 读文本取 hc 终端屏幕快照的增量差集（首次返回干净快照，之后按行 LCS / resize 字符前缀只给新增），
 *   不展开原始字节里的光标重绘片段。
 *
 * 生命周期：
 * - `/reload`：broker 挂在 globalThis 上，流/环/游标跨重载保留；
 * - `/new` `/resume` `/fork`：不杀旧终端，owner 随会话 id 变化；
 * - `quit`：杀掉扩展创建的子终端（parent 是本终端），adopted 外部终端只摘 session label；关闭 broker。
 *
 * 人工入口：`/terminal [list] | new | adopt <t> | show <t>`。
 * 配置：settings.json 的 `extensionSetting.pi-herdr-terminal`（`enabled` / `maxTerminals`）。
 */

import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { errorMessage } from "./lib/errors.ts";
import { inHcEnv } from "./lib/hc.ts";
import { isExtensionEnabled, readExtensionSettings } from "./lib/settings.ts";
import { closeSharedBroker, getSharedBroker } from "./lib/terminal/broker.ts";
import {
	DEFAULT_MAX_AGENT_TERMINALS,
	MAX_SCROLLBACK_LINES,
	TerminalError,
	TerminalService,
	resolveOwnerId,
	type TerminalCaptureResult,
	type TerminalKeysParams,
	type TerminalOpenParams,
	type TerminalReadParams,
	type TerminalReadResult,
	type TerminalSendParams,
} from "./lib/terminal-service.ts";
import {
	renderTerminalCall,
	renderTerminalResult,
	type TerminalCallArgs,
	type TerminalToolDetails,
} from "./lib/tui/terminal-tools.ts";
import {
	TERMINAL_LIST_ENTRY,
	terminalListEntryRenderer,
	type TerminalListEntry,
} from "./lib/tui/terminal-list.ts";
import type { EntryLine } from "./lib/render.ts";
import { ERROR_PREFIX, piHerdrTerminalPrompt } from "./prompt/pi-herdr-terminal.ts";

const SETTINGS_KEY = "pi-herdr-terminal";
const ACTIONS = ["open", "send", "keys", "read", "capture", "list", "close"] as const;
const WAIT_VALUES = ["quiet", "exit", "none"] as const;
type TerminalAction = (typeof ACTIONS)[number];

interface TerminalSettings {
	maxTerminals: number;
}

interface TerminalToolArgs {
	action: TerminalAction;
	terminal?: string;
	name?: string;
	cwd?: string;
	command?: string;
	text?: string;
	keys?: string[];
	scrollback?: number;
	wait?: "quiet" | "exit" | "none";
	match?: string;
	ignoreCase?: boolean;
	timeout?: number;
}

function readTerminalSettings(pi: ExtensionAPI): TerminalSettings {
	const raw = readExtensionSettings<{ maxTerminals?: unknown }>(pi, SETTINGS_KEY);
	const n =
		typeof raw.maxTerminals === "number" && Number.isFinite(raw.maxTerminals)
			? Math.floor(raw.maxTerminals)
			: DEFAULT_MAX_AGENT_TERMINALS;
	return { maxTerminals: Math.min(32, Math.max(1, n)) };
}

/** 工具结果：把头行/状态文本拼成给模型看的文本，同时把结构化信息放进 details 供 TUI 用。 */
function readAnswer(action: TerminalAction, result: TerminalReadResult) {
	const text = piHerdrTerminalPrompt.results.readText(result, {
		output: result.output,
		screen: result.screen,
		skipped: result.skipped,
		...(result.waited !== undefined ? { waited: result.waited } : {}),
		...(result.gap ? { gap: true } : {}),
		...(result.screenOnly !== undefined ? { screenOnly: result.screenOnly } : {}),
	});
	return {
		content: [{ type: "text" as const, text }],
		details: { action, terminal: result.terminal } satisfies TerminalToolDetails,
	};
}

function captureAnswer(result: TerminalCaptureResult) {
	const text = piHerdrTerminalPrompt.results.captureText(result, {
		output: result.output,
		complete: result.complete,
		how: result.how,
		...(result.why !== undefined ? { why: result.why } : {}),
	});
	return {
		content: [{ type: "text" as const, text }],
		details: { action: "capture" as const, terminal: result.terminal } satisfies TerminalToolDetails,
	};
}

export default function (pi: ExtensionAPI) {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;
	if (!inHcEnv()) return;

	const env = process.env;
	const selfAddress = env.HC_TERMINAL_ID!.trim();
	const socketPath = env.HC_TERMINAL_SOCKET!.trim();
	const settings = readTerminalSettings(pi);
	const broker = getSharedBroker({ socketPath, selfAddress });
	const service = new TerminalService({
		broker,
		selfAddress,
		maxTerminals: settings.maxTerminals,
	});

	let currentOwner: string | undefined;
	// 本进程见过的全部 owner（`/new` `/resume` `/fork` 会切 owner）：quit 时一并清理，
	// 否则旧会话里 adopt 进来的外部终端会残留 pi.term.owner label。挂在 globalThis 上跨 /reload 保留。
	const OWNERS_KEY = Symbol.for("pi-herdr-terminal:owners");
	const seenOwners = (() => {
		const g = globalThis as unknown as Record<symbol, Set<string> | undefined>;
		return (g[OWNERS_KEY] ??= new Set<string>());
	})();

	pi.on("session_start", (_event, ctx) => {
		currentOwner = resolveOwnerId(ctx.sessionManager.getSessionId(), env);
		seenOwners.add(currentOwner);
	});

	pi.on("session_shutdown", async (event, ctx) => {
		if (event.reason !== "quit") return; // reload / new / resume / fork 都留着终端与 broker
		if (currentOwner) seenOwners.add(currentOwner);
		if (ctx) seenOwners.add(resolveOwnerId(ctx.sessionManager.getSessionId(), env));
		const owners = [...seenOwners];
		seenOwners.clear();
		for (const owner of owners) {
			try {
				await service.cleanupOwner(owner);
			} catch {
				// 退出清理尽力而为
			}
		}
		closeSharedBroker();
	});

	// ─── TUI 渲染器 ───

	pi.registerEntryRenderer<TerminalListEntry>(TERMINAL_LIST_ENTRY, terminalListEntryRenderer);

	const info = (lines: EntryLine[]): void => {
		pi.appendEntry<TerminalListEntry>(TERMINAL_LIST_ENTRY, { lines });
	};

	// ─── 模型工具 ───

	const prompt = piHerdrTerminalPrompt;

	pi.registerTool({
		name: "terminal",
		label: "Terminal",
		description: prompt.declarations.terminal.description,
		promptSnippet: prompt.system.snippets.terminal,
		promptGuidelines: [
			prompt.system.guidelines.use,
			prompt.system.guidelines.shared,
			prompt.system.guidelines.incremental,
			prompt.system.guidelines.wait,
			prompt.system.guidelines.cleanup(settings.maxTerminals),
		],
		parameters: Type.Object({
			action: StringEnum(ACTIONS, { description: prompt.declarations.terminal.parameters.action }),
			terminal: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.terminal })),
			name: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.name })),
			cwd: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.cwd })),
			command: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.command })),
			text: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.text })),
			keys: Type.Optional(
				Type.Array(Type.String(), {
					description: prompt.declarations.terminal.parameters.keys,
					minItems: 1,
				}),
			),
			scrollback: Type.Optional(
				Type.Number({
					description: prompt.declarations.terminal.parameters.scrollback,
					minimum: 0,
					maximum: MAX_SCROLLBACK_LINES,
				}),
			),
			wait: Type.Optional(StringEnum(WAIT_VALUES, { description: prompt.declarations.terminal.parameters.wait })),
			match: Type.Optional(Type.String({ description: prompt.declarations.terminal.parameters.match })),
			ignoreCase: Type.Optional(Type.Boolean({ description: prompt.declarations.terminal.parameters.ignoreCase })),
			timeout: Type.Optional(
				Type.Number({
					description: prompt.declarations.terminal.parameters.timeout,
					minimum: 0,
					maximum: 120,
				}),
			),
		}),
		executionMode: "sequential",
		renderCall(args, theme) {
			return renderTerminalCall(args as TerminalCallArgs, theme);
		},
		renderResult: renderTerminalResult,

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const typed = params as TerminalToolArgs;
			const owner = resolveOwnerId(ctx.sessionManager.getSessionId(), env);
			const cwd = ctx.cwd || process.cwd();
			const commonWait = {
				...(typed.wait !== undefined ? { wait: typed.wait } : {}),
				...(typed.match !== undefined ? { match: typed.match } : {}),
				...(typed.ignoreCase !== undefined ? { ignoreCase: typed.ignoreCase } : {}),
				...(typed.timeout !== undefined ? { timeout: typed.timeout } : {}),
			};
			try {
				switch (typed.action) {
					case "open": {
						const openParams: TerminalOpenParams = {
							...(typed.name !== undefined ? { name: typed.name } : {}),
							...(typed.cwd !== undefined ? { cwd: typed.cwd } : {}),
							...(typed.command !== undefined ? { command: typed.command } : {}),
							...commonWait,
						};
						const result = await service.open(owner, cwd, openParams, signal);
						return readAnswer("open", result);
					}
					case "send": {
						const sendParams: TerminalSendParams = {
							terminal: typed.terminal ?? "",
							text: typed.text ?? "",
							...commonWait,
						};
						const result = await service.send(owner, sendParams, signal);
						return readAnswer("send", result);
					}
					case "keys": {
						const keysParams: TerminalKeysParams = {
							terminal: typed.terminal ?? "",
							keys: typed.keys ?? [],
							...commonWait,
						};
						const result = await service.keys(owner, keysParams, signal);
						return readAnswer("keys", result);
					}
					case "read": {
						const readParams: TerminalReadParams = {
							terminal: typed.terminal ?? "",
							...commonWait,
						};
						const result = await service.read(owner, readParams, signal);
						return readAnswer("read", result);
					}
					case "capture": {
						const result = await service.capture(owner, {
							terminal: typed.terminal ?? "",
							...(typed.scrollback !== undefined ? { scrollback: typed.scrollback } : {}),
						});
						return captureAnswer(result);
					}
					case "list": {
						const rows = await service.list(owner);
						const text = rows.length === 0 ? prompt.results.listEmpty() : rows.map((row) => prompt.results.listRow(row)).join("\n");
						return {
							content: [{ type: "text" as const, text }],
							details: { action: "list" } satisfies TerminalToolDetails,
						};
					}
					case "close": {
						const result = await service.close(owner, { terminal: typed.terminal ?? "" });
						return {
							content: [{ type: "text" as const, text: prompt.results.closed(result.terminal) }],
							details: { action: "close", terminal: result.terminal } satisfies TerminalToolDetails,
						};
					}
					default: {
						return {
							content: [
								{
									type: "text" as const,
									text: `${ERROR_PREFIX}${prompt.errors.unknownAction(String(typed.action))}`,
								},
							],
							details: { action: String(typed.action), error: prompt.errors.unknownAction(String(typed.action)) } satisfies TerminalToolDetails,
						};
					}
				}
			} catch (error) {
				const message = error instanceof TerminalError ? error.message : errorMessage(error);
				return {
					content: [{ type: "text" as const, text: `${ERROR_PREFIX}${message}` }],
					details: { action: typed.action, error: message } satisfies TerminalToolDetails,
				};
			}
		},
	});

	// ─── 人工入口：/terminal ───

	const USAGE: EntryLine[] = [
		{ text: "terminal · 会话终端", tone: "text" },
		{ text: "/terminal [list]        列出当前会话的终端", tone: "dim" },
		{ text: "/terminal new           在当前目录打开一个人工终端", tone: "dim" },
		{ text: "/terminal adopt <t>     把已有 hc 终端纳入当前会话", tone: "dim" },
		{ text: "/terminal show <t>      在 Herdr 里显示/聚焦终端", tone: "dim" },
	];

	const rowLine = (row: Awaited<ReturnType<TerminalService["list"]>>[number]): EntryLine => ({
		text: `${row.terminal}${row.name ? ` (${row.name})` : ""} · ${prompt.results.stateText(row)} · ${row.cwd} · opened by ${row.opener}`,
		tone: row.running ? "text" : "dim",
	});

	const showTerminal = async (address: string): Promise<EntryLine[]> => {
		const focus = await pi.exec("herdr-app", ["do", "pane.focus", "--terminal", address]).catch(() => undefined);
		if (focus?.code === 0) return [{ text: `Focused ${address} in Herdr.`, tone: "success" }];
		const keep = await pi
			.exec("herdr-app", ["do", "terminal.keep", "--terminal", address, "--place", "down"])
			.catch(() => undefined);
		if (keep?.code === 0) {
			await pi.exec("herdr-app", ["do", "pane.focus", "--terminal", address]).catch(() => undefined);
			return [{ text: `Shown ${address} in Herdr.`, tone: "success" }];
		}
		return [{ text: `Could not open ${address} in Herdr. Attach with: hc attach ${address}`, tone: "muted" }];
	};

	pi.registerCommand("terminal", {
		description: "终端：/terminal [list] | new | adopt <t> | show <t>",
		getArgumentCompletions: (prefix) => {
			if (prefix.trim().includes(" ")) return null;
			const typed = prefix.trim();
			const options = ["list", "new", "adopt", "show"];
			const items = options.filter((o) => o.startsWith(typed)).map((o) => ({ value: o, label: o }));
			return items.length > 0 ? items : null;
		},
		handler: async (rawArgs, ctx) => {
			const args = rawArgs.trim();
			const parts = args ? args.split(/\s+/) : [];
			const head = parts[0] ?? "list";
			const owner = resolveOwnerId(ctx.sessionManager.getSessionId(), env);
			const cwd = ctx.cwd || process.cwd();
			if (head === "list") {
				try {
					const rows = await service.list(owner);
					if (rows.length === 0) {
						info([{ text: "No terminals in this session.", tone: "muted" }]);
						return;
					}
					info([
						{ text: `${rows.length} terminal(s) in this session`, tone: "text" },
						{ text: "", tone: "dim" },
						...rows.map(rowLine),
					]);
				} catch (error) {
					info([{ text: `✗ ${errorMessage(error)}`, tone: "error" }]);
				}
				return;
			}
			if (head === "new") {
				try {
					const terminal = await service.newPersonTerminal(owner, cwd);
					info([
						{ text: `Opened ${terminal.address} in this session.`, tone: "success" },
						{ text: `cwd: ${terminal.cwd}`, tone: "dim" },
					]);
				} catch (error) {
					info([{ text: `✗ ${errorMessage(error)}`, tone: "error" }]);
				}
				return;
			}
			if (head === "adopt" || head === "show") {
				const target = parts[1];
				if (!target) {
					info([{ text: `✗ 用法：/terminal ${head} <terminal>`, tone: "error" }, ...USAGE]);
					return;
				}
				try {
					if (head === "adopt") {
						const adopted = await service.adopt(owner, target);
						info([{ text: `Adopted ${adopted.address} into this session.`, tone: "success" }]);
					} else {
						const terminal = await service.resolveTerminal(owner, target);
						info(await showTerminal(terminal.address));
					}
				} catch (error) {
					info([{ text: `✗ ${errorMessage(error)}`, tone: "error" }]);
				}
				return;
			}
			info([{ text: `✗ 未知子命令：${head}`, tone: "error" }, ...USAGE]);
		},
	});
}
