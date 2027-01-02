/**
 * VK Title 的模型可见文案（唯一来源）。
 *
 * 规则见仓库 prompt 约定（extensions/prompt/README.md、docs/prompt-review.md）：
 * - 只放会进入模型上下文的英文文案，不 import 任何插件代码；
 * - 只发给孩子辅助模型（会话起标题的一次调用），不进主 agent 上下文。
 */

/** 会话标题模型的文案。 */
export const piTitlePrompt = {
	// ─── 每次调用·辅助模型系统提示词（会话自动起标题） ───
	// 这通调用独立于主会话：只给这一个模型看，不进主 agent 上下文。
	// 输出被 code 按 JSON 解析，解析不出来时退回纯文本（见 naming.ts）。

	sessionTitle: {
		system: `Generate a short, sentence-case title that captures the main topic or goal of a conversation from its first message. The title is shown in the session list, so keep it between 2 and 6 words: at most 30 characters in English and at most 15 characters in Chinese. Capitalize only the first word and proper nouns. Write the title in the same language as the message.

Return JSON with a single "title" field.

Good examples:
{"title": "Fix mobile login"}
{"title": "Plan Q3 launch"}
{"title": "Debug failing CI"}
{"title": "修复移动端登录"}

Bad (too long): {"title": "Investigate and fix the mobile login button"}
Bad (too vague): {"title": "Code changes"}
Bad (wrong case): {"title": "Fix Mobile Login"}`,
	},
} as const;
