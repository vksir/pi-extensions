/**
 * pi-bg 的任务表：纯数据与纯函数。
 *
 * 这里不碰 pi、不碰进程、不碰时钟之外的东西，便于直接跑 node --test。
 * 任务表本身是扩展模块级变量：`session_shutdown`（`/new`、`/reload`、`/resume`、`/fork`、确认退出）
 * 会 kill 掉全部在跑任务，因此不需要 globalThis 那个跨 reload 载体（对比 ADR-0001）。
 */

export type BgKind = "bash" | "codemode";

export type BgStatus = "running" | "done" | "failed" | "killed";

/** `start` = 由 `bash_bg` / `codemode_bg` 启动；`promote` = 前台调用到点转后台。 */
export type BgOrigin = "start" | "promote";

export interface BgJob {
	id: string;
	kind: BgKind;
	origin: BgOrigin;
	/** 单行摘要：命令或脚本首行，用于列表与回传头行 */
	label: string;
	/** 工具入参原样保留，供 `bg_ops show` 显示命令/脚本 */
	input?: Record<string, unknown>;
	/** true = 长期服务：没有 1 小时硬上限，也不计入 working；默认 false = 有限任务。 */
	service?: boolean;
	/** 被 1 小时硬上限中止；只影响结果文案与排错。 */
	timedOut?: boolean;
	startedAt: number;
	status: BgStatus;
	exitCode?: number;
	durationMs?: number;
	/** 内置工具返回的正文；在跑任务里是最近一次 onUpdate 的快照 */
	output?: string;
	/** 输出被截断时，全量输出的临时文件 */
	fullOutputPath?: string;
	/** 内置工具报告的截断信息；TUI 用来画与 bash 同款的警告行 */
	truncation?: BgTruncation;
}

/** 内置工具（pi 的 TruncationResult）里 TUI 需要的几个字段。 */
export interface BgTruncation {
	/** 实际展示的行数 */
	outputLines: number;
	/** 截断前的总行数 */
	totalLines: number;
	/** 按行还是按字节截断 */
	truncatedBy: "lines" | "bytes" | null;
	/** 字节上限 */
	maxBytes: number;
}

/**
 * 任务在文本里的来源名：起过的写 `bash_bg` / `codemode_bg`，转后台的写 `bash (promoted)` /
 * `codemode (promoted)`。两种任务的 kind 相同，只有这个标签能让人和模型分清它们。
 * 只认 kind 与 origin，所以快照（`BgJobSnapshot` / `BgInfoJob`）也能直接用。
 */
export function originLabel(job: Pick<BgJob, "kind" | "origin">): string {
	return job.origin === "start" ? `${job.kind}_bg` : `${job.kind} (promoted)`;
}

/** 同时在跑的任务上限；超出直接拒绝启动 */
export const MAX_RUNNING = 64;

/** 已完成任务的保留条数，超出按完成顺序淘汰最旧的 */
export const KEEP_FINISHED = 20;

export function runningJobs<T extends BgJob>(jobs: readonly T[]): T[] {
	return jobs.filter((job) => job.status === "running");
}

export function finishedJobs<T extends BgJob>(jobs: readonly T[]): T[] {
	return jobs.filter((job) => job.status !== "running");
}

export function runningCount(jobs: readonly BgJob[]): number {
	return runningJobs(jobs).length;
}

export function findJob<T extends BgJob>(jobs: readonly T[], id: string): T | undefined {
	return jobs.find((job) => job.id === id);
}

/** 8 位十六进制任务 id，与 pi-cron 的 job id 同一形状；撞号时重摇。 */
export function newJobId(taken: (id: string) => boolean, random: () => string = defaultRandom): string {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		const id = random().replace(/-/g, "").slice(0, 8);
		if (!taken(id)) return id;
	}
	throw new Error("could not allocate a unique background job id");
}

/** 把 label 压成单行并截断；取第一条非空行，纯空内容返回空串。 */
export function summarizeLabel(text: string, max = 80): string {
	const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
	const oneLine = firstLine.replace(/\s+/g, " ").trim();
	if (oneLine.length <= max) return oneLine;
	return `${oneLine.slice(0, max - 1)}…`;
}

/**
 * 淘汰最旧的已完成任务，只在总数超出 keep 时动手；
 * 在跑任务永不被淘汰（它们的 promise 还握着 job 对象）。
 */
export function pruneFinished(jobs: BgJob[], keep: number = KEEP_FINISHED): BgJob[] {
	const finished = jobs.filter((job) => job.status !== "running");
	const excess = finished.length - keep;
	if (excess <= 0) return [];
	const dropped = new Set(finished.slice(0, excess));
	for (let index = jobs.length - 1; index >= 0; index -= 1) {
		const job = jobs[index]!;
		if (dropped.has(job)) jobs.splice(index, 1);
	}
	return [...dropped];
}

function defaultRandom(): string {
	return globalThis.crypto.randomUUID();
}
