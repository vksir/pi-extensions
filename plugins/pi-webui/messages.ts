// The VK WebUI plugin's own texts people read (the page's new controls). Texts that belong to the built-in sessions and
// coding plugins are read from their own message catalogs, so their translations apply here too. English and Simplified
// Chinese (`zh-Hans`); keys are names, never English.

import { webuiPlugin } from "./plugin.ts";

export const messages = webuiPlugin.messages({
	en: {
		removeRecent: (folder: string) => `Remove ${folder} from recent folders`,
		archiveSession: (name: string) => `Archive ${name}`,
	},
	"zh-Hans": {
		removeRecent: (folder: string) => `从最近文件夹中移除 ${folder}`,
		archiveSession: (name: string) => `归档 ${name}`,
	},
});
