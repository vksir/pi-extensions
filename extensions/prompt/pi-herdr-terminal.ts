/**
 * pi-herdr-terminal 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md，改动前的审核流程见 docs/prompt-review.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

/** 错误结果的统一前缀。 */
export const ERROR_PREFIX = "Error: ";

/** 终端窗口字段的只读视图（结果文案与状态短语用）。 */
export interface TerminalPromptView {
	terminal: string;
	name?: string;
	running: boolean;
	foreground?: string;
	foregroundUnknown?: boolean;
	exitCode?: number;
	status?: string | null;
	statusKind?: string | null;
	cwd?: string;
}

/** `wait` 的取值；`none` 表示不等。 */
export type TerminalWaitArg = "quiet" | "exit" | "none";

/** 一次成功调用的 waited 值。 */
export type TerminalWaited = "quiet" | "exit" | "match" | "timeout" | "closed";

/** 读取结果（read / open / send / keys 共用）的附加字段。 */
export interface TerminalReadView {
	output: string;
	screen: boolean;
	skipped: number;
	waited?: TerminalWaited;
	/** 重连/丢弃 paint 后输出可能有缺口。 */
	gap?: boolean;
	/** 只拿到可见屏幕时的原因（working / blocked / error）。 */
	screenOnly?: string;
}

/** capture 的附加字段。 */
export interface TerminalCaptureView {
	output: string;
	complete: boolean;
	how: string;
	why?: string | null;
}

/** list 的一行。 */
export interface TerminalListRowView extends TerminalPromptView {
	opener: "agent" | "person";
	cwd: string;
}

export const piHerdrTerminalPrompt = {
	// ─── 常驻·工具声明（每次请求随参数 schema 序列化） ───

	declarations: {
		terminal: {
			// 常驻·工具声明。讲清工具是什么、和 bash 的分工、共享终端的含义。
			description:
				"Open and drive interactive terminals in herdr: dev servers, REPLs, TUI programs, and windows shared with the person. Each terminal is one live window the person can watch and type in, so their input and output appear in your reads. Use bash instead for commands that finish on their own.",
			parameters: {
				// 常驻·工具声明。动作语义集中在这里，参数描述不复述。
				action:
					"open: start a new terminal. send: type text and press Enter. keys: press named keys. read: read the output since your last read. capture: show the terminal's screen and history without advancing your read position. list: list this session's terminals. close: close a terminal and end its program.",
				// 常驻·工具声明。
				terminal: "Terminal address (t7) or name. Required for send, keys, read, capture, and close.",
				// 常驻·工具声明。
				name: "Name for a new terminal: 1-32 chars of a-z, 0-9, '.', '_' or '-'. Unique among live terminals.",
				// 常驻·工具声明。
				cwd: "Folder to start in, relative to your working directory or full. Defaults to your working directory.",
				// 常驻·工具声明。
				command: "A shell command line typed into the new terminal and submitted with Enter.",
				// 常驻·工具声明。
				text: "Text to type into the terminal and submit with Enter.",
				// 常驻·工具声明。
				keys: "Key names to press in order: enter, esc, tab, up, down, left, right, ctrl+c, alt+x, f5, a, ...",
				// 常驻·工具声明。
				scrollback: "History lines before the screen to include with capture (0 by default, at most 2000).",
				// 常驻·工具声明。
				wait: "What to wait for before answering: quiet (no new output for a moment), exit (the program ends), or none. Ignored when match is given.",
				// 常驻·工具声明。
				match: "Wait until the new output matches this JavaScript regular expression (multiline), instead of wait. A leading (?i) ignores case.",
				// 常驻·工具声明。
				ignoreCase: "match ignores case.",
				// 常驻·工具声明。
				timeout: "Longest wait in seconds (at most 120). A timeout is not an error.",
			},
		},
	},

	// ─── 常驻·系统提示词 ───

	system: {
		snippets: {
			terminal: "Open and drive interactive terminals shared with the person",
		},
		guidelines: {
			use: "Use terminal for interactive programs, dev servers, REPLs, TUI programs, and windows shared with the person. Use bash for commands that finish on their own.",
			shared:
				"The person can watch and type in any session terminal at any time. Read the screen before sending keys to a terminal the person may be using.",
			incremental: "read returns only output since your last read. Use capture when you need the current screen again.",
			wait: "After starting a long-running program, wait for its ready output or read the screen before reporting. A wait timeout is not a failure.",
			cleanup: (max: number) =>
				`Close agent terminals you no longer need. At most ${max} agent terminals can run in a session.`,
		},
	},

	// ─── 每次调用·工具返回 ───

	results: {
		/** 每次调用。窗口状态短语。 */
		stateText(view: TerminalPromptView): string {
			if (!view.running) {
				return view.exitCode === undefined ? "ended" : `exited with code ${view.exitCode}`;
			}
			if (view.status === "blocked") {
				return view.statusKind ? `blocked (${view.statusKind})` : "blocked";
			}
			if (view.foreground) return `running ${view.foreground}`;
			if (view.foregroundUnknown) return "running (cannot tell what is in front)";
			return "at the prompt";
		},

		/** 每次调用。结果头行：terminal t7 (dev) · running node · /repo。 */
		windowHeader(view: TerminalPromptView, fullScreen = false): string {
			const name = view.name ? ` (${view.name})` : "";
			const state = this.stateText(view);
			const cwd = view.cwd ? ` · ${view.cwd}` : "";
			const screen = fullScreen ? " · full-screen program, its screen:" : "";
			return `terminal ${view.terminal}${name} · ${state}${cwd}${screen}`;
		},

		/** 每次调用。read / open / send / keys 的回答正文。 */
		readText(view: TerminalPromptView, extra: TerminalReadView): string {
			const lines = [this.windowHeader(view, extra.screen)];
			if (extra.gap) lines.push(this.gapNote());
			if (extra.screenOnly) lines.push(this.screenOnly(extra.screenOnly));
			if (extra.skipped > 0) lines.push(this.leftOut(extra.skipped));
			if (extra.output !== "") lines.push(extra.output);
			if (extra.waited === "timeout" && view.running) lines.push(this.waitTimedOut(view));
			return lines.join("\n");
		},

		/** 每次调用。capture 的回答正文。 */
		captureText(view: TerminalPromptView, extra: TerminalCaptureView): string {
			const lines = [this.windowHeader(view)];
			if (!extra.complete) lines.push(this.incomplete(extra.why));
			if (extra.output !== "") lines.push(extra.output);
			return lines.join("\n");
		},

		/** 每次调用。重连/丢弃整屏后可能有输出缺口。 */
		gapNote: () => "(output may be missing from a reconnect)",

		/** 每次调用。只返回了可见屏幕。 */
		screenOnly: (why: string) => `(screen only: ${why})`,

		/** 每次调用。读结果尾部截断提示。 */
		leftOut: (count: number) => `… ${count} characters left out before this`,

		/** 每次调用。等待超时后仍在运行。 */
		waitTimedOut: (view: TerminalPromptView) => `(the wait timed out, still ${piHerdrTerminalPrompt.results.stateText(view)})`,

		/** 每次调用。capture 结果不完整。 */
		incomplete: (why?: string | null) => (why ? `(incomplete: ${why})` : "(incomplete)"),

		/** 每次调用。列表为空。 */
		listEmpty: () => "terminal list: no terminals in this session.",

		/** 每次调用。列表行；表格型文本，允许 `·` 与 `—`。 */
		listRow(row: TerminalListRowView): string {
			const name = row.name ? `${row.name} · ` : "";
			return `${row.terminal} — ${name}${row.cwd} · opened by ${row.opener} · ${piHerdrTerminalPrompt.results.stateText(row)}`;
		},

		/** 每次调用。关闭成功。 */
		closed: (terminal: string) => `terminal ${terminal} closed.`,
	},

	// ─── 每次调用·错误（由扩展拼上 ERROR_PREFIX） ───

	errors: {
		/** 每次调用。目标不存在、不属于本会话，或是 pi 自己的终端。 */
		noTerminal: (target: string) => `no terminal '${target}' in this session.`,
		/** 每次调用。目标终端是 pi 自己。 */
		notAvailable: (target: string) => `terminal '${target}' is not available.`,
		/** 每次调用。缺少必填的 terminal 参数。 */
		requiredTerminal: () => "terminal is required for this action.",
		/** 每次调用。名字不符合 hc 终端的命名规则。 */
		invalidName: (name: string) =>
			`invalid terminal name '${name}'. Use 1-32 chars of a-z, 0-9, '.', '_' or '-'.`,
		/** 每次调用。`~` 开头的工作目录无法由 hc 解析。 */
		cwdHome: () => "cwd from a home folder (~) is not supported. Give it relative or full.",
		/** 每次调用。agent 终端达到上限。 */
		tooMany: (max: number) => `at most ${max} agent terminals can run in this session. Close one first.`,
		/** 每次调用。程序处于 blocked 状态（`send` 被拒）。 */
		blocked: (target: string, kind?: string | null) =>
			`terminal '${target}' is blocked${kind ? ` (${kind})` : ""}. Read its screen and ask the user.`,
		/** 每次调用。终端已结束。 */
		finished: (target: string) => `terminal '${target}' has finished.`,
		/** 每次调用。hc 终端名冲突。 */
		nameTaken: (name: string) => `name '${name}' is already used by a live terminal.`,
		/** 每次调用。match 不是合法 JS 正则。 */
		invalidPattern: () => "match is not a valid JavaScript regular expression.",
		/** 每次调用。keys 为空。 */
		keysRequired: () => "keys is required for this action.",
		/** 每次调用。send 缺少文本。 */
		textRequired: () => "text is required for this action.",
		/** 每次调用。旧 core 没有 framed attach。 */
		attachUnsupported: () => "herdr-core does not provide a framed terminal stream. Upgrade herdr-core.",
		/** 每次调用。hc 返回的其他拒绝。 */
		herdr: (message: string) => `herdr refused the call: ${message.replace(/\.+$/, "")}.`,
		/** 每次调用。未知 action。 */
		unknownAction: (action: string) => `unknown action '${action}'.`,
	},
} as const;
