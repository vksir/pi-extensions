import assert from "node:assert/strict";
import { test } from "node:test";

import { installStatusAdapter } from "../extensions/lib/program-status.ts";

const OSC = (body: string): string => `\x1b]7501;${body}\x1b\\`;

interface Capture {
	adapter: ReturnType<typeof installStatusAdapter>;
	writes: string[];
	original: typeof process.stdout.write;
	restore: () => void;
}

function capture(getWorking: () => boolean): Capture {
	const original = process.stdout.write;
	const writes: string[] = [];
	process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
		const text = String(chunk);
		if (text.includes("]7501;")) {
			writes.push(text);
			return true;
		}
		return original.call(process.stdout, chunk as string, ...(rest as any[]));
	}) as typeof process.stdout.write;
	const adapter = installStatusAdapter(getWorking);
	return {
		adapter,
		writes,
		original,
		restore() {
			adapter.dispose();
			process.stdout.write = original;
		},
	};
}

test("working 期间的 done / idle 被改写成 working", () => {
	let working = true;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=working:app=pi"));
		assert.deepEqual(t.writes, [OSC("state=working:app=pi")]);

		process.stdout.write(OSC("state=done:app=pi:msg=Y2hpbGQ="));
		assert.equal(t.writes.length, 2);
		assert.match(t.writes[1]!, /state=working/);
		assert.match(t.writes[1]!, /msg=Y2hpbGQ=/);

		process.stdout.write(OSC("state=idle:app=pi"));
		assert.match(t.writes[2]!, /state=working/);

		working = false;
		t.adapter.refresh();
		assert.match(t.writes[3]!, /state=idle/);
	} finally {
		t.restore();
	}
});

test("活动结束时补写内核原本想写的 done", () => {
	let working = true;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=working:app=pi"));
		process.stdout.write(OSC("state=done:app=pi:msg=cm9vdA=="));
		working = false;
		t.adapter.refresh();
		const last = t.writes.at(-1)!;
		assert.match(last, /state=done/);
		assert.match(last, /msg=cm9vdA==/);
	} finally {
		t.restore();
	}
});

test("blocked / error / clear 原样放行，不被活动状态盖住", () => {
	let working = true;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=blocked:app=pi:kind=permission"));
		assert.match(t.writes[0]!, /state=blocked/);

		process.stdout.write(OSC("state=error:app=pi"));
		assert.match(t.writes[1]!, /state=error/);

		process.stdout.write(OSC("state=clear:app=pi"));
		assert.match(t.writes[2]!, /state=clear/);

		working = false;
		t.adapter.refresh();
		assert.equal(t.writes.length, 3);
	} finally {
		t.restore();
	}
});

test("没见过内核 7501 时不凭空写", () => {
	let working = true;
	const t = capture(() => working);
	try {
		t.adapter.refresh();
		working = false;
		t.adapter.refresh();
		assert.deepEqual(t.writes, []);
	} finally {
		t.restore();
	}
});

test("活动从不 working 变成 working 时补写一条", () => {
	let working = false;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=done:app=pi"));
		working = true;
		t.adapter.refresh();
		assert.equal(t.writes.length, 2);
		assert.match(t.writes[1]!, /state=working/);
	} finally {
		t.restore();
	}
});

test("一次 write 含多条 7501 时逐条处理", () => {
	let working = true;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=working:app=pi") + OSC("state=done:app=pi"));
		assert.equal(t.writes.length, 1);
		const out = t.writes[0]!;
		assert.equal(out.match(/state=working/g)?.length, 2);
		assert.doesNotMatch(out, /state=done/);
	} finally {
		t.restore();
	}
});

test("重复 install 替换旧适配器，dispose 恢复原始 write", () => {
	const original = process.stdout.write;
	const writes: string[] = [];
	const captureFn = ((chunk: unknown) => {
		writes.push(String(chunk));
		return true;
	}) as typeof process.stdout.write;
	process.stdout.write = captureFn;

	const first = installStatusAdapter(() => true);
	process.stdout.write(OSC("state=done:app=pi"));
	assert.match(writes.at(-1)!, /state=working/);

	const second = installStatusAdapter(() => false);
	process.stdout.write(OSC("state=done:app=pi"));
	assert.match(writes.at(-1)!, /state=done/);
	assert.doesNotMatch(writes.at(-1)!, /state=working/);

	second.dispose();
	assert.equal(process.stdout.write, captureFn);
	// 旧适配器的 dispose 不能把新适配器/原始 write 再改回去。
	first.dispose();
	assert.equal(process.stdout.write, captureFn);

	process.stdout.write = original;
});

test("缺 app 时改写会补 app=pi", () => {
	let working = true;
	const t = capture(() => working);
	try {
		process.stdout.write(OSC("state=done"));
		assert.match(t.writes.at(-1)!, /state=working/);
		assert.match(t.writes.at(-1)!, /app=pi/);
	} finally {
		t.restore();
	}
});
