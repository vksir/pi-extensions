// The plugin's texts people read: its tools kind's Settings and Cron jobs panel (its tools note, the panel's cards
// and form), the Cron jobs side pane and session summary chip, its refusals, and the card a fired job draws in a
// transcript. English and Simplified Chinese (`zh-Hans`), picked by the page's language automatically; keys are names,
// never English.

import { cronPlugin } from "./plugin.ts";

export const messages = cronPlugin.messages({
	en: {
		// Its tools kind's Settings (switchesPage): the note, what hiding it means, the one tool's row.
		kindTitle: "VK Cron",
		toolsNote: "Agents can schedule prompts for this session to run on a cron schedule.",
		toolsHidden: "Disabled here: agents here and below get no cron tool.",
		toolCron: "Cron jobs",
		toolCronLine: "Create, list and delete this session's cron jobs.",

		// The Cron jobs side entry and the session's composer summary chip.
		paneTitle: "Tasks",
		summaryTitle: "Tasks",
		summaryLabel: (count: number, next: string) => `Tasks: ${count} ${count === 1 ? "job" : "jobs"}, ${next}`,
		summaryOpen: "Manage tasks",

		// The Cron jobs panel.
		jobsHeading: "Cron jobs",
		jobsCount: (count: number) => (count === 1 ? "1 job" : `${count} jobs`),
		jobsNote: "Jobs of this session: each fire sends its prompt to this session's agent.",
		jobsEmpty: "No cron jobs in this session.",
		jobsEmptyHint: "Add one below, or ask Pi to schedule a task.",
		jobsReadOnly: "Only session editors can add or delete jobs.",
		addHeading: "Add a cron job",
		scheduleLabel: "Schedule",
		schedulePlaceholder: "15m, 1h30m, or 0 9 * * 1-5",
		scheduleNote: "An interval or a 5-field cron expression. Leave empty for every 15 minutes.",
		promptLabel: "Prompt",
		promptPlaceholder: "What should the agent do each time?",
		recurringLabel: "Repeat",
		recurringLine:
			"On: repeat on the schedule, and run its first iteration now. Off: fire once at its one time, then delete the job.",
		recurringBadge: "Repeating",
		oneShot: "One-shot",
		addButton: "Add cron job",
		added: (id: string) => `Added ${id}.`,
		delete: "Delete",
		deleteLabel: (id: string) => `Delete cron job ${id}`,
		nextIn: (within: string) => `next in ${within}`,
		firedCount: (count: number) => (count === 1 ? "fired 1x" : `fired ${count}x`),
		missedCount: (count: number) => `${count} missed`,
		noteDefault: "No schedule given: every 15 minutes.",
		noteFirstRun: "Its first iteration is sent now.",
		noteMinute: "Under a minute: cron's smallest step is a minute, so it runs every minute.",
		noteHours: (hours: number) => `Rounded to every ${hours} hours.`,
		noteDays: (days: number) => `Rounded to every ${days} days.`,
		noteMonths: (months: number) => `Rounded to every ${months} months.`,

		// Refusals of a create or a delete (a person's, from the panel).
		emptyPrompt: "Write the prompt the agent should act on.",
		invalidSchedule: (text: string) =>
			`"${text}" is neither a 5-field cron expression (minute hour day-of-month month day-of-week) nor an interval such as 15m or 1h30m.`,
		noNextRun: (cron: string) => `The schedule ${cron} matches no time in the next year.`,
		tooMany: (max: number) => `This Pi already has ${max} cron jobs: delete one first.`,

		// The card a fired job draws in a transcript (entryRenderer).
		cardHead: (id: string, human: string, fire: number) => `${id} · ${human} · fire ${fire}`,
		cardCatchUp: "catch-up",
	},
	"zh-Hans": {
		kindTitle: "VK Cron",
		toolsNote: "Agent 可以按 cron 排期为这个会话安排要运行的提示词。",
		toolsHidden: "已在此处停用：此处及下级无法使用 cron 工具。",
		toolCron: "定时任务",
		toolCronLine: "创建、列出和删除本会话的定时任务。",

		paneTitle: "任务",
		summaryTitle: "任务",
		summaryLabel: (count: number, next: string) => `任务：${count} 个，${next}`,
		summaryOpen: "管理任务",

		jobsHeading: "定时任务",
		jobsCount: (count: number) => `${count} 个任务`,
		jobsNote: "本会话的定时任务：每次触发都会把提示词发给本会话的 agent。",
		jobsEmpty: "本会话还没有定时任务。",
		jobsEmptyHint: "在下方添加，或直接让 Pi 安排一个任务。",
		jobsReadOnly: "只有会话编辑者可以添加或删除任务。",
		addHeading: "添加定时任务",
		scheduleLabel: "排期",
		schedulePlaceholder: "15m、1h30m 或 0 9 * * 1-5",
		scheduleNote: "可填间隔或 5 字段 cron 表达式；留空默认每 15 分钟。",
		promptLabel: "提示词",
		promptPlaceholder: "每次触发时让 agent 做什么？",
		recurringLabel: "重复",
		recurringLine: "开启：按排期重复执行，并立即运行第一轮。关闭：只在指定时间触发一次，然后自动删除。",
		recurringBadge: "循环",
		oneShot: "一次性",
		addButton: "添加定时任务",
		added: (id: string) => `已添加 ${id}。`,
		delete: "删除",
		deleteLabel: (id: string) => `删除定时任务 ${id}`,
		nextIn: (within: string) => `${within}后`,
		firedCount: (count: number) => `已触发 ${count} 次`,
		missedCount: (count: number) => `漏跑 ${count} 次`,
		noteDefault: "未填排期：默认每 15 分钟。",
		noteFirstRun: "已立即发送第一轮。",
		noteMinute: "不到一分钟：cron 最小单位是分钟，将每分钟运行。",
		noteHours: (hours: number) => `已取整为每 ${hours} 小时。`,
		noteDays: (days: number) => `已取整为每 ${days} 天。`,
		noteMonths: (months: number) => `已取整为每 ${months} 个月。`,

		emptyPrompt: "请填写 agent 要执行的提示词。",
		invalidSchedule: (text: string) =>
			`“${text}”既不是 5 字段 cron 表达式（分 时 日 月 周），也不是 15m、1h30m 这样的间隔。`,
		noNextRun: (cron: string) => `排期 ${cron} 在未来一年内没有匹配的时间。`,
		tooMany: (max: number) => `这个 Pi 已有 ${max} 个定时任务：请先删除一个。`,

		cardHead: (id: string, human: string, fire: number) => `${id} · ${human} · 第 ${fire} 次触发`,
		cardCatchUp: "补跑",
	},
});
