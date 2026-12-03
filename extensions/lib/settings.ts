/**
 * settings.json 中扩展配置的读取。
 *
 * 扩展配置统一放在 `extensionSetting.<扩展名>` 下：
 *
 *   {
 *     "extensionSetting": {
 *       "pi-bg": { "enabled": true, "hud": true }
 *     }
 *   }
 *
 * 加载阶段 `pi.getSettings()` 还不可用（action 方法只在 runner 绑定后可用），但
 * 「关掉扩展」必须发生在注册工具/命令之前，所以这里退化为直接读 settings.json。
 * 旧版的顶层键（`pi-bg`、`pi-title` …）仍作为兼容读取，嵌套键优先。
 */

import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readJsonFile } from "./json.ts";

/** settings.json 中所有扩展配置的根键。 */
export const EXTENSION_SETTINGS_KEY = "extensionSetting";

/** 普通对象判定；数组与 null 都不算。 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function mergeRecords(
	...records: readonly (Record<string, unknown> | undefined)[]
): Record<string, unknown> | undefined {
	const defined = records.filter((record): record is Record<string, unknown> => record !== undefined);
	return defined.length === 0 ? undefined : Object.assign({}, ...defined);
}

function readJsonSettings(path: string): Record<string, unknown> {
	return asRecord(readJsonFile<unknown>(path, undefined)) ?? {};
}

/**
 * 直接读全局与项目 settings.json，并按 pi 的口径合并：
 * - 顶层对象按键深合并（旧版扩展配置可能全局与项目各写了一半）；
 * - `extensionSetting` 再按扩展名、扩展内字段合并，项目优先。
 *
 * 读取失败（文件不存在、JSON 损坏）按空配置处理。
 */
export function readSettingsFiles(): Record<string, unknown> {
	const global = readJsonSettings(join(getAgentDir(), "settings.json"));
	const project = readJsonSettings(join(process.cwd(), CONFIG_DIR_NAME, "settings.json"));
	const merged: Record<string, unknown> = { ...global, ...project };

	// 顶层对象深合并一层：旧版扩展配置（如 `pi-bg`）全局与项目各写一半时不能丢字段。
	for (const [key, value] of Object.entries(global)) {
		const globalRecord = asRecord(value);
		const projectRecord = asRecord(project[key]);
		if (globalRecord && projectRecord) merged[key] = { ...globalRecord, ...projectRecord };
	}

	const globalRoot = asRecord(global[EXTENSION_SETTINGS_KEY]);
	const projectRoot = asRecord(project[EXTENSION_SETTINGS_KEY]);
	if (globalRoot || projectRoot) {
		const root: Record<string, unknown> = {};
		const names = new Set([...Object.keys(globalRoot ?? {}), ...Object.keys(projectRoot ?? {})]);
		for (const name of names) {
			const entry = mergeRecords(asRecord(globalRoot?.[name]), asRecord(projectRoot?.[name]));
			if (entry) root[name] = entry;
		}
		merged[EXTENSION_SETTINGS_KEY] = root;
	}
	return merged;
}

/** 从一份 settings 快照里取某个扩展的配置；旧顶层键与嵌套键合并，嵌套优先。 */
export function extensionEntryOf(settings: Record<string, unknown>, key: string): Record<string, unknown> {
	const nestedRoot = asRecord(settings[EXTENSION_SETTINGS_KEY]);
	const nested = asRecord(nestedRoot?.[key]);
	const legacy = asRecord(settings[key]);
	return mergeRecords(legacy, nested) ?? {};
}

/**
 * 读取设置快照：优先用 pi 的合并结果；扩展加载阶段 getSettings 会抛错，退化为读文件。
 * 测试里的假 pi 可能根本没有 getSettings，直接按空配置处理（默认全开）。
 */
function settingsForRead(pi: ExtensionAPI): Record<string, unknown> {
	if (typeof pi.getSettings !== "function") return {};
	try {
		return asRecord(pi.getSettings()) ?? {};
	} catch {
		return readSettingsFiles();
	}
}

/** 读取某个扩展键下的对象配置；缺失或不是普通对象时返回空对象。 */
export function readExtensionSettings<T extends object>(pi: ExtensionAPI, key: string): T {
	return extensionEntryOf(settingsForRead(pi), key) as T;
}

/**
 * 扩展总开关：显式 `enabled: false` 关闭。兼容 pi-notify 旧键 `disable: true`，
 * 两者同时存在时以 `enabled` 为准。
 */
export function isExtensionEnabledIn(settings: Record<string, unknown>, key: string): boolean {
	const entry = extensionEntryOf(settings, key);
	if (entry.enabled === false) return false;
	if (entry.enabled === undefined && entry.disable === true) return false;
	return true;
}

/** `isExtensionEnabledIn` 的 pi 包装；可在扩展加载阶段调用。 */
export function isExtensionEnabled(pi: ExtensionAPI, key: string): boolean {
	return isExtensionEnabledIn(settingsForRead(pi), key);
}

/** 过滤出字符串数组；非数组返回空数组，非字符串项静默丢弃。 */
export function readStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}
