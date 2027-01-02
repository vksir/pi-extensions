// The VK Title plugin's texts people read: its kind's title and ticks, and its Settings part (the switch and the title
// model). English and Simplified Chinese (`zh-Hans`); keys are names, never English.

import { titlePlugin } from "./plugin.ts";

export const messages = titlePlugin.messages({
	en: {
		kindTitle: "VK Title",
		tickRead: "Read",
		tickEdit: "Edit",
		enabled: "Automatic session titles",
		enabledHint: "Name a new session with a short AI-generated title from its first message.",
		modelNote: "Leave the title model as “No model” to follow the session's own model.",
		hiddenLine: "Disabled here: new sessions here and below keep their first message as the name.",
	},
	"zh-Hans": {
		kindTitle: "VK Title",
		tickRead: "读取",
		tickEdit: "编辑",
		enabled: "自动给会话起标题",
		enabledHint: "新会话发出第一条消息后，用模型把它概括成一句短标题作为会话名。",
		modelNote: "标题模型选「No model」表示跟随会话自己的模型。",
		hiddenLine: "已在此处停用：此处及下级的新会话保留首条消息作为名字。",
	},
});
