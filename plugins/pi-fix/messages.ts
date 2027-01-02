// Pi Fix's own texts people read. Keys are names, never English; English and Simplified Chinese.

import { fixPlugin } from "./plugin.ts";

export const messages = fixPlugin.messages({
	en: {
		fork: "Fork session from here",
		forking: "Forking…",
		forkName: (name: string) => `${name} (fork)`,
		forkUnavailable: "This answer can't be forked.",
		noMake: "You can't create a session here.",
	},
	"zh-Hans": {
		fork: "从此处分叉会话",
		forking: "正在分叉…",
		forkName: (name: string) => `${name}（分叉）`,
		forkUnavailable: "这条回答无法分叉。",
		noMake: "你不能在这里创建会话。",
	},
});
