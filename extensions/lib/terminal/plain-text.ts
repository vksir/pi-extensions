/**
 * 终端原始输出转纯文本 —— 与 Pi Roam 的 `plain-text.ts` 同款。
 *
 * 去掉 CSI / OSC / DCS 等转义序列；CR 让行从头覆盖（进度条保留最终状态），BS 退格，
 * `CSI K` 清行；tab 与换行保留，其余控制字符丢弃；已完成行的行尾空白去掉（光标所在行保留）。
 */

const ESC = "\x1b";
const BEL = "\x07";
/** ST，字符串序列的 C1 形式结束符。 */
const ST = "\x9c";

/** 引入序列的 C1 控制字符，对应到 ES 形式 ESC 后面的字符。 */
const C1_INTRODUCERS: Readonly<Record<number, string>> = {
	155: "[",
	157: "]",
	144: "P",
	152: "X",
	158: "^",
	159: "_",
};

/** 把 `input` 变成纯文本：去掉转义序列，按终端屏幕上的最终样子逐行输出。 */
export function plainText(input: string): string {
	const lines: string[] = [];
	let line: string[] = [];
	let column = 0;
	const chars = [...input];
	const eraseInLine = (params: string) => {
		// 0 (or none): to the end; 1: to the start; 2: the whole line.
		if (params === "" || params === "0") line.length = Math.min(line.length, column);
		else if (params === "1") for (let at = 0; at < column && at < line.length; at++) line[at] = " ";
		else if (params === "2") line = new Array<string>(column).fill(" ");
	};
	const onCsi = (final: string, params: string) => {
		if (final === "K") eraseInLine(params);
	};
	for (let index = 0; index < chars.length; index++) {
		const char = chars[index] as string;
		const code = char.codePointAt(0) as number;
		if (char === ESC) {
			index = skipEscape(chars, index, onCsi);
		} else if (char === "\n") {
			lines.push(line.join("").replace(/\s+$/, ""));
			line = [];
			column = 0;
		} else if (char === "\r") {
			column = 0;
		} else if (char === "\b") {
			column = Math.max(0, column - 1);
		} else if (char === "\t" || (code >= 0x20 && code !== 0x7f && (code < 0x80 || code >= 0xa0))) {
			line[column] = char;
			column++;
		} else if (C1_INTRODUCERS[code] !== undefined) {
			index = skipSequence(chars, index, C1_INTRODUCERS[code], onCsi);
		}
		// Other control characters carry nothing.
	}
	lines.push(line.join(""));
	return lines.join("\n");
}

/** 跳过 `chars[index]` 处的 ESC 序列，回答最后一个字符的下标；`onCsi` 听到每个 CSI 的终结字符与参数。 */
function skipEscape(chars: readonly string[], index: number, onCsi: (final: string, params: string) => void): number {
	const kind = chars[index + 1];
	if (kind === undefined) return index;
	if (kind === "[" || kind === "]" || kind === "P" || kind === "X" || kind === "^" || kind === "_") {
		return skipSequence(chars, index + 1, kind, onCsi);
	}
	// ESC with intermediates (a charset's `ESC ( B`), then a final character; or ESC and one character.
	let at = index + 1;
	while (at < chars.length) {
		const code = (chars[at] as string).codePointAt(0) as number;
		if (code < 0x20 || code > 0x2f) break;
		at++;
	}
	return Math.min(at, chars.length - 1);
}

/** 跳过 `chars[index]` 处的 CSI（`kind` `[`）或字符串（OSC/DCS/SOS/PM/APC），回答最后字符下标。 */
function skipSequence(
	chars: readonly string[],
	index: number,
	kind: string,
	onCsi: (final: string, params: string) => void,
): number {
	if (kind === "[") {
		let params = "";
		for (let at = index + 1; at < chars.length; at++) {
			const char = chars[at] as string;
			const code = char.codePointAt(0) as number;
			if (code >= 0x40 && code <= 0x7e) {
				onCsi(char, params);
				return at;
			}
			params += char;
		}
		return chars.length - 1;
	}
	for (let at = index + 1; at < chars.length; at++) {
		const char = chars[at];
		if (char === ST || (kind === "]" && char === BEL)) return at;
		if (char === ESC && chars[at + 1] === "\\") return at + 1;
	}
	return chars.length - 1;
}
