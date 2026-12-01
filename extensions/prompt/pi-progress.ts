/**
 * pi-progress 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

/** 错误结果的统一前缀。 */
export const ERROR_PREFIX = "Error: ";

export const piProgressPrompt = {
	// ─── 常驻·工具声明（每次请求随参数 schema 序列化） ───

	declarations: {
		progress: {
			// 常驻·工具声明。只说做什么；调用时机交给守则，索引行管「有这个工具」。
			description: "State your immediate goal.",
			parameters: {
				// 常驻·工具声明。
				text: "One short sentence. Say what you are doing now, not what you already did.",
			},
		},
	},

	// ─── 常驻·系统提示词（索引行 / 守则） ───

	system: {
		snippets: {
			// 常驻·系统提示词。索引行只回答「有这个工具」。
			progress: "Report progress to the user",
		},
		guidelines: {
			// 常驻·系统提示词。何时调用、何时不调用；工具名必须出现（守则平铺进 rules 段，没有前缀）。
			progress:
				"Use progress whenever you shift to a new sub-goal, change strategy, or hit a blocker during multi-step tasks. Do not call it for routine retries, polling, or consecutive actions under the same sub-goal.",
		},
	},

	// ─── 每次调用·工具返回 ───

	results: {
		/** 每次调用。设置成功；界面不显示这条，只给模型确认。 */
		shown: () => "Success.",

		errors: {
			/** 每次调用。 */
			empty: () => "progress text is empty.",
			/** 每次调用。 */
			tooLong: (max: number) => `progress text is longer than ${max} characters.`,
		},
	},
} as const;
