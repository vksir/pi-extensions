/**
 * Pi Notify Extension
 *
 * Sends a native terminal notification when Pi agent is done and waiting for input.
 * Supports multiple terminal protocols:
 * - OSC 777: Ghostty, iTerm2, WezTerm, rxvt-unicode
 * - OSC 99: Kitty
 * - Windows toast: 系统通知（按 process.platform 判断，任意终端都生效）
 *
 * Requires pi >= 1.3.0 (agent_settled 事件携带 aborted 字段)。
 *
 * settle 之后如果任务级 `taskWorking` 仍为真（有限 bg 任务、待触发的 cron、
 * 正在工作的子代理），不发通知；这些活结束会再起一轮，等真正空闲时再提示。
 * 作为 herdr 子 agent 运行的会话（有 PI_AGENT_ID）不发：它的一轮结束不是人
 * 在等的那件事，通知只会变成噪音。
 */

import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createActivityView } from "./lib/activity.ts";
import { inHerdrEnv } from "./lib/herdr.ts";
import { readExtensionSettings } from "./lib/settings.ts";
import { basename } from "./lib/text.ts";

/** settings.json 中 "pi-notify" 键下的扩展配置 */
interface PiNotifySettings {
	/** 禁用整个扩展：任何环境下都不发通知 */
	disable?: boolean;
	/** 在 herdr 终端环境中禁用通知 */
	disableInHerdr?: boolean;
}

const SETTINGS_KEY = "pi-notify";
/** disable 默认值：默认启用通知 */
const DEFAULT_DISABLE = false;
/** disableInHerdr 默认值：herdr 环境默认启用通知 */
const DEFAULT_DISABLE_IN_HERDR = false;

function readSettings(pi: ExtensionAPI): Required<PiNotifySettings> {
	const settings = readExtensionSettings<PiNotifySettings>(pi, SETTINGS_KEY);
	return {
		disable: settings.disable ?? DEFAULT_DISABLE,
		disableInHerdr: settings.disableInHerdr ?? DEFAULT_DISABLE_IN_HERDR,
	};
}

function getTitle(): string {
	return `π - ${basename(process.cwd())}`;
}

// ─── 终端通知协议 ───

function notifyOSC777(title: string, body: string): void {
	process.stdout.write(`\x1b]777;notify;${title};${body}\x07`);
}

function notifyOSC99(title: string, body: string): void {
	// Kitty OSC 99: i=notification id, d=0 means not done yet, p=body for second part
	process.stdout.write(`\x1b]99;i=1:d=0;${title}\x1b\\`);
	process.stdout.write(`\x1b]99;i=1:p=body;${body}\x1b\\`);
}

/** 拉起 PowerShell 失败过（缺 BurntToast、被策略拦住…）就不再每轮试：每次都是一次进程创建。 */
let windowsNotifyBroken = false;

function notifyWindows(title: string, body: string): void {
	if (windowsNotifyBroken) return;
	// Install-Module -Name BurntToast
	// 单引号成对转义，防止目录名等文本破坏 PowerShell 命令
	const esc = (text: string) => text.replace(/'/g, "''");
	execFile(
		"powershell.exe",
		["-NoProfile", "-Command", `New-BurntToastNotification -Text '${esc(title)}', '${esc(body)}'`],
		{ windowsHide: true, timeout: 5000 },
		(error) => {
			// 没装 BurntToast 是常态：记下来，别每轮都再拉一次 PowerShell。
			if (error) windowsNotifyBroken = true;
		},
	);
}

function notify(title: string, body: string): void {
	if (process.platform === "win32") {
		notifyWindows(title, body);
	} else if (process.env.KITTY_WINDOW_ID) {
		notifyOSC99(title, body);
	} else {
		notifyOSC777(title, body);
	}
}

// ─── 扩展入口 ───

export default function (pi: ExtensionAPI) {
	// 视图先于本扩展的 agent_settled handler 创建：settle 时 `run` 已落成 false。
	const activity = createActivityView(pi);
	// 两代 herdr 都算，判定规则统一在 lib/herdr
	const inHerdr = inHerdrEnv();
	// getSettings 是 action 方法，工厂加载阶段不可用；首次通知时读取一次并缓存，
	// pi 重启或 /reload 重新加载扩展后缓存自动重建
	let settings: Required<PiNotifySettings> | undefined;
	let notifyTimer: ReturnType<typeof setTimeout> | undefined;

	// pi >= 1.3.0：agent_settled 事件自带 aborted 字段，无需再通过 agent_end + ctx.signal 跟踪
	pi.on("agent_settled", async (event, ctx) => {
		// 扩展也会在 RPC/JSON/print 模式下加载，
		// 直接写 process.stdout 会污染非交互输出，仅在 TUI 模式通知
		if (event.aborted || ctx.mode !== "tui") return;
		// herdr 子 agent 会话的一轮结束不面向人，不通知
		if (process.env.PI_AGENT_ID?.trim()) return;
		settings ??= readSettings(pi);
		// { "pi-notify": { "disable": true } } 整体禁用；
		// { "pi-notify": { "disableInHerdr": true } } 仅禁用 herdr 环境（herdr 环境默认启用）
		if (settings.disable) return;
		if (inHerdr && settings.disableInHerdr) return;
		// 等 settle 的所有 handler 与活动视图落定：cron / bg 可能立刻起下一轮。
		if (notifyTimer !== undefined) clearTimeout(notifyTimer);
		notifyTimer = setTimeout(() => {
			notifyTimer = undefined;
			if (activity.state.taskWorking) return;
			notify(getTitle(), "Task Completed");
		}, 0);
		notifyTimer.unref?.();
	});

	pi.on("session_shutdown", () => {
		if (notifyTimer !== undefined) {
			clearTimeout(notifyTimer);
			notifyTimer = undefined;
		}
	});
}
