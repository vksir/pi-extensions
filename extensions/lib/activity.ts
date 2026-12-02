/**
 * 进程级活动状态。
 *
 * pi-bg / pi-cron / pi-herdr-agent 各自有一份私有任务表；需要判断「这个 agent 还有没有
 * 活」的消费者不想逐个 import 它们的闭包，所以由来源扩展把快照发到 `pi.events` 上，
 * 消费者用 `createActivityView()` 订阅并派生统一状态。
 *
 * 为什么不用 globalThis 探针：
 * - 探针只能回答「忙/不忙」，无法区分「任务」「服务」「排期」「子终端」；
 * - 探针是拉取式的，来源变化时消费者不会收到通知；
 * - `pi.events` 是 pi 的进程级 EventBus，`/reload` 后仍然存在，扩展卸载时订阅会自动清理。
 *
 * 为什么不用 OSC 7501 当内部总线：
 * - 7501 是程序写给终端的输出协议，没有读取/订阅 API；
 * - 只有终端确认支持时才会发，tmux/screen、非 TUI 模式下不可靠；
 * - 它是 per-terminal 的，不是 per-process / per-tree 的。
 * OSC 只是本状态的输出适配器（见 `oscWorking` 的注释）。
 *
 * 本模块刻意只做「状态汇总」，不直接注册任何 pi 事件之外的副作用；来源与消费关系
 * 写在派生字段的注释里，改语义时先看那里。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** `pi.events` 频道名；来源扩展发布，消费者订阅。 */
export const ACTIVITY_CHANNELS = {
	/** 消费者问「现在什么状态」；来源收到后重新发布自己的快照。 */
	hello: "vksir:activity:hello",
	/** pi-bg 的有限任务与长期服务。 */
	bg: "vksir:activity:bg",
	/** pi-cron 的待触发与未来排期。 */
	cron: "vksir:activity:cron",
	/** pi-herdr-agent 的活子终端与正在工作的子终端。 */
	children: "vksir:activity:children",
} as const;

/** pi-bg 发布的快照；service 不计入 working，但仍算 keepAlive。 */
export interface BgActivity {
	/** 有 1 小时硬上限的有限后台任务。 */
	running: number;
	/** `service: true` 的长期服务，没有运行时长上限。 */
	services: number;
}

/** pi-cron 发布的快照。 */
export interface CronActivity {
	/** 已到期或存在 backlog，马上要触发。 */
	pending: number;
	/** 未来仍有排期的 job；只保活，不算 working。 */
	scheduled: number;
}

/** pi-herdr-agent 发布的快照。 */
export interface ChildrenActivity {
	/** 子终端上报 status=working 的数量。 */
	working: number;
	/** 仍然活着的子终端数量（含 idle / done / blocked）。 */
	live: number;
}

/** 来源扩展发布的原始计数。 */
export interface ActivitySnapshot {
	run: boolean;
	bgRunning: number;
	bgServices: number;
	cronPending: number;
	cronScheduled: number;
	childrenWorking: number;
	childrenLive: number;
}

/** 派生后的统一状态。 */
export interface ActivityState extends ActivitySnapshot {
	/**
	 * 父代理自己的 OSC 7501 是否应为 working。
	 *
	 * 只看本进程：`run`、有限 bg 任务、待触发的 cron；**不含子代理**——父代理的 OSC
	 * 不跟随子代理，子代理的工作由它自己的 OSC / herdr 展示。
	 *
	 * ```
	 * oscWorking = run || bgRunning > 0 || cronPending > 0
	 * ```
	 *
	 * 消费者：
	 * - `pi-herdr-agent`：安装 `lib/program-status` 适配器（仅 herdr/hc 环境），
	 *   用它决定把内核的 done/idle 压成 working，还是原样放行。
	 *
	 * 完成通知请用更宽的 `taskWorking`，不要直接用这个字段。
	 */
	oscWorking: boolean;

	/**
	 * cron 的唤醒门禁：整棵树没活才允许 cron 插入新消息。
	 *
	 * 包含：`run`、有限 bg 任务、正在工作的子终端。
	 * 不包含：`cronPending`（否则 cron 会自己卡死自己）、`bgServices`、未来 cron 排期、
	 * 只 idle 的子终端。
	 *
	 * ```
	 * busyForCron = run || bgRunning > 0 || childrenWorking > 0
	 * ```
	 *
	 * 消费者：
	 * - `pi-cron`：定时器到期、`agent_settled` 后的 backlog 补跑、活动状态变为空闲时的唤醒。
	 */
	busyForCron: boolean;

	/**
	 * 任务级 working：本进程 + 正在工作的子代理。
	 *
	 * ```
	 * taskWorking = oscWorking || busyForCron
	 *             = run || bgRunning > 0 || cronPending > 0 || childrenWorking > 0
	 * ```
	 *
	 * 不含 service、未来 cron 排期、idle / done 子代理：这些只保活，不代表还有活。
	 *
	 * 消费者：
	 * - `pi-notify`：settle 后若仍为 working，抑制“完成”通知；
	 * - `pi-title`（后续可选）：标题动画是否继续转。
	 */
	taskWorking: boolean;

	/**
	 * 进程是否还有必须保住的东西：任何 bg（任务或服务）、cron（待触发或未来排期）、
	 * 活着的子终端。
	 *
	 * ```
	 * keepAlive = busyForCron || bgServices > 0 || cronPending > 0
	 *           || cronScheduled > 0 || childrenLive > 0
	 * ```
	 *
	 * 注意 `keepAlive` 比 `busyForCron` 宽：service、未来排期、idle 子终端都只保活，
	 * 不算“正在工作”。
	 *
	 * 消费者：
	 * - `pi-herdr-agent` 的空闲销毁：`keepAlive` 为真时不计时、不退出。
	 * - 将来的保活/休眠策略（如果有）也只能读这个字段，不要另起一套判断。
	 */
	keepAlive: boolean;
}

/** 纯函数：来源快照 → 统一状态。便于单测，不依赖 pi。 */
export function deriveActivity(snapshot: ActivitySnapshot): ActivityState {
	const oscWorking = snapshot.run || snapshot.bgRunning > 0 || snapshot.cronPending > 0;
	const busyForCron = snapshot.run || snapshot.bgRunning > 0 || snapshot.childrenWorking > 0;
	const taskWorking = oscWorking || busyForCron;
	const keepAlive =
		busyForCron ||
		snapshot.bgServices > 0 ||
		snapshot.cronPending > 0 ||
		snapshot.cronScheduled > 0 ||
		snapshot.childrenLive > 0;
	return { ...snapshot, oscWorking, busyForCron, taskWorking, keepAlive };
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 发布 pi-bg 快照。 */
export function publishBg(pi: ExtensionAPI, data: BgActivity): void {
	pi.events.emit(ACTIVITY_CHANNELS.bg, data);
}

/** 发布 pi-cron 快照。 */
export function publishCron(pi: ExtensionAPI, data: CronActivity): void {
	pi.events.emit(ACTIVITY_CHANNELS.cron, data);
}

/** 发布 pi-herdr-agent 子终端快照。 */
export function publishChildren(pi: ExtensionAPI, data: ChildrenActivity): void {
	pi.events.emit(ACTIVITY_CHANNELS.children, data);
}

/** 来源扩展注册：消费者发 hello 时重新发布自己的当前快照。 */
export function onActivityHello(pi: ExtensionAPI, handler: () => void): () => void {
	return pi.events.on(ACTIVITY_CHANNELS.hello, handler);
}

function sameState(left: ActivityState, right: ActivityState): boolean {
	return (
		left.run === right.run &&
		left.bgRunning === right.bgRunning &&
		left.bgServices === right.bgServices &&
		left.cronPending === right.cronPending &&
		left.cronScheduled === right.cronScheduled &&
		left.childrenWorking === right.childrenWorking &&
		left.childrenLive === right.childrenLive
	);
}

export interface ActivityViewOptions {
	/** 默认 true；pi-title 这类消费者只要来源快照，不希望子会话的 run 事件污染视图时设 false。 */
	trackRun?: boolean;
}

export interface ActivityView {
	readonly state: ActivityState;
	/** 订阅状态变化；注册时立即回调一次当前状态。返回取消函数。 */
	onChange(listener: (state: ActivityState) => void): () => void;
	/** 取消全部 pi 订阅与监听。测试或显式卸载时用；正常 /reload 由 pi 清理。 */
	dispose(): void;
}

/**
 * 创建一个本地视图。每个消费者各持一份：`pi.events` 只广播来源变化，视图自己维护
 * 当前快照，所以晚加载的消费者只要在 `session_start` 发一次 hello 就能补齐。
 */
export function createActivityView(pi: ExtensionAPI, options: ActivityViewOptions = {}): ActivityView {
	const trackRun = options.trackRun !== false;
	let run = false;
	let bgRunning = 0;
	let bgServices = 0;
	let cronPending = 0;
	let cronScheduled = 0;
	let childrenWorking = 0;
	let childrenLive = 0;

	const listeners = new Set<(state: ActivityState) => void>();
	const snapshot = (): ActivitySnapshot => ({
		run,
		bgRunning,
		bgServices,
		cronPending,
		cronScheduled,
		childrenWorking,
		childrenLive,
	});
	let current = deriveActivity(snapshot());

	const update = (): void => {
		const next = deriveActivity(snapshot());
		if (sameState(current, next)) return;
		current = next;
		for (const listener of listeners) {
			try {
				listener(current);
			} catch {
				// 单个消费者失败不影响其它消费者。
			}
		}
	};

	const offs: Array<() => void> = [
		pi.on("session_shutdown", () => {
			run = false;
			update();
		}),
		pi.on("session_start", () => {
			// 来源扩展可能比自己晚加载：让它们各自重发一次当前快照。
			pi.events.emit(ACTIVITY_CHANNELS.hello, {});
			update();
		}),
		pi.events.on(ACTIVITY_CHANNELS.bg, (data) => {
			const value = data as Partial<BgActivity> | undefined;
			bgRunning = count(value?.running);
			bgServices = count(value?.services);
			update();
		}),
		pi.events.on(ACTIVITY_CHANNELS.cron, (data) => {
			const value = data as Partial<CronActivity> | undefined;
			cronPending = count(value?.pending);
			cronScheduled = count(value?.scheduled);
			update();
		}),
		pi.events.on(ACTIVITY_CHANNELS.children, (data) => {
			const value = data as Partial<ChildrenActivity> | undefined;
			childrenWorking = count(value?.working);
			childrenLive = count(value?.live);
			update();
		}),
	];

	if (trackRun) {
		offs.push(
			pi.on("agent_start", () => {
				run = true;
				update();
			}),
			pi.on("agent_settled", () => {
				run = false;
				update();
			}),
		);
	}

	return {
		get state() {
			return current;
		},
		onChange(listener) {
			listeners.add(listener);
			try {
				listener(current);
			} catch {
				// 初始回调失败也不影响其它消费者。
			}
			return () => listeners.delete(listener);
		},
		dispose() {
			for (const off of offs) off();
			offs.length = 0;
			listeners.clear();
		},
	};
}
