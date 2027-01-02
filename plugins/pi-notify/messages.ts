// The plugin's texts people read: its settings kind's title and ticks, its Settings part (the task-notification
// switches and the browser permission row) and its hidden line. English and Simplified Chinese (`zh-Hans`); keys are
// names, never English.

import { notifyPlugin } from "./plugin.ts";

export const messages = notifyPlugin.messages({
	en: {
		kindTitle: "VK Notify",
		tickRead: "Read",
		tickEdit: "Edit",
		enabled: "Task notifications",
		enabledHint:
			"Show a browser notification when a session's agent finishes its task, while a Pi page is open in this browser with notifications allowed.",
		notifyWhenFocused: "Notify while Pi is focused",
		notifyWhenFocusedHint:
			"Show notifications even while a Pi page is in the foreground. Turned off, only notify while Pi is in the background.",
		permission: "Browser notifications",
		permissionHint: "The browser asks once for this Pi's address.",
		allow: "Enable browser notifications",
		allowed: "Allowed",
		denied: "Blocked in this browser's site settings",
		deniedHint: "Allow notifications for this site in the browser's site settings, then reload the page.",
		unsupported: "Not available in this browser",
		unsupportedHint: "Browser notifications need the Notification API in a secure context (HTTPS).",
		hiddenLine: "Disabled here: no notifications here or below.",
	},
	"zh-Hans": {
		kindTitle: "VK Notify",
		tickRead: "读取",
		tickEdit: "编辑",
		enabled: "任务通知",
		enabledHint: "打开着 Pi 页面且已允许通知时，会话的 agent 完成任务会在浏览器所在机器的桌面右下角弹出系统通知。",
		notifyWhenFocused: "窗口在前台时也通知",
		notifyWhenFocusedHint: "Pi 页面在前台（有焦点）时也弹出通知。关闭后只在 Pi 处于后台时通知。",
		permission: "浏览器通知",
		permissionHint: "浏览器会为这个 Pi 的地址询问一次权限。",
		allow: "启用浏览器通知",
		allowed: "已允许",
		denied: "已在浏览器站点设置中禁止",
		deniedHint: "请在浏览器的站点设置里允许此站点的通知，然后刷新页面。",
		unsupported: "此浏览器不可用",
		unsupportedHint: "浏览器通知需要安全上下文（HTTPS）下的 Notification API。",
		hiddenLine: "已在此处停用：此处及下级不发送通知。",
	},
});
