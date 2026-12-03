/**
 * pi-bg 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 */

/** 错误结果的统一前缀。 */
export const ERROR_PREFIX = "Error: ";

export const piBgPrompt = {
	// ─── 常驻·工具声明（每次请求随参数 schema 序列化） ───

	declarations: {
		bashBg: {
			// 常驻·工具声明。description 与内置 bash 的语义无关，独立成句。
			description:
				"Run a bash command in the background. Returns immediately; output arrives as a message when it finishes. Tasks are stopped after 1 hour; set service: true only for long-lived servers.",
			// 常驻·工具声明。参数复用内置 bash 的 schema，另加 service。
		},
		codemodeBg: {
			// 常驻·工具声明。
			description:
				"Run a codemode script in the background. Returns immediately; the result arrives as a message when it finishes. Tasks are stopped after 1 hour; set service: true only for long-lived servers.",
		},
		service: {
			// 常驻·工具声明。两个后台工具共用的参数说明。
			description:
				"Run as a long-lived service: no 1-hour cap and not counted as working. Use only for servers or watchers that should keep running.",
		},
		bgOps: {
			// 常驻·工具声明。只讲工具是什么；动作语义在 action 的枚举描述里。
			description:
				"List, show, or kill background jobs started by bash_bg and codemode_bg, or promoted from bash and codemode.",
			parameters: {
				// 常驻·工具声明。
				action:
					"list: all jobs. show: one job's command or script, status, and output. kill: end a running job.",
				// 常驻·工具声明。
				id: "Background job id. Required for show and kill.",
			},
		},
	},

	// ─── 常驻·系统提示词 ───

	system: {
		// 常驻·系统提示词：Available tools 段的索引行。
		snippets: {
			bashBg: "Run a bash command in the background",
			codemodeBg: "Run a codemode script in the background",
			bgOps: "List, show, or kill background jobs",
		},
		/**
		 * 常驻·系统提示词：Guidelines 段的规则。
		 * 全部挂在 `bg_ops` 上：pi 把守则平铺进 rules 段，本来就不分工具；工具名是 `bg_ops`，
		 * 任务本体在文案里叫 bg job，任务引用写作 `bg_job <id>`。转后台的调用也落在同一条规则里，
		 * 不需要按后端各写一遍。`bg_ops` 只在一个后端可用时注册，名字随之收窄。
		 */
		guidelines: {
			/**
			 * 常驻·系统提示词：长命令 / 长脚本改用后台工具。
			 * 参数是后端可用性（只有一个后端时不点名模型看不见的工具）与已格式化的阈值。
			 * 不留「结果阻塞下一步」的例外：预算一到，前台长命令照样被转后台，等不出结果。
			 */
			backgroundTools: (bash: boolean, codemode: boolean, threshold: string) => {
				const tools = bash && codemode ? "bash_bg or codemode_bg" : bash ? "bash_bg" : "codemode_bg";
				const nouns = bash && codemode ? "commands or scripts" : bash ? "commands" : "scripts";
				return `Use ${tools} for ${nouns} that may take over ${threshold}.`;
			},
			// 常驻·系统提示词：service 只用于常驻服务，不参与 working，也没有 1 小时上限。
			service:
				"Use service: true only for long-lived servers or watchers. Service jobs have no 1-hour cap and do not count as working.",
			// 常驻·系统提示词：禁止对 bg job 干等（含晋升出来的任务）；输出自动回传，没别的活就结束回合。
			bgOpsWait:
				"Never wait, poll, or sleep for a bg job (including promoted ones). Its output arrives automatically when done, so continue other work or end your turn immediately.",
		},
	},

	// ─── 每次调用·工具返回 ───

	results: {
		/** 每次调用。`bash_bg` / `codemode_bg` 启动成功。 */
		started: (id: string) => `bg_job ${id} started in background.`,

		/** 每次调用。前台 bash 到点转后台；末句补回传事实（晋升路径没有描述可挂，守则在远处接不上）。 */
		promotedBash: (id: string, ran: string, activity: string) =>
			`bash promoted to bg_job ${id} after ${ran}. Still running, ${activity}. Its output arrives as a message when it finishes.`,

		/** 每次调用。前台 codemode 到点转后台；末句补回传事实，与 promotedBash 对称。 */
		promotedCodemode: (id: string, ran: string, activity: string) =>
			`codemode promoted to bg_job ${id} after ${ran}. Still running, ${activity}. Its output arrives as a message when it finishes.`,

		/** 每次调用。晋升时的活动信号：距最后一次输出多久。 */
		activityLastOutput: (ago: string) => `last output ${ago} ago`,

		/** 每次调用。晋升时的活动信号：还没有任何输出。 */
		activityNoOutput: () => "no output yet",

		/** 每次调用。codemode 晋升时的活动信号：已有几次嵌套调用，当前在跑哪一个。 */
		activityCalls: (count: number, current?: string) => {
			const noun = count === 1 ? "call" : "calls";
			return current ? `${count} ${noun} so far, current: ${current}` : `${count} ${noun} so far`;
		},

		/** 每次调用。任务超过 1 小时硬上限被中止；service 不受影响。 */
		hardTimeout: () =>
			"Stopped after the 1-hour background task limit. Use service: true only for a long-lived server.",

		/** 每次调用。`kill` 成功。 */
		killed: (id: string) => `bg_job ${id} killed.`,

		/** 每次调用。`kill` 的目标已经结束；只有拿到退出码时才能报出耗时。 */
		alreadyFinished: (id: string, exitCode?: number, took?: string) =>
			exitCode === undefined || took === undefined
				? `bg_job ${id} already finished.`
				: `bg_job ${id} already finished with exit ${exitCode} in ${took}.`,

		/** 每次调用。`list` 的表头。 */
		listSummary: (running: number, finished: number) =>
			`bg_ops list: ${running} running, ${finished} finished.`,

		/** 每次调用。`list` 没有任务。 */
		listEmpty: () => "bg_ops list: no jobs.",

		/** 每次调用。`list` / `/bg` 共用的一行；表格型文本，允许 `·` 与 `—`。参数 origin 是来源标签，不是 kind。 */
		listRow: (ref: string, origin: string, status: string, label: string) =>
			`${ref} — ${origin} · ${status} · ${label}`,

		/** 每次调用。`show` 的头行：不带标签，输入行紧随其后。 */
		showHead: (id: string, origin: string, status: string) => `bg_job ${id} — ${origin} · ${status}`,

		/** 每次调用。`show` 的输入字段：bash 用 `command:`，codemode 用 `script:`。 */
		showInput: (field: "command" | "script", value: string) => `${field}: ${value}`,

		/** 每次调用。`show` 的在跑任务还没有任何输出。 */
		showNoOutputYet: () => "(no output yet)",

		/** 每次调用。`show` 的在跑任务：后面跟已产出的部分输出。 */
		showOutputSoFar: () => "output so far:",

		/** 每次调用。`show` 的全量输出落在临时文件时追加的一行。 */
		showFullOutput: (path: string) => `full output: ${path}`,

		/** 每次调用。空输出占位，对齐内置 bash 的写法。 */
		noOutput: () => "(no output)",

		/** 每次调用。错误：缺少 id。 */
		idRequired: (action: string) => `id is required for ${action}.`,

		/** 每次调用。错误：未知 id。 */
		unknownJob: (id: string) => `no background job with id '${id}'.`,

		/** 每次调用。错误：并发上限。 */
		tooMany: (max: number) => `too many background jobs (max ${max}).`,
	},

	// ─── 每次投递·自定义消息正文 ───

	messages: {
		/** 每次投递。完成消息的头行；表格型文本，允许 `·` 与 `—`。 */
		deliveryHead: (id: string, origin: string, label: string, status: string) =>
			`[bg_job ${id}] ${origin} · ${label} — ${status}`,
	},
} as const;
