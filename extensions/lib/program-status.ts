/**
 * OSC 7501 输出适配器。
 *
 * pi 内核的 ProgramStatusReporter 只认「这一轮 run 有没有结束」；它不知道本进程还有
 * 有限 bg 任务或待触发的 cron。这里做一层**单向输出适配**：
 * - 内核写 working → 原样放行；
 * - 内核写 done / idle，但活动状态 `oscWorking` 仍为真 → 改写为 working；
 * - 活动状态回到空闲 → 补写内核原本想写的 done / idle（中止时为 idle）。
 *
 * 为什么只包 stdout：
 * - pi 没有给扩展暴露设置 7501 的 API；
 * - 7501 是程序写给终端的输出协议，不是内部事件总线（内部状态用 lib/activity.ts）。
 *
 * 约束：
 * - 只有见过内核至少写过一次 7501 才工作：终端不支持时不能凭空写，否则会污染画面；
 * - blocked / error / clear 永远原样放行，活动状态不能盖住弹窗和错误；
 * - 只改 state 字段，保留内核带来的 app / msg 等参数；
 * - 用 Symbol 保存原始 write，`/reload` 时新实例可以替换旧适配器。
 */

const OSC7501 = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const ADAPTER_KEY = Symbol.for("pi-herdr-agent:program-status-adapter");

interface StatusAdapterSymbol {
	original: (...args: unknown[]) => boolean;
}

type PatchedWrite = typeof process.stdout.write & {
	[ADAPTER_KEY]?: StatusAdapterSymbol;
};

interface ParsedStatus {
	state: string;
	pairs: string[];
}

function parseStatus(body: string): ParsedStatus | undefined {
	const pairs = body.split(":");
	let state: string | undefined;
	for (const pair of pairs) {
		if (pair.startsWith("state=")) {
			state = pair.slice("state=".length);
			break;
		}
	}
	return state ? { state, pairs } : undefined;
}

function withState(pairs: readonly string[], state: string): string[] {
	let replaced = false;
	const out = pairs.map((pair) => {
		if (pair.startsWith("state=")) {
			replaced = true;
			return `state=${state}`;
		}
		return pair;
	});
	return replaced ? out : [`state=${state}`, ...out];
}

function encode(status: ParsedStatus, state: string): string {
	const pairs = withState(status.pairs, state);
	if (!pairs.some((pair) => pair.startsWith("app="))) pairs.push("app=pi");
	return `\x1b]7501;${pairs.join(":")}\x1b\\`;
}

export interface StatusAdapter {
	/** 活动状态变化后调用；必要时补写一条 7501。 */
	refresh(): void;
	/** 仅当当前 stdout.write 仍是本适配器时恢复原始 write。 */
	dispose(): void;
}

/**
 * 安装/替换进程级适配器。`getWorking` 是当前活动状态的 `oscWorking`；旧适配器会被替换，
 * 因此 `/reload` 不需要手动 dispose。
 */
export function installStatusAdapter(getWorking: () => boolean): StatusAdapter {
	const current = process.stdout.write as PatchedWrite;
	// 旧实例的原始 write 在符号里；新实例直接以它为底座，避免层层包装。
	const original = current[ADAPTER_KEY]?.original ?? (current as (...args: unknown[]) => boolean);

	let supported = false;
	/** 内核最后一次真正想落的状态（done / idle 等），用于活动结束后补写。 */
	let lastNative: ParsedStatus | undefined;
	/** 最后一次实际交给终端的状态。 */
	let lastApplied: string | undefined;
	/** 活动期间被压住的 done / idle。 */
	let pendingResting: "done" | "idle" | undefined;

	const emit = (status: ParsedStatus, state: string): void => {
		original.call(process.stdout, encode(status, state));
		lastApplied = state;
	};

	const rewrite = (text: string): string => {
		// TUI 每帧都走 stdout；没有 7501 的字符串（绝大多数）不做正则。
		if (!text.includes("]7501;")) return text;
		return text.replace(OSC7501, (match, body: string) => {
			const parsed = parseStatus(body);
			if (!parsed) return match;
			supported = true;
			if (parsed.state === "clear") {
				lastApplied = "clear";
				return match;
			}
			if (parsed.state === "blocked" || parsed.state === "error") {
				lastApplied = parsed.state;
				pendingResting = undefined;
				return match;
			}
			if (parsed.state === "working") {
				lastNative = parsed;
				lastApplied = "working";
				return match;
			}
			if (parsed.state === "done" || parsed.state === "idle") {
				lastNative = parsed;
				pendingResting = parsed.state;
				if (getWorking()) {
					lastApplied = "working";
					return encode(parsed, "working");
				}
				lastApplied = parsed.state;
				return match;
			}
			lastNative = parsed;
			lastApplied = parsed.state;
			return match;
		});
	};

	const patched = function (chunk: unknown, ...rest: unknown[]): boolean {
		const text = typeof chunk === "string" ? rewrite(chunk) : chunk;
		return original.call(process.stdout, text, ...rest);
	} as PatchedWrite;
	patched[ADAPTER_KEY] = { original };
	process.stdout.write = patched;

	const refresh = (): void => {
		if (!supported) return;
		if (lastApplied === "clear" || lastApplied === "blocked" || lastApplied === "error") return;
		const working = getWorking();
		if (working) {
			if (lastApplied === "working") return;
			const source = lastNative ?? { state: "done", pairs: ["app=pi"] };
			emit(source, "working");
			return;
		}
		if (lastApplied !== "working") return;
		const resting = pendingResting ?? "done";
		const source = lastNative ?? { state: resting, pairs: ["app=pi"] };
		emit(source, resting);
	};

	return {
		refresh,
		dispose() {
			if (process.stdout.write === patched) process.stdout.write = original as typeof process.stdout.write;
		},
	};
}
