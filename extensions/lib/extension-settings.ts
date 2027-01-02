/**
 * 本仓库所有扩展的设置清单，以及 `/extension-setting` 写 settings.json 的实现。
 *
 * 配置位置固定为 `extensionSetting.<扩展名>.<键>`，例如：
 *
 *   { "extensionSetting": { "pi-bg": { "enabled": false, "hud": true } } }
 *
 * `enabled` 是所有扩展共有的总开关，默认 true；其余字段按扩展自己的语义解释。
 *
 * 这里的人给看的 label 必须用英文：它们只出现在 `/extension-setting` 的 TUI 里，
 * 与项目里「人看的中文、模型看的英文」的文档约定分开。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writeJsonFileAtomic } from "./json.ts";
import { asRecord, EXTENSION_SETTINGS_KEY } from "./settings.ts";

export type ExtensionSettingKind = "boolean" | "number" | "string" | "stringList";

export interface ExtensionSettingField {
	/** settings.json 里的键名。 */
	key: string;
	kind: ExtensionSettingKind;
	/** TUI 里的短名称。 */
	label: string;
	/** 未配置时的默认值；只用于显示，运行时由各扩展自己兜底。 */
	defaultValue?: unknown;
	/** 没有默认值时显示的回退文案。 */
	fallbackLabel?: string;
	/** number 专用：是否只接受整数。 */
	integer?: boolean;
	/** number 专用：允许的最小值。 */
	min?: number;
	/** number 专用：允许的最大值。 */
	max?: number;
	/** string 专用：输入框占位。 */
	placeholder?: string;
}

export interface ExtensionSettingSpec {
	/** 与扩展文件名、`extensionSetting` 下的键一致。 */
	key: string;
	fields: readonly ExtensionSettingField[];
}

export const EXTENSION_SETTING_SPECS: readonly ExtensionSettingSpec[] = [
	{
		key: "pi-balance",
		fields: [],
	},
	{
		key: "pi-bg",
		fields: [
			{
				key: "promoteAfterSeconds",
				kind: "number",
				label: "Promote after (seconds)",
				defaultValue: 180,
			},
			{
				key: "hud",
				kind: "boolean",
				label: "HUD",
				defaultValue: true,
			},
		],
	},
	{
		key: "pi-btw",
		fields: [],
	},
	{
		key: "pi-context",
		fields: [],
	},
	{
		key: "pi-cron",
		fields: [],
	},
	{
		key: "pi-extension-setting",
		fields: [],
	},
	{
		key: "pi-herdr-agent",
		fields: [
			{
				key: "maxDepth",
				kind: "number",
				label: "Max agent depth",
				defaultValue: 4,
				integer: true,
				min: 0,
				max: 8,
			},
			{
				key: "groupHistoryMaxBytes",
				kind: "number",
				label: "Group history max bytes",
				defaultValue: 51200,
				integer: true,
				min: 1024,
				max: 1048576,
			},
		],
	},
	{
		key: "pi-herdr-terminal",
		fields: [
			{
				key: "maxTerminals",
				kind: "number",
				label: "Max agent terminals",
				defaultValue: 8,
				integer: true,
				min: 1,
				max: 32,
			},
			{
				key: "showInHerdr",
				kind: "boolean",
				label: "Show terminals in Herdr",
				defaultValue: true,
			},
		],
	},
	{
		key: "pi-notify",
		fields: [
			{
				key: "disableInHerdr",
				kind: "boolean",
				label: "Disable in herdr",
				defaultValue: false,
			},
		],
	},
	{
		key: "pi-progress",
		fields: [
			{
				key: "maxLines",
				kind: "number",
				label: "Widget lines",
				defaultValue: 5,
				integer: true,
				min: 1,
				max: 10,
			},
		],
	},
	{
		key: "pi-skill-visibility",
		fields: [
			{
				key: "hidden",
				kind: "stringList",
				label: "Hidden skills",
				defaultValue: [],
			},
		],
	},
	{
		key: "pi-title",
		fields: [
			{
				key: "autoName",
				kind: "boolean",
				label: "Auto tab name",
				defaultValue: false,
			},
			{
				key: "autoNameModel",
				kind: "string",
				label: "Tab title model",
				fallbackLabel: "(current model)",
				placeholder: "provider/id",
			},
		],
	},
	{
		key: "pi-token-stats",
		fields: [],
	},
	{
		key: "pi-windows-fix",
		fields: [],
	},
];

/** 配置面板里看到的值：未配置时显示扩展自己的默认值。 */
export function formatExtensionSettingValue(field: ExtensionSettingField, value: unknown): string {
	const effective = value === undefined ? field.defaultValue : value;
	if (effective === undefined) return field.fallbackLabel ?? "(not set)";
	if (field.kind === "boolean") return effective === true ? "true" : "false";
	if (field.kind === "stringList") {
		const items = Array.isArray(effective) ? effective.filter((item): item is string => typeof item === "string") : [];
		return items.length === 0 ? "[]" : items.join(", ");
	}
	return String(effective);
}

export type ExtensionSettingParseResult =
	| { ok: true; value?: unknown; remove?: boolean }
	| { ok: false; error: string };

/** 把 TUI 输入解析成 settings.json 里的值；空输入表示删除该键、回到默认。 */
export function parseExtensionSettingValue(
	field: ExtensionSettingField,
	raw: string,
): ExtensionSettingParseResult {
	const text = raw.trim();
	if (text === "") return { ok: true, remove: true };

	if (field.kind === "boolean") {
		const lower = text.toLowerCase();
		if (["true", "1", "yes", "on"].includes(lower)) return { ok: true, value: true };
		if (["false", "0", "no", "off"].includes(lower)) return { ok: true, value: false };
		return { ok: false, error: "Expected true/false (also accepts 1/0, on/off)." };
	}

	if (field.kind === "number") {
		const value = Number(text);
		if (!Number.isFinite(value)) return { ok: false, error: `Not a number: ${text}` };
		if (field.integer && !Number.isInteger(value)) return { ok: false, error: "Expected an integer." };
		if (field.min !== undefined && value < field.min) return { ok: false, error: `Minimum is ${field.min}.` };
		if (field.max !== undefined && value > field.max) return { ok: false, error: `Maximum is ${field.max}.` };
		return { ok: true, value };
	}

	if (field.kind === "string") return { ok: true, value: raw.trim() };

	// stringList：优先按 JSON 数组解析，否则每行一项。逗号不拆，避免破坏 `{a,b}` 这种 glob。
	// 只有首尾都是方括号才尝试 JSON，`[abc]` 这类合法 glob 不会被误判。
	if (text.startsWith("[") && text.endsWith("]")) {
		try {
			const parsed = JSON.parse(text);
			if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
				return { ok: false, error: "Expected a JSON array of strings." };
			}
			return { ok: true, value: parsed };
		} catch {
			// 不是 JSON：按普通 glob 文本走下面的逐行解析。
		}
	}
	return { ok: true, value: raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) };
}

function globalSettingsPath(): string {
	return join(getAgentDir(), "settings.json");
}

function readGlobalSettingsForWrite(): Record<string, unknown> {
	const path = globalSettingsPath();
	if (!existsSync(path)) return {};
	const parsed: unknown = JSON.parse(readFileSync(path, "utf-8").replace(/^\uFEFF/, ""));
	const record = asRecord(parsed);
	if (!record) throw new Error("settings.json root is not an object.");
	return record;
}

function writeGlobalSettings(settings: Record<string, unknown>): string {
	const path = globalSettingsPath();
	writeJsonFileAtomic(path, settings);
	return path;
}

/**
 * 写入全局 settings.json 的 `extensionSetting.<key>.<field>`。
 * `undefined` 表示删除该键；旧顶层键不再读取，也不在这里改动。
 */
export function writeGlobalExtensionField(key: string, field: string, value: unknown): string {
	const settings = readGlobalSettingsForWrite();
	const root = asRecord(settings[EXTENSION_SETTINGS_KEY]) ?? {};
	const entry = { ...(asRecord(root[key]) ?? {}) };

	if (value === undefined) {
		delete entry[field];
	} else {
		entry[field] = value;
	}

	if (Object.keys(entry).length > 0) root[key] = entry;
	else delete root[key];
	if (Object.keys(root).length > 0) settings[EXTENSION_SETTINGS_KEY] = root;
	else delete settings[EXTENSION_SETTINGS_KEY];

	return writeGlobalSettings(settings);
}
