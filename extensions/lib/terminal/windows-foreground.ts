/**
 * Windows 前台子进程补查。
 *
 * hc 在 Windows 上通过终端自己的 Job Object 找「shell 前面最新的子进程」，但 PowerShell 等
 * shell 启动的部分子进程会 breakaway 出这个 Job（`JOB_OBJECT_LIMIT_BREAKAWAY_OK`），hc 的
 * `foreground` 于是仍报 shell 自己，无法判断是停在提示符还是正在跑程序。
 *
 * 这里在 hc 报回 shell 本身时，直接用 Windows 的进程表按父 PID 找 shell 最新的活子进程：
 * - 有子进程 → 返回它的名字（状态显示 `running <name>`）；
 * - 没有子进程 → 返回「在提示符」；
 * - 查询失败 → 调用方退回 foregroundUnknown（不再假装知道）。
 *
 * 进程表用短 TTL 缓存 + 单飞（同一时刻只起一个 PowerShell 查询），避免一次 list 对每个终端各起一次。
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface ForegroundChild {
	pid: number;
	name: string;
}

export type ShellFront = { ok: true; child?: ForegroundChild } | { ok: false; error: string };

interface ProcessRow {
	pid: number;
	parent: number;
	name: string;
	created: number;
}

/** 控制台宿主不是人在用的前台程序（与 hc 的过滤保持一致）。 */
const CONSOLE_HOSTS = new Set(["conhost.exe", "openconsole.exe"]);

/** shell 名（小写、去 .exe）：穿过嵌套 shell 继续往下找真正在跑的程序，不追进普通程序的 helper。 */
const SHELL_NAMES = new Set([
	"sh",
	"bash",
	"zsh",
	"fish",
	"dash",
	"ksh",
	"tcsh",
	"csh",
	"nu",
	"pwsh",
	"powershell",
	"cmd",
	"elvish",
	"xonsh",
	"ion",
]);

/** 进程表缓存 TTL；查询本身约 250ms（PowerShell 启动占大头）。 */
const CACHE_MS = 250;
const QUERY_TIMEOUT_MS = 4000;

let cached: { at: number; rows: ProcessRow[] } | undefined;
let inflight: Promise<ProcessRow[]> | undefined;

function powershellPath(): string {
	const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
	const full = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	return existsSync(full) ? full : "powershell.exe";
}

const SCRIPT =
	'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)|$($_.CreationDate.ToFileTimeUtc())" }';

function parseRows(stdout: string): ProcessRow[] {
	const rows: ProcessRow[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		const text = line.trim();
		if (!text) continue;
		const [pidRaw, parentRaw, name, createdRaw] = text.split("|");
		const pid = Number(pidRaw);
		const parent = Number(parentRaw);
		const created = Number(createdRaw);
		if (!Number.isFinite(pid) || !Number.isFinite(parent) || !name) continue;
		rows.push({ pid, parent, name, created: Number.isFinite(created) ? created : 0 });
	}
	return rows;
}

async function queryProcessTable(): Promise<ProcessRow[]> {
	return await new Promise<ProcessRow[]>((resolve, reject) => {
		execFile(
			powershellPath(),
			["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
			{ windowsHide: true, timeout: QUERY_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout, stderr) => {
				if (error) {
					reject(new Error(stderr.trim() || error.message));
					return;
				}
				resolve(parseRows(stdout));
			},
		);
	});
}

async function processTable(): Promise<ProcessRow[]> {
	const now = Date.now();
	if (cached && now - cached.at < CACHE_MS) return cached.rows;
	if (inflight) return inflight;
	inflight = queryProcessTable()
		.then((rows) => {
			cached = { at: Date.now(), rows };
			return rows;
		})
		.finally(() => {
			inflight = undefined;
		});
	return inflight;
}

function baseName(name: string): string {
	const lower = name.toLowerCase();
	return lower.endsWith(".exe") ? lower.slice(0, -4) : lower;
}

function newestChild(rows: ProcessRow[], parent: number): ProcessRow | undefined {
	let best: ProcessRow | undefined;
	for (const row of rows) {
		if (row.parent !== parent || row.pid === parent) continue;
		if (CONSOLE_HOSTS.has(row.name.toLowerCase())) continue;
		if (!best || row.created > best.created || (row.created === best.created && row.pid > best.pid)) best = row;
	}
	return best;
}

/** shell `shellPid` 前面最新的程序：穿过嵌套 shell 找到非 shell 的子程序；没有子进程表示停在提示符。 */
export async function resolveWindowsShellFront(shellPid: number): Promise<ShellFront> {
	let rows: ProcessRow[];
	try {
		rows = await processTable();
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	const known = rows.some((row) => row.pid === shellPid);
	if (!known) return { ok: true };
	let front = newestChild(rows, shellPid);
	for (let depth = 0; front && SHELL_NAMES.has(baseName(front.name)) && depth < 16; depth++) {
		const nested = newestChild(rows, front.pid);
		if (!nested) break;
		front = nested;
	}
	return { ok: true, ...(front ? { child: { pid: front.pid, name: front.name } } : {}) };
}
