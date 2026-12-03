/**
 * Pi Extension Setting
 *
 * 统一配置本仓库所有扩展。配置写在全局 settings.json 的
 * `extensionSetting.<扩展名>.<键>` 下，例如：
 *
 *   {
 *     "extensionSetting": {
 *       "pi-bg": { "enabled": false, "hud": true },
 *       "pi-progress": { "maxLines": 8 }
 *     }
 *   }
 *
 * 只提供一个入口：
 *   /extension-setting   交互式菜单（TUI）：选择扩展 → 切换开关 / 修改配置项
 *
 * 总开关是每个扩展共有的 `enabled`，默认 true。多数扩展在加载阶段读取配置，
 * 所以改完需要 `/reload` 才生效。写入只动全局 settings.json，项目 .pi/settings.json
 * 留给项目自己管理。
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "./lib/errors.ts";
import {
	EXTENSION_SETTING_SPECS,
	writeGlobalExtensionField,
} from "./lib/extension-settings.ts";
import { createExtensionSettingDialog } from "./lib/tui/extension-setting.ts";
import { isExtensionEnabled, readSettingsFiles } from "./lib/settings.ts";

const SETTINGS_KEY = "pi-extension-setting";

async function openSettings(ctx: ExtensionCommandContext): Promise<void> {
	await ctx.ui.custom<void>((tui, theme, _keybindings, done) =>
		createExtensionSettingDialog({
			specs: EXTENSION_SETTING_SPECS,
			settings: readSettingsFiles(),
			tui,
			theme,
			done,
			save: (key, field, value) => {
				try {
					writeGlobalExtensionField(key, field, value);
					return undefined;
				} catch (error) {
					return errorMessage(error);
				}
			},
		}),
	);
}

export default function piExtensionSetting(pi: ExtensionAPI): void {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	pi.registerCommand("extension-setting", {
		description: "Configure extension switches and options",
		handler: async (_rawArgs, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify("Extension settings need an interactive TUI.", "warning");
				return;
			}
			await openSettings(ctx);
		},
	});
}
