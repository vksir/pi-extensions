/**
 * 终端最新输出的一段原始字节环 —— 供 agent 增量读与等待使用。
 *
 * 与 Pi Roam 的 `output-ring.ts` 同款：字节按**绝对偏移**寻址（偏移从这条流被跟踪时起算），
 * 环容量固定；`since(from)` 返回从 `from` 到当前末尾的字节，并给出 `skipped`（`from` 之后已经
 * 掉出环的字节数，或从未到达过的空洞）。读游标是绝对偏移，所以即使前段被挤出环，后续读仍能
 * 准确知道漏了多少。
 */

export class OutputRing {
	private readonly buffer: Uint8Array;
	/** 最新字节之后的绝对偏移。 */
	private endOffset = 0;
	/** 环里仍保留的最旧字节的绝对偏移。 */
	private startOffset = 0;

	constructor(capacity: number) {
		this.buffer = new Uint8Array(capacity);
	}

	/** 末尾的绝对偏移（下一个字节的偏移）。 */
	get end(): number {
		return this.endOffset;
	}

	/** 环里最旧保留字节的绝对偏移。 */
	get start(): number {
		return this.startOffset;
	}

	/** 在末尾追加字节；满了就先丢最旧的。 */
	append(bytes: Uint8Array): void {
		const capacity = this.buffer.length;
		const kept = bytes.length > capacity ? bytes.subarray(bytes.length - capacity) : bytes;
		const at = (this.endOffset + bytes.length - kept.length) % capacity;
		const first = Math.min(kept.length, capacity - at);
		this.buffer.set(kept.subarray(0, first), at);
		if (first < kept.length) this.buffer.set(kept.subarray(first), 0);
		this.endOffset += bytes.length;
		this.startOffset = Math.max(this.startOffset, this.endOffset - capacity);
	}

	/** 把末尾直接推进到 `offset`（中间字节服务端没收到/已丢弃）：此前的内容全部算漏掉。 */
	skipTo(offset: number): void {
		if (offset <= this.endOffset) return;
		this.endOffset = offset;
		this.startOffset = offset;
	}

	/** 从 `from` 到末尾的字节；`skipped` 是 `from` 之后环里已经没有的字节数。 */
	since(from: number): { readonly bytes: Uint8Array; readonly skipped: number } {
		const begin = Math.min(Math.max(from, this.startOffset), this.endOffset);
		const skipped = Math.max(0, this.startOffset - from);
		const length = this.endOffset - begin;
		const capacity = this.buffer.length;
		const at = begin % capacity;
		const bytes = new Uint8Array(length);
		const first = Math.min(length, capacity - at);
		bytes.set(this.buffer.subarray(at, at + first));
		if (first < length) bytes.set(this.buffer.subarray(0, length - first), first);
		return { bytes, skipped };
	}
}
