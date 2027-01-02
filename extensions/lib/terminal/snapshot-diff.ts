/**
 * 从 hc 的终端屏幕快照里提取「自上次读取以来新增的行」，避免把终端重绘（PowerShell PSReadLine、
 * 进度条等靠光标定位反复重画）按原始字节展开成大量重复文本。
 *
 * 快照来自 hc 自己的终端仿真器（`terminal.read({lines})` 的纯文本），已经正确处理光标定位、宽字符、
 * 换行与回滚；这里只做两次快照之间的差集：
 * - 尺寸未变：按行做 LCS（前后缀先削掉），返回当前快照里新增/被改写的行，未变化的行不重复返回。
 * - 尺寸变化（窗格 resize 导致重排）：按去掉换行的字符序列找公共前缀，再从当前快照对应位置切出
 *   新增文本，避免整屏重排被当成大量新内容。
 * - 首次读取（没有上次快照）：直接返回当前快照全文，作为该 owner 的未读基线。
 */

/** 行级 LCS 表上限；超过时退化为返回当前中间段（正常读写远达不到）。 */
const MAX_LCS_CELLS = 1_500_000;

/** 行级差集：返回 `curr` 中相对 `prev` 新增或被改写的行（按当前行序，`\n` 连接）。 */
export function diffNewLines(prev: readonly string[], curr: readonly string[]): string {
	let p0 = 0;
	let c0 = 0;
	while (p0 < prev.length && c0 < curr.length && prev[p0] === curr[c0]) {
		p0++;
		c0++;
	}
	let pe = prev.length;
	let ce = curr.length;
	while (pe > p0 && ce > c0 && prev[pe - 1] === curr[ce - 1]) {
		pe--;
		ce--;
	}
	const a = prev.slice(p0, pe);
	const b = curr.slice(c0, ce);
	if (b.length === 0) return "";
	if (a.length === 0) return b.join("\n");

	const n = a.length;
	const m = b.length;
	if (n * m > MAX_LCS_CELLS) return b.join("\n");

	// dp[i][j] = LCS length of a[i..] and b[j..]
	const stride = m + 1;
	const dp = new Uint32Array((n + 1) * stride);
	for (let i = n - 1; i >= 0; i--) {
		const row = i * stride;
		const next = (i + 1) * stride;
		for (let j = m - 1; j >= 0; j--) {
			dp[row + j] = a[i] === b[j] ? dp[next + j + 1]! + 1 : Math.max(dp[next + j]!, dp[row + j + 1]!);
		}
	}
	// 回溯出 equal / delete / insert，再把相邻的 delete+insert 块按「替换」配对：
	// 若旧行是新行的严格前缀（打字/进度条在一行末尾追加），只返回追加的新字符，不重复旧前缀。
	type Op = { kind: "eq" } | { kind: "del"; line: string } | { kind: "ins"; line: string };
	const ops: Op[] = [];
	let i = 0;
	let j = 0;
	while (j < m) {
		if (i < n && a[i] === b[j]) {
			ops.push({ kind: "eq" });
			i++;
			j++;
		} else if (i < n && dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
			ops.push({ kind: "del", line: a[i]! });
			i++;
		} else {
			ops.push({ kind: "ins", line: b[j]! });
			j++;
		}
	}
	const out: string[] = [];
	let dels: string[] = [];
	let inss: string[] = [];
	const flush = () => {
		for (let k = 0; k < inss.length; k++) {
			const added = inss[k]!;
			const removed = dels[k];
			out.push(removed !== undefined && added.length > removed.length && added.startsWith(removed) ? added.slice(removed.length) : added);
		}
		dels = [];
		inss = [];
	};
	for (const op of ops) {
		if (op.kind === "eq") flush();
		else if (op.kind === "del") dels.push(op.line);
		else inss.push(op.line);
	}
	flush();
	return out.join("\n");
}

/**
 * 尺寸变化时的差集：把行拼成无换行字符串找公共前缀，再从 `curr` 对应行位置切出新增文本。
 * 重排只改变换行位置、不改变字符顺序时，可以避免重排后的旧内容被重复返回。
 */
export function diffByJoinedPrefix(prev: readonly string[], curr: readonly string[]): string {
	const prevJoined = prev.join("");
	const currJoined = curr.join("");
	const max = Math.min(prevJoined.length, currJoined.length);
	let k = 0;
	while (k < max && prevJoined.charCodeAt(k) === currJoined.charCodeAt(k)) k++;
	if (k === 0) return diffNewLines(prev, curr);

	let offset = 0;
	let start = 0;
	while (start < curr.length) {
		const len = curr[start]!.length;
		if (offset + len >= k) break;
		offset += len;
		start++;
	}
	if (start >= curr.length) return "";
	const skip = k - offset;
	if (skip >= curr[start]!.length) return curr.slice(start + 1).join("\n");
	const partial = curr[start]!.slice(skip);
	const rest = curr.slice(start + 1);
	if (partial === "" && rest.length === 0) return "";
	return [partial, ...rest].join("\n");
}
