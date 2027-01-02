/**
 * `waitFor` —— 在输出环 + 流事件上等待，与 Pi Roam 的 `output-wait.ts` 同款。
 *
 * - quiet：多久没有新字节（默认 500ms）；
 * - exit：程序结束 / 流关闭；
 * - match：从 `from` 开始的最近 64K 纯文本匹配正则（多行；可选 i）；输出成块到达，命中测试前
 *   settle 50ms；
 * - timeout：到点返回 `timeout`（调用方当 check-in，不是错误）。
 *
 * 全程事件驱动，不轮询。
 */

import { plainText } from "./plain-text.ts";
import type { OutputRing } from "./output-ring.ts";

/** 等待结束的原因；`closed` 表示终端记录被关闭/删除。 */
export type Waited = "quiet" | "exit" | "match" | "timeout" | "closed";

/** 一次等待的条件（与 Pi Roam 的 `TerminalWait` 同形）。 */
export type TerminalWait =
	| { until: "quiet"; quietMs?: number; timeoutMs: number }
	| { until: "exit"; timeoutMs: number }
	| { until: "match"; pattern: string; ignoreCase: boolean; timeoutMs: number };

/** waitFor 需要的终端视图：broker 的 terminal track 满足它。 */
export interface WaitTerminal {
	readonly ring: OutputRing;
	/** 程序已结束（或流 CLOSE 报告结束）。 */
	readonly ended: boolean;
	/** 终端已被关闭/移除/停止跟踪。 */
	readonly closed: boolean;
	/** 输出追加、结束、关闭时调用 listener；返回取消函数。 */
	watch(listener: () => void): () => void;
}

/** 每次等待的最长秒数（与 Pi Roam 一致）。 */
export const MAX_TIMEOUT_S = 120;
/** quiet 的默认静默时长。 */
const DEFAULT_QUIET_MS = 500;
/** match 只测最近这么多纯文本。 */
const MATCH_WINDOW = 64 * 1024;
/** 输出分块到达时，match 测试前的短暂沉淀。 */
const MATCH_SETTLE_MS = 50;

/** 在 `terminal` 上从 `from` 起按 `wait` 等待；`signal` 中止时 reject。 */
export function waitFor(
	terminal: WaitTerminal,
	from: number,
	wait: TerminalWait,
	signal?: AbortSignal,
): Promise<Waited> {
	const pattern = wait.until === "match" ? new RegExp(wait.pattern, wait.ignoreCase ? "mi" : "m") : undefined;
	return new Promise<Waited>((resolve, reject) => {
		let quiet: ReturnType<typeof setTimeout> | undefined;
		let check: ReturnType<typeof setTimeout> | undefined;
		const matches = () => {
			if (!pattern) return false;
			const { bytes } = terminal.ring.since(Math.max(from, terminal.ring.end - MATCH_WINDOW));
			return pattern.test(plainText(new TextDecoder().decode(bytes)));
		};
		const settle = () => {
			clearTimeout(timeout);
			clearTimeout(quiet);
			clearTimeout(check);
			unwatch();
			signal?.removeEventListener("abort", abort);
		};
		const finish = (why: Waited) => {
			settle();
			resolve(why);
		};
		const abort = () => {
			settle();
			reject(signal?.reason ?? new Error("aborted"));
		};
		const changed = () => {
			if (terminal.closed) finish(pattern !== undefined && matches() ? "match" : "closed");
			else if (terminal.ended) finish(pattern !== undefined && matches() ? "match" : "exit");
			else if (wait.until === "quiet") {
				clearTimeout(quiet);
				quiet = setTimeout(() => finish("quiet"), wait.quietMs ?? DEFAULT_QUIET_MS);
			} else if (pattern !== undefined && check === undefined) {
				check = setTimeout(() => {
					check = undefined;
					if (matches()) finish("match");
				}, MATCH_SETTLE_MS);
			}
		};
		const timeout = setTimeout(() => finish("timeout"), wait.timeoutMs);
		const unwatch = terminal.watch(changed);
		if (signal?.aborted) {
			abort();
			return;
		}
		signal?.addEventListener("abort", abort, { once: true });
		if (pattern !== undefined && matches()) finish("match");
		else changed();
	});
}
