import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Container } from "@earendil-works/pi-tui";
import {
	EXTENSION_SETTING_SPECS,
	parseExtensionSettingValue,
	writeGlobalExtensionField,
} from "../extensions/lib/extension-settings.ts";
import { extensionEntryOf, isExtensionEnabledIn } from "../extensions/lib/settings.ts";

// getSettingsListTheme 的闭包读取全局 theme；测试里给一份最小初始化。
initTheme("dark", false);

// 隔离全局 settings.json：所有写入都落到临时 agent dir。
const agentDir = mkdtempSync(join(tmpdir(), "pi-extension-setting-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const settingsPath = join(agentDir, "settings.json");

after(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(agentDir, { recursive: true, force: true });
});

beforeEach(() => {
	rmSync(settingsPath, { force: true });
});

const { default: piExtensionSetting } = await import("../extensions/pi-extension-setting.ts");

interface FakeCtx {
	hasUI: boolean;
	ui: {
		select: () => Promise<string | undefined>;
		input: () => Promise<string | undefined>;
		editor: () => Promise<string | undefined>;
		notify: (message: string, type?: "info" | "warning" | "error") => void;
		custom: (factory: any, options?: unknown) => Promise<unknown>;
	};
}

type Dialog = Container & { handleInput(data: string): void };

interface Fake {
	commands: Map<string, { handler: (args: string, ctx: FakeCtx) => Promise<void> }>;
	notifies: Array<{ message: string; type?: string }>;
	calls: { select: number; input: number; editor: number; custom: number; customOptions: unknown[] };
	dialog?: Dialog;
	ctx: FakeCtx;
}

const theme = { fg: (_tone: string, text: string) => text, bold: (text: string) => text };
const tui = { requestRender: () => undefined, terminal: { rows: 40 } };

function setup(
	settings: Record<string, unknown> = {},
	options: { hasUI?: boolean } = {},
): Fake {
	const commands = new Map<string, { handler: (args: string, ctx: FakeCtx) => Promise<void> }>();
	const notifies: Array<{ message: string; type?: string }> = [];
	const calls = { select: 0, input: 0, editor: 0, custom: 0, customOptions: [] as unknown[] };
	const pi = {
		on() {},
		registerCommand(name: string, definition: { handler: (args: string, ctx: FakeCtx) => Promise<void> }) {
			commands.set(name, definition);
		},
		getSettings: () => settings,
	} as unknown as ExtensionAPI;
	piExtensionSetting(pi);

	const fake: Fake = { commands, notifies, calls, ctx: undefined as never };
	const ctx: FakeCtx = {
		hasUI: options.hasUI ?? true,
		ui: {
			select: async () => {
				calls.select += 1;
				return undefined;
			},
			input: async () => {
				calls.input += 1;
				return undefined;
			},
			editor: async () => {
				calls.editor += 1;
				return undefined;
			},
			notify: (message, type) => {
				notifies.push({ message, type });
			},
			custom: async (factory, customOptions) => {
				calls.custom += 1;
				calls.customOptions.push(customOptions);
				fake.dialog = factory(tui, theme, {}, () => undefined) as Dialog;
				return undefined;
			},
		},
	};
	fake.ctx = ctx;
	return fake;
}

async function run(fake: Fake): Promise<void> {
	await fake.commands.get("extension-setting")!.handler("", fake.ctx);
}

function readSettings(): Record<string, any> {
	return JSON.parse(readFileSync(settingsPath, "utf-8"));
}

function plain(lines: string[]): string {
	return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
}

test("扩展清单覆盖 extensions/ 下所有 pi-*.ts", async () => {
	const { readdirSync } = await import("node:fs");
	const files = readdirSync("extensions")
		.filter((name) => name.startsWith("pi-") && name.endsWith(".ts"))
		.map((name) => name.slice(0, -3))
		.sort();
	assert.deepEqual(EXTENSION_SETTING_SPECS.map((spec) => spec.key).sort(), files);
});

test("命令只打开自定义 dialog，不调用 select / input / editor，也不传 blocked", async () => {
	const fake = setup();
	await run(fake);

	assert.ok(fake.dialog, "应该创建 dialog");
	assert.equal(fake.calls.custom, 1);
	assert.equal(fake.calls.customOptions[0], undefined, "不应传 blocked 选项");
	assert.equal(fake.calls.select + fake.calls.input + fake.calls.editor, 0);
});

test("面板使用英文，且只显示设置项", async () => {
	const fake = setup();
	await run(fake);
	const text = plain(fake.dialog!.render(80));

	assert.match(text, /pi-bg/);
	assert.match(text, /Promote after \(seconds\)/);
	assert.match(text, /HUD/);
	assert.match(text, /enabled/);
	assert.doesNotMatch(text, /[\u3400-\u9fff]/, "UI 里不应出现中文");
});

test("Enter 循环 total switch，值写入 extensionSetting", async () => {
	const fake = setup();
	await run(fake);
	fake.dialog!.handleInput("\r");

	assert.deepEqual(readSettings().extensionSetting["pi-balance"], { enabled: false });
	assert.match(plain(fake.dialog!.render(80)), /pi-balance\s+disabled/);
});

test("数值子菜单：预填当前值、光标在末尾，回车保存", async () => {
	const fake = setup({ extensionSetting: { "pi-bg": { promoteAfterSeconds: 180 } } });
	await run(fake);

	fake.dialog!.handleInput("\x1b[B"); // pi-bg enabled
	fake.dialog!.handleInput("\x1b[B"); // pi-bg · Promote after
	fake.dialog!.handleInput("\r");
	const submenu = plain(fake.dialog!.render(80));
	assert.match(submenu, /pi-bg · Promote after \(seconds\)/);
	assert.match(submenu, /Enter to save/);

	for (const key of ["\x7f", "\x7f", "\x7f", "9", "0", "\r"]) fake.dialog!.handleInput(key);
	assert.equal(readSettings().extensionSetting["pi-bg"].promoteAfterSeconds, 90);
});

test("数值子菜单：非法值留在子菜单并显示英文错误", async () => {
	const fake = setup();
	await run(fake);

	fake.dialog!.handleInput("\x1b[B"); // pi-bg enabled
	fake.dialog!.handleInput("\x1b[B"); // pi-bg · Promote after
	fake.dialog!.handleInput("\r");
	for (const key of ["\x7f", "\x7f", "\x7f", "a", "b", "c", "\r"]) fake.dialog!.handleInput(key);

	const text = plain(fake.dialog!.render(80));
	assert.match(text, /Not a number: abc/);
	assert.equal(existsSync(settingsPath), false);
});

test("多行子菜单：逐行编辑 hidden 列表", async () => {
	const fake = setup();
	await run(fake);

	for (let index = 0; index < 14; index += 1) fake.dialog!.handleInput("\x1b[B"); // pi-skill-visibility hidden
	fake.dialog!.handleInput("\r");
	const keys = ["h", "e", "r", "d", "r", String.fromCharCode(92), "\r", "c", "o", "d", "e", "-", "*", "\r"];
	for (const key of keys) fake.dialog!.handleInput(key);

	assert.deepEqual(readSettings().extensionSetting["pi-skill-visibility"], {
		hidden: ["herdr", "code-*"],
	});
});

test("子菜单 Esc 返回且不写文件", async () => {
	const fake = setup();
	await run(fake);

	fake.dialog!.handleInput("\x1b[B");
	fake.dialog!.handleInput("\x1b[B");
	fake.dialog!.handleInput("\r");
	fake.dialog!.handleInput("\x1b[27;5;27~"); // 与 tui.select.cancel 同键的兜底
	fake.dialog!.handleInput("\x1b");

	assert.equal(existsSync(settingsPath), false);
});

test("没有 UI 时给出英文提示", async () => {
	const fake = setup({}, { hasUI: false });
	await run(fake);
	assert.equal(fake.notifies.at(-1)?.type, "warning");
	assert.match(fake.notifies.at(-1)?.message ?? "", /interactive TUI/);
});

test("enabled: false 时连命令都不注册", () => {
	const fake = setup({ extensionSetting: { "pi-extension-setting": { enabled: false } } });
	assert.equal(fake.commands.size, 0);
});

test("布尔值接受常见别名", () => {
	const field = EXTENSION_SETTING_SPECS.find((spec) => spec.key === "pi-bg")!.fields.find(
		(entry) => entry.key === "hud",
	)!;
	assert.deepEqual(parseExtensionSettingValue(field, "true"), { ok: true, value: true });
	assert.deepEqual(parseExtensionSettingValue(field, "off"), { ok: true, value: false });
	assert.equal(parseExtensionSettingValue(field, "maybe").ok, false);
	assert.deepEqual(parseExtensionSettingValue(field, ""), { ok: true, remove: true });
});

test("stringList 接受 JSON 数组与逐行文本，[abc] 不被误判成 JSON", () => {
	const field = EXTENSION_SETTING_SPECS.find((spec) => spec.key === "pi-skill-visibility")!.fields[0]!;
	assert.deepEqual(parseExtensionSettingValue(field, '["herdr","code-*"]'), {
		ok: true,
		value: ["herdr", "code-*"],
	});
	assert.deepEqual(parseExtensionSettingValue(field, "herdr\ncode-*\n"), {
		ok: true,
		value: ["herdr", "code-*"],
	});
	assert.deepEqual(parseExtensionSettingValue(field, "[abc]"), { ok: true, value: ["[abc]"] });
});

test("旧顶层键与嵌套键合并，嵌套优先；disable 兼容为关闭", () => {
	const settings = {
		"pi-notify": { disable: true, disableInHerdr: true },
		extensionSetting: { "pi-notify": { enabled: true } },
	};
	assert.equal(isExtensionEnabledIn(settings, "pi-notify"), true);
	assert.deepEqual(extensionEntryOf(settings, "pi-notify"), {
		disable: true,
		disableInHerdr: true,
		enabled: true,
	});
	assert.equal(isExtensionEnabledIn({ "pi-notify": { disable: true } }, "pi-notify"), false);
});

test("写全局配置时不会破坏其它 settings 字段，格式为 2 空格 JSON", () => {
	writeFileSync(settingsPath, JSON.stringify({ theme: "dark", extensionSetting: {} }, null, 2));
	writeGlobalExtensionField("pi-bg", "hud", false);
	const raw = readFileSync(settingsPath, "utf-8");
	assert.match(raw, /\n  "theme": "dark"/);
	assert.deepEqual(readSettings().extensionSetting["pi-bg"], { hud: false });
	assert.equal(readSettings().theme, "dark");
});
