// The Windows rewrites (`fix.ts`) on their own: the pure functions, and the extension's `beforeTool` hook calling them.
// The temp folder is given, so the cases run on every platform; the worker's own Windows gate is a facet setup and is
// not exercised here.
import assert from "node:assert/strict";
import { normalize } from "node:path";
import { describe, it } from "node:test";
import type { ToolHookCall, ToolHooks } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fixBashCommand, fixedArguments, fixTmpPath } from "../fix.ts";
import { windowsFixExtension } from "../worker.ts";

/** A Windows temp folder, as `os.tmpdir()` gives it there. */
const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";

/** A call as the hooks see it. */
function call(name: string, args: ToolHookCall["arguments"]): ToolHookCall {
	return { type: "toolCall", id: "c1", name, arguments: args };
}

/** The extension's `beforeTool` hook, over `TEMP`. */
function beforeTool(): ToolHooks["beforeTool"] {
	const registration = windowsFixExtension(TEMP).hooks?.[0];
	assert.ok(registration !== undefined, "the extension has a hook");
	const handlers = registration.handlers as Pick<ToolHooks, "beforeTool">;
	assert.ok(handlers.beforeTool !== undefined, "the hook is a beforeTool hook");
	return handlers.beforeTool;
}

describe("fixTmpPath", () => {
	it("maps /tmp and paths below it into the temp folder", () => {
		assert.equal(fixTmpPath("/tmp", TEMP), TEMP);
		assert.equal(fixTmpPath("/tmp/shot.png", TEMP), normalize(`${TEMP}/shot.png`));
		assert.equal(fixTmpPath("/tmp/a/b/c.txt", TEMP), normalize(`${TEMP}/a/b/c.txt`));
		assert.equal(fixTmpPath("/tmp/", TEMP), normalize(`${TEMP}/`));
	});

	it("leaves every other path unchanged", () => {
		for (const path of ["/tmpfoo", "/tmpfoo/x", "/tmp\\a", "/var/tmp/x", "tmp/x", "C:/tmp/x", "/other", ""]) {
			assert.equal(fixTmpPath(path, TEMP), path);
		}
	});
});

describe("fixBashCommand", () => {
	it("rewrites >nul to >/dev/null, any case and with an optional space", () => {
		assert.equal(fixBashCommand("echo hi >nul"), "echo hi >/dev/null");
		assert.equal(fixBashCommand("echo hi > nul"), "echo hi >/dev/null");
		assert.equal(fixBashCommand("echo hi >NUL"), "echo hi >/dev/null");
		assert.equal(fixBashCommand("cmd 2>nul"), "cmd 2>/dev/null");
		assert.equal(fixBashCommand("cmd >Nul 2>&1"), "cmd >/dev/null 2>&1");
		assert.equal(fixBashCommand("cmd >>nul"), "cmd >>/dev/null");
		assert.equal(fixBashCommand("a >nul && b >nul"), "a >/dev/null && b >/dev/null");
	});

	it("leaves other text unchanged", () => {
		for (const command of ["echo hi >null", "echo hi >nul2", "echo nul", "echo hi >/dev/null", "echo hi", ""]) {
			assert.equal(fixBashCommand(command), command);
		}
	});
});

describe("fixedArguments", () => {
	it("rewrites the path of the path tools and keeps the other arguments", () => {
		for (const name of ["read", "write", "edit", "grep", "find", "ls"]) {
			const args = { path: "/tmp/x.txt", offset: 3, ok: true };
			assert.deepEqual(fixedArguments(name, args, TEMP), {
				path: normalize(`${TEMP}/x.txt`),
				offset: 3,
				ok: true,
			});
			assert.deepEqual(args, { path: "/tmp/x.txt", offset: 3, ok: true }, "the arguments are not mutated");
		}
	});

	it("rewrites the command of bash and keeps the other arguments", () => {
		assert.deepEqual(fixedArguments("bash", { command: "echo hi >nul", timeout: 5 }, TEMP), {
			command: "echo hi >/dev/null",
			timeout: 5,
		});
	});

	it("answers undefined when nothing is rewritten", () => {
		assert.equal(fixedArguments("read", { path: "src/app.ts" }, TEMP), undefined);
		assert.equal(fixedArguments("read", { path: "/tmpfoo" }, TEMP), undefined);
		assert.equal(fixedArguments("read", { path: 3 }, TEMP), undefined);
		assert.equal(fixedArguments("bash", { command: "ls -la" }, TEMP), undefined);
		assert.equal(fixedArguments("bash", { command: "echo hi >null" }, TEMP), undefined);
		assert.equal(fixedArguments("bash", { command: 5 }, TEMP), undefined);
		assert.equal(fixedArguments("codemode", { code: "return 1" }, TEMP), undefined);
		assert.equal(fixedArguments("write", { path: "/tmp/x", content: "hi" }, TEMP)?.path, normalize(`${TEMP}/x`));
	});

	it("leaves tools outside the two sets alone", () => {
		assert.equal(fixedArguments("powershell", { command: "echo hi >nul" }, TEMP), undefined);
		assert.equal(fixedArguments("read_extra", { path: "/tmp/x" }, TEMP), undefined);
	});
});

describe("the extension's beforeTool hook", () => {
	it("returns the rewritten arguments for a matching call and undefined for the rest", async () => {
		const hook = beforeTool();
		const api = {} as never;
		assert.deepEqual(await hook(call("read", { path: "/tmp/a.txt", limit: 10 }), api, context), {
			arguments: { path: normalize(`${TEMP}/a.txt`), limit: 10 },
		});
		assert.deepEqual(await hook(call("bash", { command: "npm test >nul" }), api, context), {
			arguments: { command: "npm test >/dev/null" },
		});
		assert.equal(await hook(call("read", { path: "README.md" }), api, context), undefined);
		assert.equal(await hook(call("codemode", { code: "return 1" }), api, context), undefined);
	});

	it("builds one extension named after the plugin, with one hook", () => {
		const extension = windowsFixExtension(TEMP);
		assert.equal(extension.name, "vksir.windows-fix.agent");
		assert.equal(extension.hooks?.length, 1);
	});
});
