/**
 * pi-herdr-agent —— 用 herdr-core（hc）的终端树跑子 agent
 *
 * 每个 agent 都是 headless hc 终端里的一个交互式 pi：树由 hc 的 `parent` 表达，
 * herdr-app 会把它挂在父 tab 下面当 sub-agent 显示（`agent.focus` 可临时给它一个 pane）。
 * 终端以 `rm: true` 启动：pi 一退出（正常退出 / kill / 崩溃），hc 立刻把终端删掉。
 *
 * 身份：
 * - 子 agent 的 id 是拉起时生成的 6 位十六进制短码（如 `a7k2f9`），跨 resume 不变；pi 会话 id 由它
 *   **推导**成 `pi-a7k2f9`（`--session-id`），resume 时按 id 找 `_pi-a7k2f9.jsonl` 重新拉起，
 *   不需要任何登记表。
 * - 根 agent（人直接启动的 pi）没有 env 注入：id 取自己会话 id 末尾的 6 位（uuidv7 尾段的随机 hex），
 *   并写进自己终端的 `pi.agent.root` label 供其它 agent 在 `terminal.list` 里认出来；
 *   `/new`、`/resume`、`/fork` 后会话 id 变了就重写 label。label 写不进去时退回 hc 地址。
 * - `name` 是 hc 终端名（herdr-app 侧边栏显示的那个），创建时固定，只作显示；寻址一律用 id。
 * - 拉起时注入 `PI_AGENT_ID` / `PI_AGENT_NAME` / `PI_AGENT_PARENT` / `PI_AGENT_ROOT` /
 *   `PI_AGENT_DEPTH`，子进程的扩展据此知道自己是谁、在树里的哪一层；另外注入
 *   `PI_AGENT_DESTROY_TIME`（空闲销毁秒数，0 = 不销毁）与 `PI_AGENT_MAX_DEPTH`
 *   （整棵树的树深上限，由 root 读配置后传递给整棵树）。
 *
 * 消息（派发规则）：
 * - `agent_ops send` 不检查对方状态：派活与回信都用它，扩展只负责把消息送进对方收件箱。
 * - 消息走 hc 的 core 级文档 `am.<id>` 收件箱（`doc.get` / `doc.set` + `docs` 事件）：
 *   发送方带版本号追加，收件方订阅自己的文档、取走并清空；消息不碰终端输入框，
 *   不会和用户的草稿 / `/` 命令混在一起。
 * - 收到消息一律原样放行：空闲就起一轮，忙就由 pi 按 steering / follow-up 模式插进当前轮。
 *   扩展不吞消息、不排队、不合并 —— 谁该读、什么时候读由 pi 与模型决定。
 * - 回信由模型自己决定：扩展只补一条「对方整棵子树都退出了、还没回信」的通知。
 * - 消息用 `<agent_message from name type>` + `<content>`（+ task 的 `<note>`）包好，模型只写正文；回信走
 *   `agent_ops send` 的 `type="reply"`，`<note>` 只出现在 task 上。
 * - 拉起时 `no_notify: true`：hc 自己的 note 不参与语义。
 *
 * 生命周期：`session_shutdown(reason=quit)` 时杀掉自己的直接子 agent（递归由各自的
 * shutdown 完成）。子终端的程序就是 pi 本身，所以子进程硬死时 hc 原生级联会接管；
 * 只有 root 那层（前台是 shell）需要显式处理。
 *
 * 空闲销毁：子 agent 在 settle 之后进入倒计时（`destroy_time`，默认 180 秒，
 * 0 = 永不），满钟后自己 `ctx.shutdown()`，pi 退出即由 hc 删掉终端；会话文件仍在磁盘上，
 * 可以按 id resume 回来。倒计时只在「安静」时走：还有 bg（任务或 service）、cron
 * 排期、活着的子终端就不计时（统一读 lib/activity.ts 的 keepAlive），任何新入站
 * 都立即清零。30 秒一拍只走本地检查；有没有活的子终端由事件快照维护，不产生 hc 调用。
 *
 * hc 连接：每个 pi 进程一条懒建的长连接，第一次调用 hc API 时建连，之后所有调用复用；
 * `/reload` 与退出时关闭，下次再从懒建开始。新 core（framed）上再挂 `events.subscribe`：
 * 子终端进出、目标终端退出都是推送，空闲销毁 / 等回信 / kill 不再定时 `terminal.list`
 * 或 `terminal.get`；旧 core（或订阅断了）才退回轮询。
 *
 * 状态：保留 pi 内置 reporter 的原生 OSC 7501 `done`。herdr app 的 agents mod 会把
 * 没有 pane 的子 agent 显示成 idle（它把结果报告给父代理，父代理的 done 才是新闻）；
 * 有 pane 的子 agent 保留自己的 done。扩展不再改写 stdout。
 *
 * 人工入口：`/agent list` 把当前 agent 树渲染成卡片式森林（● 自己、↑ 父 agent、
 * 失联单独标注）；`/agent list-all` 连同当前 hc session 里其它独立的树一起显示。
 *
 * 群聊：群存于 hc 文档 `gr.<gid>`（索引 `gr.index`、成员状态 `gp.<agentId>`）；`group_ops`
 * 建群/加人/角色/指定群主，用户侧 `/group` 只做 list/show/history/export。标准流程是先用
 * `group_ops create` 建群，再用 `group_ops add` 加成员：传 id 加已有 agent，不传 id 则拉起
 * 一个闲置的新成员（可带 name/model/thinking/cwd/destroy_time）。群消息走 `group_ops send`
 * 或 `agent_ops send` 到群 id，只有被 mention 的成员会被触发并收到未读增量；拿不到 @ 的
 * 成员不会收到群历史。管理信息（完整成员表与 role）单独注入。历史超 `groupHistoryMaxBytes`
 * 时从最旧端按整条消息归档到 `pi-herdr-agent/groups/<gid>.log`。群成员不参与空闲销毁；
 * 群主终止自动删群，成员终止自动退群，全员停止且无待处理 @ 时通知群主。
 */

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve as resolvePath } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	SessionManager,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
	type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import {
	formatAgentEnvelope,
	formatGroupNoticeSignal,
	formatGroupSync,
	formatGroupTrigger,
	parseAgentEnvelope,
	parseInboxEntry,
	validateAgentName,
	type AgentEnvelope,
	type AgentMessageType,
	type GroupNoticeKind,
	type InboxEntry,
} from "./lib/agent-protocol.ts";
import {
	DEFAULT_GROUP_HISTORY_MAX_BYTES,
	GROUP_ID_PATTERN,
	GroupMessageTooLargeError,
	appendGroupMessage,
	buildGroupChat,
	buildGroupManagement,
	buildGroupNotice,
	clearPendingMentions,
	createGroupDoc,
	deleteGroupDoc,
	exportGroupHistory,
	formatGroupShow,
	groupArchivePath,
	newGroupId,
	normalizeGroupDoc,
	parseGroupMentions,
	readAgentGroupState,
	readGroup,
	readGroupIndex,
	removeArchiveFile,
	setMemberGroupState,
	updateAgentGroupState,
	updateGroupDoc,
	updateGroupIndex,
	type AgentGroupState,
	type GroupChange,
	type GroupChatDetails,
	type GroupDoc,
	type GroupManagementDetails,
	type GroupMember,
	type GroupMessage,
	type GroupNoticeDetails,
} from "./lib/agent-groups.ts";
import { createActivityView, onActivityHello, publishChildren } from "./lib/activity.ts";
import { isExtensionEnabled, readExtensionSettings } from "./lib/settings.ts";
import { installStatusAdapter } from "./lib/program-status.ts";
import { errorMessage } from "./lib/errors.ts";
import { ERROR_PREFIX, piHerdrAgentPrompt } from "./prompt/pi-herdr-agent.ts";
import { AGENT_MESSAGE, agentMessageRenderer, type AgentMessageDetails } from "./lib/tui/agent-message.ts";
import { REPLY_REMINDER, replyReminderRenderer } from "./lib/tui/reply-reminder.ts";
import { createAgentOpsRenderCall } from "./lib/tui/agent-ops.ts";
import { createAgentLaunchRenderers } from "./lib/tui/agent-launch.ts";
import {
	agentTreeEntryRenderer,
	TREE_ENTRY,
	type TreeEntry,
	type TreeLine,
	type TreeSegment,
} from "./lib/tui/agent-tree.ts";
import { NOTE_ENTRY, noteEntryRenderer, type NoteEntry } from "./lib/tui/note.ts";
import { GROUP_MESSAGE, groupMessageRenderer } from "./lib/tui/group-message.ts";
import { GROUP_MANAGEMENT, groupManagementRenderer } from "./lib/tui/group-management.ts";
import { GROUP_NOTICE, groupNoticeRenderer } from "./lib/tui/group-notice.ts";
import { createGroupOpsRenderCall, groupOpsResultRenderer } from "./lib/tui/group-ops.ts";
import { agentLabel, meaningfulAgentName } from "./lib/tui/names.ts";
import {
	GROUP_COMMAND_ENTRY,
	groupCommandEntryRenderer,
	type GroupCommandEntry,
	type GroupCommandLine,
	type GroupCommandSegment,
} from "./lib/tui/group-command.ts";
import {
	createHcClient,
	HcError,
	inHcEnv,
	type HcClient,
	type HcStatus,
	type HcSubscribeParams,
	type HcSubscription,
	type HcTerminal,
	type HcWaitResult,
	type HcWatchMessage,
} from "./lib/hc.ts";
import { basename } from "./lib/text.ts";

// ─── 常量 ───

/**
 * 树深上限的默认值：root(0) → 子(1) → 孙(2) → 曾孙(3) → 玄孙(4)。
 * 达到上限那一层（深度 >= 上限）不再注册 `agent`；可用 `extensionSetting.pi-herdr-agent.maxDepth` 改。
 */
const DEFAULT_MAX_DEPTH = 4;

/** 树深上限的硬上限：每层都是一个完整 pi 进程，再深没有实用意义。 */
const MAX_DEPTH_LIMIT = 8;

/** 子 pi 就绪等待：一轮 60s，最多两轮。 */
const READY_TIMEOUT_S = 60;

/** 空闲销毁的默认时长（秒）。 */
const DEFAULT_DESTROY_TIME_S = 180;

/** 空闲销毁的检查节拍（秒）：销毁最多迟到一拍。 */
const DESTROY_TICK_S = 30;

/** 群管理信息合并窗口（毫秒）：窗口内的多次成员/角色/群主变更合成一张卡片。 */
const DEFAULT_GROUP_MANAGEMENT_DEBOUNCE_MS = 5000;

/** 群文档里最多保留的管理变更日志条数。 */
const GROUP_CHANGES_LIMIT = 100;

/** `kill` 先请对方自己退出，每次按键宽限这么多秒；不走再硬杀。 */
const KILL_GRACE_S = 5;

/** `kill` 等对方退出的轮询间隔。 */
const KILL_POLL_MS = 250;

/** 目标终端退出后，给回信留的宽限：回信可能还在 hc 的 quiet 等待里。 */
const DEFAULT_REPLY_EXIT_GRACE_MS = 5_000;

/** 子进程从 env 读自己的空闲销毁秒数；0 或缺省表示不销毁。 */
const DESTROY_ENV = "PI_AGENT_DESTROY_TIME";

/** 子进程从 env 读整棵树的树深上限；缺省表示自己读 settings（root 的情形）。 */
const MAX_DEPTH_ENV = "PI_AGENT_MAX_DEPTH";

/** settings.json 里的扩展配置键。 */
const SETTINGS_KEY = "pi-herdr-agent";

/** agent 收件箱文档：`am.<agentId>`（hc doc 名最多 32 位小写 `a-z0-9._-`）。 */
const INBOX_DOC_PREFIX = "am.";

/** 收件箱文档的乐观锁重试次数：冲突只来自并发发件 / 收件，通常一两次就成功。 */
const INBOX_CAS_ATTEMPTS = 32;

/** 收件箱订阅 / 读取失败后的重连间隔。 */
const DEFAULT_INBOX_RETRY_MS = 5_000;

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

// ─── 类型 ───

export interface AgentRow {
	id: string;
	name: string;
	relation: "self" | "parent" | "child" | "sibling" | "other";
	status: string;
	parent: string | null;
	depth: number;
	cwd: string;
	orphan: boolean;
}

interface AgentParams {
	prompt?: string;
	name?: string;
	model?: string;
	thinking?: (typeof THINKING_LEVELS)[number];
	cwd?: string;
	resume?: string;
	destroy_time?: number;
}

/** `extensionSetting.pi-herdr-agent` 下的配置。 */
interface PiHerdrAgentSettings {
	enabled?: boolean;
	/** 树深上限：深度达到它就不再注册 `agent`；0 表示连直接子 agent 也不允许。 */
	maxDepth?: number;
	/** 群聊历史窗口字节上限；默认 51200（对齐 bash 的 50 KiB）。 */
	groupHistoryMaxBytes?: number;
}

interface AgentOpsParams {
	action: "list" | "send" | "kill";
	id?: string;
	message?: string;
	type?: "ask" | "send" | "reply";
}

interface GroupOpsParams {
	action: "create" | "add" | "remove" | "role" | "owner" | "send" | "list" | "show" | "delete";
	group?: string;
	name?: string;
	id?: string;
	role?: string;
	join?: boolean;
	owner?: string;
	members?: string[];
	message?: string;
	mentions?: string[];
	model?: string;
	thinking?: (typeof THINKING_LEVELS)[number];
	cwd?: string;
	destroy_time?: number;
}

interface SessionFacts {
	cwd: string;
	name?: string;
	provider?: string;
	modelId?: string;
	thinking?: string;
}

/** 结构化 details 只记动作与结果，方便 UI 与测试断言。 */
interface AgentToolDetails {
	action?: "start" | "resume" | "list" | "kill" | "send" | "create" | "add" | "remove" | "role" | "owner" | "show" | "delete";
	id?: string;
	name?: string;
	error?: string;
	agents?: AgentRow[];
	group?: string;
	triggered?: string[];
}

/** 测试注入点：真扩展由 pi 用单个参数调用，额外参数只给测试用。 */
export interface HerdrAgentOptions {
	hc?: HcClient;
	env?: NodeJS.ProcessEnv;
	/** 会话目录覆盖（测试用）。 */
	sessionDir?: string;
	/** 空闲销毁的时钟（测试可替换）；默认 Date.now。 */
	now?: () => number;
	/** `kill` 每次按键的宽限（毫秒，测试可缩短）；默认 KILL_GRACE_S 秒。 */
	killGraceMs?: number;
	/** 目标退出后等回信的宽限（毫秒，测试可设为 0）；默认 5 秒。 */
	replyExitGraceMs?: number;
	/** 空闲销毁的调度：每 ms 毫秒回调一次、返回取消函数；默认 setInterval。 */
	schedule?: (tick: () => void, ms: number) => () => void;
	/** 收件箱订阅 / 读取失败后的重连间隔（毫秒）；默认 5 秒。 */
	inboxRetryMs?: number;
	/** agent 目录覆盖（测试用）；归档日志默认落在这里下面的 `pi-herdr-agent/groups`。 */
	agentDir?: string;
	/** `/group export` 的临时目录覆盖（测试用）；默认 os.tmpdir()。 */
	exportDir?: string;
	/** 群历史上限覆盖（测试用）；默认读 settings 的 groupHistoryMaxBytes。 */
	groupHistoryMaxBytes?: number;
	/** 群管理信息合并窗口（毫秒，测试可设为 0）；默认 1500。 */
	managementDebounceMs?: number;
}

// ─── 扩展入口 ───

export default function piHerdrAgent(pi: ExtensionAPI, options: HerdrAgentOptions = {}): void {
	const env = options.env ?? process.env;
	// 只工作在 herdr app + hc 环境：地址与 socket 都由 hc 注入，缺一不注册。
	if (!inHcEnv(env)) return;
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	// 活动视图先于本扩展的 agent_settled handler 创建：settle 时 `run` 已经先落成 false。
	const activity = createActivityView(pi);
	/** /reload、/new 等之后旧实例不能再碰 pi/ctx；异步 hc 回调用它闸住。 */
	let extensionClosed = false;
	// 唯一的 7501 输出适配器：bg 任务 / 待触发 cron 期间把 done/idle 压成 working。
	// 只在 TTY 安装：非交互模式没有 7501，也不该碰 stdout。
	const statusAdapter = process.stdout.isTTY ? installStatusAdapter(() => activity.state.oscWorking) : undefined;
	activity.onChange(() => statusAdapter?.refresh());

	const self = env.HC_TERMINAL_ID!.trim();
	const hc = options.hc ?? createHcClient(env.HC_TERMINAL_SOCKET!.trim());
	// 根 agent 的 id 要等 session_start 读到会话 id 才能定（见 syncRootId），先拿地址兑底。
	const injectedId = env.PI_AGENT_ID?.trim();
	let myId = injectedId || self;
	let myRoot = env.PI_AGENT_ROOT?.trim() || myId;
	const myDepth = Number.parseInt(env.PI_AGENT_DEPTH ?? "0", 10) || 0;
	// 树深上限整棵树共用一个值：root 读 settings，子 agent 从 env 继承。
	// 子树的 cwd 里另写配置不会让这棵树比 root 允许的更深。
	const settings = readExtensionSettings<PiHerdrAgentSettings>(pi, SETTINGS_KEY);
	const maxDepth = parseMaxDepth(env[MAX_DEPTH_ENV]) ?? normalizeMaxDepth(settings.maxDepth);
	const agentDir = options.agentDir ?? getAgentDir();
	const exportDir = options.exportDir ?? tmpdir();
	const groupHistoryMaxBytes = normalizeGroupHistoryMaxBytes(
		options.groupHistoryMaxBytes ?? settings.groupHistoryMaxBytes,
	);
	const managementDebounceMs = Math.max(
		0,
		typeof options.managementDebounceMs === "number" && Number.isFinite(options.managementDebounceMs)
			? Math.floor(options.managementDebounceMs)
			: DEFAULT_GROUP_MANAGEMENT_DEBOUNCE_MS,
	);

	/**
	 * id → 显示名缓存：每次读终端列表顺手刷新，供 TUI 渲染器显示 `name (id)`。
	 * 查不到就只显示 id（渲染是同步的，不能为了一行头部再去打一次 I/O）。
	 */
	const knownNames = new Map<string, string>();
	const knownMemberNames = new Map<string, string>();
	const knownGroupNames = new Map<string, string>();
	const rememberGroup = (group: GroupDoc | undefined): void => {
		if (!group) return;
		const name = group.name?.trim();
		if (name) knownGroupNames.set(group.id, name);
		for (const member of group.members) {
			const memberName = member.name?.trim();
			if (memberName) {
				knownMemberNames.set(member.id, memberName);
				knownNames.set(member.id, memberName);
			}
		}
	};
	const resolveGroupName = (id: string): string | undefined => knownGroupNames.get(id);
	const rememberNames = (terminals: readonly HcTerminal[]): void => {
		for (const terminal of terminals) {
			const id = agentIdOf(terminal);
			const name = terminal.name?.trim();
			if (id && name) knownNames.set(id, name);
		}
	};
	const resolveName = (id: string): string | undefined => knownMemberNames.get(id) ?? knownNames.get(id);

	/** `hc.list()` 的统一入口：顺手刷新名字缓存；同一刻的多次读取共用一次调用。 */
	let listInFlight: Promise<HcTerminal[]> | undefined;
	const listTerminals = async (): Promise<HcTerminal[]> => {
		if (listInFlight) return listInFlight;
		listInFlight = (async () => {
			const terminals = await hc.list();
			rememberNames(terminals);
			return terminals;
		})();
		try {
			return await listInFlight;
		} finally {
			listInFlight = undefined;
		}
	};
	// 空闲销毁：根 agent 没有这个 env（0 = 不销毁），子 agent 的秒数由拉起者按参数注入。
	const destroyTime = parseDestroyTime(env[DESTROY_ENV]);
	const now = options.now ?? (() => Date.now());
	const schedule = options.schedule ?? defaultSchedule;
	/** `kill` 每次按键后的宽限；测试可缩短。 */
	const killGraceMs = options.killGraceMs ?? KILL_GRACE_S * 1000;
	/** 收件箱断线重连间隔；测试可缩短。 */
	const inboxRetryMs = options.inboxRetryMs ?? DEFAULT_INBOX_RETRY_MS;
	/** 目标退出后等回信的宽限；测试可设为 0。 */
	const replyExitGraceMs = options.replyExitGraceMs ?? DEFAULT_REPLY_EXIT_GRACE_MS;

	// ─── 群聊进程内状态 ───
	/** 我当前所属的群（gid -> 游标/rosterVersion）；由 `gp.<id>` 文档与群文档核对维护。 */
	let myGroups = new Map<string, { seenSeq: number; rosterVersion: number }>();
	/** 各群待合并刷新的管理信息定时器与待刷新集合。 */
	const groupManagementTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const groupManagementPending = new Set<string>();
	/** 群聊终端观察订阅；key 为 `${gid}:owner` 或 `${gid}:member:${agentId}`。 */
	const groupWatches = new Map<
		string,
		{ subscription: HcSubscription; address: string; gid: string; targetId: string; ownerWatch: boolean }
	>();
	let groupWatchSync: Promise<void> | undefined;
	let groupWatchSyncAgain = false;
	let groupWatchRetryTimer: ReturnType<typeof setTimeout> | undefined;
	/** 最近一次事件上下文：成员被移出群后需要重新武装销毁倒计时。 */
	let currentCtx: ExtensionContext | undefined;

	/**
	 * 根 agent 的短 id：会话 id 末尾 6 位字母数字（uuidv7 的尾段就是随机 hex；
	 * 自定义 `--session-id` 里的 `-` `_` `.` 先压掉）。
	 */
	const syncRootId = async (ctx: ExtensionContext): Promise<void> => {
		if (injectedId) return;
		const id = rootIdOf(ctx.sessionManager.getSessionId());
		if (!id || id === myId) return;
		// 先写 label 再切 id：写不进去就继续用 hc 地址，保持“树里能看到的就是我的 id”。
		try {
			await hc.label({ terminal: self, labels: { "pi.agent.root": id } });
			myId = id;
			myRoot = id;
		} catch {
			// 旧 core / 权限问题：维持地址式 id，不打断会话。
		}
	};

	/**
	 * steering / follow-up 模式非 all 时，插进来的 agent 消息会被 pi 逐条延后；
	 * 只在本次进程启动时提醒一次。
	 * 设置项在 /settings 里叫 Steering mode 与 Follow-up mode；`all` 是当前扩展期望的值。
	 * 未设置（undefined）不提醒：那是 pi 的默认值，提醒会变成每次启动都喷。
	 */
	let queueModesChecked = false;
	const warnIfQueueModesAreNotAll = (ctx: ExtensionContext): void => {
		if (queueModesChecked) return;
		queueModesChecked = true;

		let settings: { steeringMode?: string; followUpMode?: string };
		try {
			settings = pi.getSettings();
		} catch {
			return; // 旧 pi 没有 getSettings：不打断启动。
		}
		const oneAtATime = [
			settings.steeringMode === "one-at-a-time" ? "steeringMode" : undefined,
			settings.followUpMode === "one-at-a-time" ? "followUpMode" : undefined,
		].filter((name): name is string => Boolean(name));
		if (oneAtATime.length === 0) return;

		ctx.ui.notify(
			`${oneAtATime.join(" / ")} 当前为 one-at-a-time，需改为 all；否则 agent 消息会被逐条延后。可以在 /settings 里修改。`,
			"warning",
		);
	};

	pi.on("session_start", async (_event, ctx) => {
		extensionClosed = false;
		currentCtx = ctx;
		await syncRootId(ctx);
		warnIfQueueModesAreNotAll(ctx);
		await ensureInbox();
		await reconcileGroups();
	});

	/** 显示名：子 agent 用注入的 env，根用会话名。只用于消息首行。 */
	const displayName = (ctx?: ExtensionContext): string | undefined => {
		const fromEnv = env.PI_AGENT_NAME?.trim();
		if (fromEnv) return fromEnv;
		return ctx?.sessionManager.getSessionName()?.trim() || undefined;
	};

	// ─── 界面记录（TUI 可见，不进模型上下文） ───

	// 渲染器都在 lib/tui/：这里只做注册，扩展文件里不出现 Box / Text。
	pi.registerEntryRenderer<NoteEntry>(NOTE_ENTRY, noteEntryRenderer);
	pi.registerMessageRenderer<AgentMessageDetails>(AGENT_MESSAGE, agentMessageRenderer);
	pi.registerMessageRenderer(REPLY_REMINDER, replyReminderRenderer);
	pi.registerMessageRenderer<GroupChatDetails>(GROUP_MESSAGE, groupMessageRenderer);
	pi.registerMessageRenderer<GroupManagementDetails>(GROUP_MANAGEMENT, groupManagementRenderer);
	pi.registerMessageRenderer<GroupNoticeDetails>(GROUP_NOTICE, groupNoticeRenderer);
	pi.registerEntryRenderer<GroupCommandEntry>(GROUP_COMMAND_ENTRY, groupCommandEntryRenderer);

	/** 界面记一行。失败不影响主流程。 */
	const appendNote = (text: string): void => {
		try {
			pi.appendEntry(NOTE_ENTRY, { text });
		} catch {
			// 界面记录是尽力而为。
		}
	};

	// ─── hc 事件订阅 ───

	/**
	 * framed 连接上的事件订阅：终端事实变化由 core 推过来，不用定时 `terminal.list`。
	 * `eventsUnsupported` 只封死「方法不存在 / 连接不支持」这一类；socket / 超时不算，
	 * 下一拍还会再试。
	 */
	let eventsUnsupported = false;
	/** 事件订阅失败后的冷却：core 暂时不在时，别让每拍都去连一次。 */
	let eventsRetryAt = 0;
	const EVENTS_RETRY_MS = 30_000;
	/** 订阅的过滤目标已经没了（`not_found`）：对 `terminal` 过滤等同于「它已消失」。 */
	const WATCH_GONE = Symbol("hc-watch-gone");

	const watchSubscription = async (
		params: HcSubscribeParams,
		onMessage: (message: HcWatchMessage) => void,
	): Promise<HcSubscription | typeof WATCH_GONE | undefined> => {
		if (eventsUnsupported || !hc.subscribe || Date.now() < eventsRetryAt) return undefined;
		try {
			return await hc.subscribe(params, onMessage);
		} catch (error) {
			if (error instanceof HcError && (error.kind === "not_found" || error.kind === "finished")) {
				return WATCH_GONE;
			}
			if (error instanceof HcError && error.kind !== "socket" && error.kind !== "timeout") {
				eventsUnsupported = true;
			} else {
				eventsRetryAt = Date.now() + EVENTS_RETRY_MS;
			}
			return undefined;
		}
	};

	// ─── 台账 ───

	/** 我发出去的 ask，还没等到 reply。一个目标一条，没有计数。 */
	interface OutboundAsk {
		name?: string;
		address: string;
		/** 目标终端的事件订阅；目标活着时一直挂着。 */
		watch?: HcSubscription;
		checking?: boolean;
		/** 核账期间又收到退出通知：这一轮结束后再核一次，别把事件漏掉。 */
		recheck?: boolean;
	}

	/** 别人发给我的 ask，我还没回。一个发送方一条。 */
	interface InboundAsk {
		name?: string;
		/** 已经催过一次；再 settle 就发 notice。 */
		nudged: boolean;
	}

	const awaitingReply = new Map<string, OutboundAsk>();
	/** 目标退出后延迟核账的一次性计时器，按 id 去重。 */
	const replyGrace = new Map<string, () => void>();
	const owedReplies = new Map<string, InboundAsk>();

	const closeOutbound = (entry: OutboundAsk): void => {
		entry.watch?.close();
		entry.watch = undefined;
	};

	const dropOutbound = (id: string): void => {
		const entry = awaitingReply.get(id);
		if (!entry) return;
		awaitingReply.delete(id);
		closeOutbound(entry);
		const cancel = replyGrace.get(id);
		cancel?.();
		replyGrace.delete(id);
	};

	const rememberAsk = (envelope: AgentEnvelope): void => {
		const existing = owedReplies.get(envelope.from);
		owedReplies.set(envelope.from, {
			name: envelope.name ?? existing?.name,
			// 新的一条 ask 算新账：重新获得一次催的机会。
			nudged: false,
		});
	};

	const dropOwed = (id: string): void => {
		owedReplies.delete(id);
	};

	/**
	 * 本终端的直接子终端（活着的地址）。由 `children_of: self` 的快照 + 增量事件维护；
	 * `undefined` 表示订阅还没建立 / 断了。空闲销毁靠它，不再轮询。
	 */
	let liveChildren: Set<string> | undefined;
	/** 正在 working 的子终端；未知状态按 working 处理，避免 cron 提前插话。 */
	const liveChildWorking = new Set<string>();
	let childrenWatch: HcSubscription | undefined;
	let childrenWatching: Promise<boolean> | undefined;

	/** 把子终端快照发到活动状态总线：working 进 busyForCron，live 进 keepAlive。 */
	const publishChildActivity = (): void => {
		if (extensionClosed) return;
		publishChildren(pi, {
			working: liveChildWorking.size,
			live: liveChildren?.size ?? 0,
		});
	};

	onActivityHello(pi, () => {
		if (extensionClosed) return;
		publishChildActivity();
		void ensureChildrenWatch();
	});

	const applyChildrenMessage = (message: HcWatchMessage): void => {
		switch (message.kind) {
			case "snapshot":
			case "missed": {
				const previous = liveChildren;
				liveChildren = new Set(
					message.terminals
						.filter((terminal) => terminal.state === "live")
						.map((terminal) => terminal.address),
				);
				liveChildWorking.clear();
				for (const terminal of message.terminals) {
					if (terminal.state !== "live") continue;
					if (terminal.status?.state === "working") liveChildWorking.add(terminal.address);
				}
				publishChildActivity();
				// 快照里已经没了的子终端：补一次退出核账（断线期间只能靠这个）。
				if (previous) {
					for (const address of previous) {
						if (!liveChildren.has(address)) onTerminalGone(address);
					}
				}
				observeSnapshot(message.terminals);
				return;
			}
			case "event": {
				const address = message.terminal;
				if (!address || !liveChildren) return;
				if (message.type === "created" || message.type === "restarted" || message.type === "lost") {
					liveChildren.add(address);
					// 新地址还没有 status；等 status 事件再决定是否 working，避免永久占住 cron。
					liveChildWorking.delete(address);
					publishChildActivity();
				} else if (message.type === "finished" || message.type === "removed") {
					liveChildren.delete(address);
					liveChildWorking.delete(address);
					publishChildActivity();
					onTerminalGone(address);
				} else if (message.type === "status") {
					const status = statusFromEvent(message.data);
					if (status?.state === "working") liveChildWorking.add(address);
					else liveChildWorking.delete(address);
					publishChildActivity();
					// 只处理 B 自己发不出来的阻挡；idle / done 由对端 agent_before_settle 负责。
					for (const [id, entry] of awaitingReply) {
						if (entry.address === address) observeStatus(id, entry, liveRecord(status));
					}
				}
				return;
			}
			case "lost":
				liveChildren = undefined;
				liveChildWorking.clear();
				childrenWatch = undefined;
				publishChildActivity();
				// 连接没了：重新订阅，不退回轮询。
				void ensureChildrenWatch();
				return;
		}
	};

	/** 建 `children_of: self` 订阅；返回 true 表示快照已到、`liveChildren` 可用。 */
	const ensureChildrenWatch = async (): Promise<boolean> => {
		if (eventsUnsupported || !hc.subscribe) return false;
		if (liveChildren) return true;
		if (childrenWatching) return childrenWatching;

		childrenWatching = (async () => {
			const subscription = await watchSubscription({ children_of: self }, applyChildrenMessage);
			if (!subscription || subscription === WATCH_GONE) return false;
			childrenWatch = subscription;
			// 订阅回复里带快照，resolve 时已经处理过；收不到快照就当没建立。
			return liveChildren !== undefined;
		})();
		try {
			return await childrenWatching;
		} finally {
			childrenWatching = undefined;
		}
	};

	const closeChildrenWatch = (): void => {
		childrenWatch?.close();
		childrenWatch = undefined;
		liveChildren = undefined;
		liveChildWorking.clear();
		childrenWatching = undefined;
		publishChildActivity();
	};

	const onTerminalGone = (address: string): void => {
		for (const [id, entry] of [...awaitingReply]) {
			if (entry.address === address) scheduleReplyExitCheck(id, entry);
		}
	};

	/** 目标退出后延迟核账：回信可能还在 hc 的 quiet 等待里，别抢先宣布没回。 */
	const scheduleReplyExitCheck = (id: string, entry: OutboundAsk): void => {
		if (awaitingReply.get(id) !== entry || replyGrace.has(id)) return;
		if (replyExitGraceMs <= 0) {
			void verifyReplyGone(id, entry);
			return;
		}
		const timer = setTimeout(() => {
			replyGrace.delete(id);
			void verifyReplyGone(id, entry);
		}, replyExitGraceMs);
		timer.unref?.();
		replyGrace.set(id, () => clearTimeout(timer));
	};

	const notifyNotice = (id: string, entry: OutboundAsk, body: string): boolean => {
		try {
			pi.sendMessage<AgentMessageDetails>(
				{
					customType: AGENT_MESSAGE,
					content: formatAgentEnvelope({ from: id, name: entry.name, type: "notice", body }),
					display: true,
					details: { from: id, name: entry.name, type: "notice", body },
				},
				{ deliverAs: "steer", triggerTurn: true },
			);
			return true;
		} catch (error) {
			appendNote(`could not report ${id}: ${errorMessage(error)}`);
			return false;
		}
	};

	/**
	 * 先通知、再销账：通知真的发出去了才整笔销掉。发不出去就留着账，
	 * 等下一次事件（退出 / 阻挡 / 对端 notice）再试；不建重试定时器。
	 */
	const settleByNotice = (id: string, entry: OutboundAsk, body: string): void => {
		if (notifyNotice(id, entry, body)) dropOutbound(id);
	};

	/** 停下来却没回信时那句话：弹窗带等待种类，报错带错误首行。 */
	const stoppedBody = (terminal: Pick<HcTerminal, "status">): string => {
		const status = terminal.status;
		if (status?.state === "blocked") {
			return piHerdrAgentPrompt.notices.blockedWithoutReply(status.kind || "waiting");
		}
		const message = status?.state === "error" ? firstLine(status.msg) : undefined;
		return message
			? piHerdrAgentPrompt.notices.failedWithoutReply(message)
			: piHerdrAgentPrompt.notices.stoppedWithoutReply();
	};

	/**
	 * A 侧只看 B 自己发不出来的两种状态：`blocked` / `error`。
	 * `idle` / `done` 的提醒由 B 在 `agent_before_settle` 里负责，A 不抢跑。
	 */
	const observeStatus = (id: string, entry: OutboundAsk, terminal: Pick<HcTerminal, "status">): void => {
		if (awaitingReply.get(id) !== entry) return;
		const state = terminal.status?.state;
		if (state !== "blocked" && state !== "error") return;
		settleByNotice(id, entry, stoppedBody(terminal));
	};

	/**
	 * 快照是「订阅那一刻」的事实，没有「变了」的含义：只补上已经 blocked / error 的账
	 * （断线期间可能错过事件）；`idle` / `done` 不报，交给 B。
	 */
	const observeSnapshot = (terminals: readonly HcTerminal[]): void => {
		for (const [id, entry] of awaitingReply) {
			const record = terminals.find((terminal) => terminal.address === entry.address);
			if (record) observeStatus(id, entry, record);
		}
	};

	/**
	 * 目标终端没了：认 id（可能换地址 resume 了）；真没了就通知并销账。
	 * 只由退出事件或「订阅快照里已经没了」触发；读不到列表就留着账等下一次事件。
	 */
	const verifyReplyGone = async (id: string, entry: OutboundAsk): Promise<void> => {
		if (awaitingReply.get(id) !== entry) return;
		if (entry.checking) {
			entry.recheck = true;
			return;
		}
		entry.checking = true;
		try {
			let terminals: HcTerminal[];
			try {
				terminals = await listTerminals();
			} catch {
				// 不轮询：留着账，等下一次事件；读不到列表不能凭空宣布对方死了。
				return;
			}
			// 等列表期间回信可能已经到了；账已销就别再宣布对方没回。
			if (awaitingReply.get(id) !== entry) return;

			const alive = terminals.find((terminal) => terminal.state === "live" && agentIdOf(terminal) === id);
			if (alive) {
				// 目标可能换地址 resume 了：旧订阅作废，重新盯新地址。
				if (alive.address !== entry.address) {
					entry.address = alive.address;
					entry.watch?.close();
					entry.watch = undefined;
					await watchReplyTarget(id, entry);
				}
				return;
			}

			settleByNotice(id, entry, piHerdrAgentPrompt.notices.exitedWithoutReply());
		} finally {
			entry.checking = false;
			if (entry.recheck) {
				entry.recheck = false;
				void verifyReplyGone(id, entry);
			}
		}
	};

	/** 给一个非直接子终端挂事件订阅；快照就已经没了时同样走核账。 */
	const watchReplyTarget = async (id: string, entry: OutboundAsk): Promise<void> => {
		if (eventsUnsupported || !hc.subscribe || entry.watch) return;
		// 直接子终端由 children watch 统一盯，不再单独订。
		if (liveChildren?.has(entry.address)) return;

		const subscription = await watchSubscription({ terminal: entry.address }, (message) => {
			if (awaitingReply.get(id) !== entry) return;
			if (message.kind === "lost") {
				entry.watch = undefined;
				resubscribe(id, entry);
				return;
			}
			if (message.kind === "snapshot" || message.kind === "missed") {
				observeSnapshot(message.terminals);
				if (!message.terminals.some((terminal) => terminal.state === "live")) {
					scheduleReplyExitCheck(id, entry);
				}
				return;
			}
			if (message.kind === "event" && (message.type === "finished" || message.type === "removed")) {
				scheduleReplyExitCheck(id, entry);
				return;
			}
			if (message.kind === "event" && message.type === "status") {
				observeStatus(id, entry, liveRecord(statusFromEvent(message.data)));
			}
		});
		if (subscription === WATCH_GONE) {
			scheduleReplyExitCheck(id, entry);
			return;
		}
		if (!subscription) return;
		if (awaitingReply.get(id) !== entry) {
			subscription.close();
			return;
		}
		entry.watch = subscription;
	};

	/** 订阅断了：重挂一次；不是状态轮询，只重连这一条。 */
	const resubscribe = (id: string, entry: OutboundAsk): void => {
		if (awaitingReply.get(id) !== entry) return;
		const timer = setTimeout(() => {
			if (awaitingReply.get(id) === entry) void watchReplyTarget(id, entry);
		}, EVENTS_RETRY_MS);
		timer.unref?.();
	};

	/**
	 * 先记账、再发消息：对方回得太快时，reply 也能销到这一笔。
	 * 同一目标只记一笔：收到任意一条 `reply` / `notice` 就整笔销掉，
	 * 再发一条 ask 才重新记账。
	 */
	const rememberAnswer = (peer: { id: string; name?: string }, address: string): OutboundAsk | undefined => {
		if (peer.id === myId) return undefined;
		const existing = awaitingReply.get(peer.id);
		if (existing) {
			existing.name = peer.name ?? existing.name;
			if (existing.address !== address) {
				existing.address = address;
				existing.watch?.close();
				existing.watch = undefined;
			}
			return existing;
		}
		const entry: OutboundAsk = { name: peer.name, address };
		awaitingReply.set(peer.id, entry);
		return entry;
	};

	/** 记账后开始盯：直接子终端交给 children watch，其余目标单独订一条。 */
	const watchAnswer = async (id: string, entry: OutboundAsk, directChild: boolean): Promise<void> => {
		if (awaitingReply.get(id) !== entry) return;
		if (directChild) {
			const ready = await ensureChildrenWatch();
			if (awaitingReply.get(id) !== entry) return;
			if (ready && liveChildren?.has(entry.address)) return;
		}
		await watchReplyTarget(id, entry);
	};


	// ─── 入站消息 ───

	/** 把一条 agent 信封交给 pi（卡片 + 台账）。 */
	const handleEnvelope = (raw: string, envelope: AgentEnvelope): void => {
		stopDestroyCountdown();

		// reply / notice 都表示对方对这笔 ask 有了交代；send / ask 不算回答。
		if (envelope.type === "reply" || envelope.type === "notice") dropOutbound(envelope.from);

		// 原文不进 TUI：转成自定义消息，模型看到的还是同一份 XML，界面画成卡片。
		// 忙时 steer 插进当前轮，闲时起一轮 —— 与 pi 的原生插入语义一致。
		pi.sendMessage<AgentMessageDetails>(
			{
				customType: AGENT_MESSAGE,
				content: raw,
				display: true,
				details: { from: envelope.from, name: envelope.name, type: envelope.type, body: envelope.body },
			},
			{ deliverAs: "steer", triggerTurn: true },
		);

		// ask 要回：消息真的投进上下文之后才记这笔账，吞掉的消息不催回复。
		if (envelope.type === "ask") rememberAsk(envelope);
	};

	// ─── 收件箱（hc doc） ───

	let inboxSubscription: HcSubscription | undefined;
	let inboxSubscribedDoc: string | undefined;
	let inboxWatching: Promise<boolean> | undefined;
	let inboxRetryTimer: ReturnType<typeof setTimeout> | undefined;
	let inboxDrainTimer: ReturnType<typeof setTimeout> | undefined;
	let inboxDraining = false;
	let inboxDrainAgain = false;
	let inboxGeneration = 0;
	/** 本轮已投递但还没成功从文档里删掉的 message id：CAS 冲突重试时不重复投递。 */
	const inboxDeliveredIds = new Set<string>();

	const scheduleInboxRetry = (): void => {
		if (extensionClosed || inboxRetryTimer) return;
		const timer = setTimeout(() => {
			inboxRetryTimer = undefined;
			if (!extensionClosed) void ensureInbox();
		}, inboxRetryMs);
		timer.unref?.();
		inboxRetryTimer = timer;
	};

	const scheduleInboxDrain = (): void => {
		if (extensionClosed) return;
		if (inboxDraining) {
			inboxDrainAgain = true;
			return;
		}
		if (inboxDrainTimer) return;
		const timer = setTimeout(() => {
			inboxDrainTimer = undefined;
			void drainInbox();
		}, 0);
		timer.unref?.();
		inboxDrainTimer = timer;
	};

	const closeInbox = (): void => {
		inboxGeneration += 1;
		inboxSubscription?.close();
		inboxSubscription = undefined;
		inboxSubscribedDoc = undefined;
		inboxWatching = undefined;
		if (inboxRetryTimer) {
			clearTimeout(inboxRetryTimer);
			inboxRetryTimer = undefined;
		}
		if (inboxDrainTimer) {
			clearTimeout(inboxDrainTimer);
			inboxDrainTimer = undefined;
		}
		inboxDrainAgain = false;
		inboxDeliveredIds.clear();
		for (const timer of groupManagementTimers.values()) clearTimeout(timer);
		groupManagementTimers.clear();
	};

	const applyInboxMessage = (docName: string, message: HcWatchMessage): void => {
		switch (message.kind) {
			case "snapshot":
			case "missed":
				scheduleInboxDrain();
				return;
			case "event": {
				if (inboxSubscribedDoc !== docName) return;
				if (message.type !== "doc") return;
				const changed = message.data?.name;
				if (typeof changed === "string" && changed !== docName) return;
				scheduleInboxDrain();
				return;
			}
			case "lost":
				if (inboxSubscribedDoc !== docName) return;
				inboxSubscription = undefined;
				inboxSubscribedDoc = undefined;
				scheduleInboxRetry();
				return;
			case "heartbeat":
				return;
		}
	};

	/** 订阅自己的收件箱文档。 */
	const ensureInbox = async (): Promise<boolean> => {
		if (extensionClosed) return false;
		const subscribe = hc.subscribe;
		if (!subscribe) return false;
		const docName = inboxDocName(myId);
		if (inboxSubscribedDoc === docName && inboxSubscription) {
			scheduleInboxDrain();
			return true;
		}
		if (inboxWatching) return inboxWatching;

		const generation = inboxGeneration;
		const watching = (async (): Promise<boolean> => {
			if (inboxSubscribedDoc && inboxSubscribedDoc !== docName) {
				inboxSubscription?.close();
				inboxSubscription = undefined;
				inboxSubscribedDoc = undefined;
			}
			try {
				const subscription = await subscribe({ docs: [docName] }, (message) =>
					applyInboxMessage(docName, message),
				);
				if (extensionClosed || generation !== inboxGeneration) {
					subscription.close();
					return false;
				}
				inboxSubscription = subscription;
				inboxSubscribedDoc = docName;
				scheduleInboxDrain();
				return true;
			} catch {
				scheduleInboxRetry();
				return false;
			}
		})();
		inboxWatching = watching;
		try {
			return await watching;
		} finally {
			if (inboxWatching === watching) inboxWatching = undefined;
		}
	};

	/** 取走收件箱里的消息交给 pi，再用乐观锁把文档清空；冲突就重读重试。 */
	const drainInbox = async (): Promise<void> => {
		if (extensionClosed) return;
		if (inboxDraining) {
			inboxDrainAgain = true;
			return;
		}
		inboxDraining = true;
		const generation = inboxGeneration;
		const docName = inboxDocName(myId);
		try {
			for (let round = 0; round < INBOX_CAS_ATTEMPTS; round++) {
				if (extensionClosed || generation !== inboxGeneration) return;
				let current;
				try {
					current = await hc.docGet(docName);
				} catch {
					scheduleInboxRetry();
					return;
				}
				if (extensionClosed || generation !== inboxGeneration) return;
				const messages = parseInboxMessages(current.value);
				if (messages.length === 0) {
					inboxDeliveredIds.clear();
					return;
				}
				for (const message of messages) {
					if (inboxDeliveredIds.has(message.id)) continue;
					const entry = parseInboxEntry(message.text);
					if (!entry) {
						inboxDeliveredIds.add(message.id);
						appendNote(`dropped malformed agent message in ${docName}`);
						continue;
					}
					if (entry.kind === "envelope") {
						inboxDeliveredIds.add(message.id);
						handleEnvelope(entry.raw, entry.envelope);
						continue;
					}
					const handled = await processGroupInboxEntry(entry);
					if (!handled) {
						scheduleInboxRetry();
						return;
					}
					inboxDeliveredIds.add(message.id);
				}
				try {
					await hc.docSet(docName, null, current.version);
					inboxDeliveredIds.clear();
					return;
				} catch (error) {
					if (error instanceof HcError && error.kind === "conflict") continue;
					scheduleInboxRetry();
					return;
				}
			}
			scheduleInboxRetry();
		} finally {
			inboxDraining = false;
			if (inboxDrainAgain) {
				inboxDrainAgain = false;
				scheduleInboxDrain();
			}
		}
	};

	/** 往目标收件箱文档追加一条消息；CAS 冲突就重读重试。 */
	const enqueueInbox = async (targetId: string, text: string): Promise<void> => {
		const docName = inboxDocName(targetId);
		for (let attempt = 0; attempt < INBOX_CAS_ATTEMPTS; attempt++) {
			const current = await hc.docGet(docName);
			const next = [...parseInboxMessages(current.value), { id: randomBytes(8).toString("hex"), text }];
			try {
				await hc.docSet(docName, next, current.version);
				return;
			} catch (error) {
				if (error instanceof HcError && error.kind === "conflict") continue;
				throw error;
			}
		}
		throw new HcError("conflict", `could not enqueue a message for ${targetId}`);
	};

	// ─── 群聊（hc 文档） ───

	const archivePathForGroup = (groupId: string): string => groupArchivePath(agentDir, groupId);

	const canManageGroup = (group: GroupDoc | undefined): boolean =>
		Boolean(group && (group.owner === myId || group.createdBy === myId));

	const isGroupVisibleToMe = (group: GroupDoc): boolean =>
		group.createdBy === myId ||
		group.owner === myId ||
		group.members.some((member) => member.id === myId);

	const readGroupWithName = async (groupId: string) => {
		const result = await readGroup(hc, groupId);
		rememberGroup(result.group);
		return result;
	};

	const updateGroupIndexOwner = async (groupId: string, owner: string | undefined): Promise<void> => {
		await updateGroupIndex(hc, (index) => {
			const entry = index.groups[groupId];
			if (!entry || entry.owner === owner) return undefined;
			if (owner) entry.owner = owner;
			else delete entry.owner;
			return index;
		}).catch((error) => {
			appendNote(`could not update owner in group index ${groupId}: ${errorMessage(error)}`);
		});
	};

	const liveAgentTerminal = async (
		agentId: string,
	): Promise<{ terminal: HcTerminal; name: string } | undefined> => {
		const terminals = await listTerminals();
		const terminal = terminals.find((candidate) => candidate.state === "live" && agentIdOf(candidate) === agentId);
		if (!terminal) return undefined;
		const name = terminal.labels["pi.agent"] ? terminal.name?.trim() || agentId : rootLabel(terminal);
		return { terminal, name };
	};

	const broadcastGroupSync = async (group: GroupDoc): Promise<void> => {
		for (const member of group.members) {
			try {
				await enqueueInbox(member.id, formatGroupSync(group.id));
			} catch (error) {
				appendNote(`could not sync group ${group.id} to ${member.id}: ${errorMessage(error)}`);
			}
		}
	};

	const normalizeRoleInput = (role: string | undefined): string | undefined => {
		const text = role?.trim();
		return text ? text : undefined;
	};

	/** 记一条成员表/群主变更；version 取当前 rosterVersion。 */
	const pushGroupChange = (
		doc: GroupDoc,
		change: Omit<GroupChange, "version" | "at">,
		at = now(),
	): void => {
		doc.changes.push({ version: doc.rosterVersion, at, ...change });
		if (doc.changes.length > GROUP_CHANGES_LIMIT) {
			doc.changes.splice(0, doc.changes.length - GROUP_CHANGES_LIMIT);
		}
	};

	const memberDisplayName = (id: string, name?: string): string | undefined =>
		meaningfulAgentName(id, name);

	const clearGroupManagementTimer = (groupId: string): void => {
		const timer = groupManagementTimers.get(groupId);
		if (timer) clearTimeout(timer);
		groupManagementTimers.delete(groupId);
	};

	const sendGroupManagementMessage = (group: GroupDoc, sinceVersion = 0): boolean => {
		const built = buildGroupManagement(group, myId, sinceVersion);
		if (!built) return false;
		try {
			pi.sendMessage<GroupManagementDetails>(
				{
					customType: GROUP_MANAGEMENT,
					content: built.content,
					display: true,
					details: built.details,
				},
				{ deliverAs: "followUp", triggerTurn: false },
			);
			return true;
		} catch (error) {
			appendNote(`could not inject group management ${group.id}: ${errorMessage(error)}`);
			return false;
		}
	};

	const flushGroupManagement = async (groupId: string): Promise<boolean> => {
		clearGroupManagementTimer(groupId);
		if (extensionClosed) return true;
		try {
			const { group } = await readGroupWithName(groupId);
			if (!group || !group.members.some((member) => member.id === myId)) {
				groupManagementPending.delete(groupId);
				await cleanupMyGroupState(groupId);
				return true;
			}
			const { state } = await readAgentGroupState(hc, myId);
			const entry = state.groups[groupId] ?? { seenSeq: 0, rosterVersion: 0 };
			myGroups.set(groupId, { seenSeq: entry.seenSeq, rosterVersion: group.rosterVersion });
			stopDestroyCountdown();
			void syncGroupWatches();
			if (entry.rosterVersion < group.rosterVersion) {
				if (!sendGroupManagementMessage(group, entry.rosterVersion)) return false;
				await updateAgentGroupState(hc, myId, (current) => {
					const existing = current.groups[groupId] ?? { seenSeq: entry.seenSeq, rosterVersion: entry.rosterVersion };
					current.groups[groupId] = { ...existing, rosterVersion: group.rosterVersion };
					return current;
				});
			}
			groupManagementPending.delete(groupId);
			return true;
		} catch (error) {
			if (error instanceof HcError) return false;
			appendNote(`could not flush group management ${groupId}: ${errorMessage(error)}`);
			return true;
		}
	};

	/** 把窗口内的多次 sync 合并成一次管理信息刷新；触发或通知到来时会立即 flush。 */
	const scheduleGroupManagementFlush = (groupId: string, delayMs = managementDebounceMs): void => {
		if (extensionClosed) return;
		clearGroupManagementTimer(groupId);
		groupManagementPending.add(groupId);
		if (currentCtx && !currentCtx.isIdle()) return;
		const timer = setTimeout(() => {
			groupManagementTimers.delete(groupId);
			if (extensionClosed) return;
			void flushGroupManagement(groupId).then((ok) => {
				if (!ok && !extensionClosed) scheduleGroupManagementFlush(groupId, inboxRetryMs);
			});
		}, Math.max(0, delayMs));
		timer.unref?.();
		groupManagementTimers.set(groupId, timer);
	};

	/** 主动收工时把本回合内被推迟的管理信息合并成一张卡片刷出去。 */
	const flushPendingGroupManagement = async (): Promise<void> => {
		for (const groupId of [...groupManagementPending]) {
			if (extensionClosed) return;
			const ok = await flushGroupManagement(groupId);
			if (!ok && !extensionClosed) scheduleGroupManagementFlush(groupId, inboxRetryMs);
		}
	};

	/** 把一名成员写入群文档并同步状态；成员已存在或群已消失时返回 undefined。 */
	const addMemberToGroup = async (
		groupId: string,
		member: { id: string; name?: string; role?: string },
	): Promise<{ group: GroupDoc; becameOwner: boolean } | undefined> => {
		let becameOwner = false;
		const cleanName = memberDisplayName(member.id, member.name);
		const updated = await updateGroupDoc(hc, groupId, (doc) => {
			if (doc.members.some((entry) => entry.id === member.id)) return undefined;
			const nextOwner = !doc.owner;
			becameOwner = nextOwner;
			doc.members.push({
				id: member.id,
				...(cleanName ? { name: cleanName } : {}),
				...(member.role ? { role: member.role } : {}),
			});
			if (!doc.owner) doc.owner = member.id;
			doc.rosterVersion += 1;
			pushGroupChange(doc, {
				action: "member_added",
				by: myId,
				id: member.id,
				...(cleanName ? { name: cleanName } : {}),
				...(member.role ? { role: member.role } : {}),
			});
			if (nextOwner) {
				pushGroupChange(doc, {
					action: "owner_set",
					by: myId,
					id: member.id,
					...(cleanName ? { name: cleanName } : {}),
				});
			}
			return doc;
		});
		if (!updated) return undefined;
		await setMemberGroupState(hc, member.id, groupId, {
			seenSeq: 0,
			rosterVersion: updated.rosterVersion - 1,
		});
		if (becameOwner) await updateGroupIndexOwner(groupId, updated.owner);
		await broadcastGroupSync(updated);
		void syncGroupWatches();
		return { group: updated, becameOwner };
	};

	const sendGroupChatMessage = (
		content: string,
		details: GroupChatDetails,
		triggerTurn = true,
	): boolean => {
		try {
			pi.sendMessage<GroupChatDetails>(
				{ customType: GROUP_MESSAGE, content, display: true, details },
				{ deliverAs: "followUp", triggerTurn },
			);
			return true;
		} catch (error) {
			appendNote(`could not inject group message ${details.groupId}: ${errorMessage(error)}`);
			return false;
		}
	};

	const sendGroupNoticeMessage = (
		groupId: string,
		kind: GroupNoticeKind,
		options: { triggerTurn?: boolean; groupName?: string } = {},
	): void => {
		const built = buildGroupNotice(groupId, kind, options.groupName);
		try {
			pi.sendMessage<GroupNoticeDetails>(
				{
					customType: GROUP_NOTICE,
					content: built.content,
					display: true,
					details: built.details,
				},
				{ deliverAs: "followUp", triggerTurn: options.triggerTurn ?? kind === "idle" },
			);
		} catch (error) {
			appendNote(`could not deliver group notice ${groupId}: ${errorMessage(error)}`);
		}
	};

	const maybeRearmDestroyAfterGroups = (): void => {
		if (extensionClosed || destroyTime <= 0 || myGroups.size > 0) return;
		if (currentCtx?.isIdle()) void armDestroyCountdown(currentCtx);
	};

	const cleanupMyGroupState = async (groupId: string): Promise<void> => {
		clearGroupManagementTimer(groupId);
		groupManagementPending.delete(groupId);
		const had = myGroups.delete(groupId);
		try {
			await updateAgentGroupState(hc, myId, (state) => {
				if (!(groupId in state.groups)) return undefined;
				delete state.groups[groupId];
				return state;
			});
		} catch (error) {
			appendNote(`could not clean group state ${groupId}: ${errorMessage(error)}`);
		}
		if (had) maybeRearmDestroyAfterGroups();
		void syncGroupWatches();
	};

	const handleGroupSync = async (groupId: string): Promise<boolean> => {
		try {
			const { group } = await readGroupWithName(groupId);
			if (!group || !group.members.some((member) => member.id === myId)) {
				await cleanupMyGroupState(groupId);
				return true;
			}
			const { state } = await readAgentGroupState(hc, myId);
			const entry = state.groups[groupId] ?? { seenSeq: 0, rosterVersion: 0 };
			myGroups.set(groupId, { seenSeq: entry.seenSeq, rosterVersion: group.rosterVersion });
			stopDestroyCountdown();
			void syncGroupWatches();
			if (entry.rosterVersion < group.rosterVersion) scheduleGroupManagementFlush(groupId);
			return true;
		} catch (error) {
			if (error instanceof HcError) return false;
			appendNote(`could not sync group ${groupId}: ${errorMessage(error)}`);
			return true;
		}
	};

	const handleGroupTrigger = async (groupId: string, seq: number): Promise<boolean> => {
		try {
			const flushed = await flushGroupManagement(groupId);
			if (!flushed) return false;
			const { group } = await readGroupWithName(groupId);
			if (!group || !group.members.some((member) => member.id === myId)) {
				await cleanupMyGroupState(groupId);
				return true;
			}
			const { state } = await readAgentGroupState(hc, myId);
			const entry = state.groups[groupId] ?? { seenSeq: 0, rosterVersion: 0 };
			if (group.head <= entry.seenSeq) return true;
			const built = buildGroupChat(group, entry.seenSeq, myId);
			if (built.unread.length > 0) {
				if (!sendGroupChatMessage(built.content, built.details)) return false;
			}
			await updateAgentGroupState(hc, myId, (current) => {
				current.groups[groupId] = { seenSeq: built.nextSeen, rosterVersion: group.rosterVersion };
				return current;
			});
			myGroups.set(groupId, { seenSeq: built.nextSeen, rosterVersion: group.rosterVersion });
			stopDestroyCountdown();
			try {
				await clearPendingMentions(hc, groupId, myId, built.nextSeen);
			} catch (error) {
				appendNote(`could not clear pending mention in ${groupId}: ${errorMessage(error)}`);
			}
			void syncGroupWatches();
			return true;
		} catch (error) {
			if (error instanceof HcError) return false;
			appendNote(`could not handle group trigger ${groupId}: ${errorMessage(error)}`);
			return true;
		}
	};

	const handleGroupNotice = async (groupId: string, kind: GroupNoticeKind): Promise<boolean> => {
		try {
			if (kind === "removed" || kind === "disbanded") {
				const { group } = await readGroupWithName(groupId).catch(() => ({ group: undefined, version: 0 }));
				await cleanupMyGroupState(groupId);
				sendGroupNoticeMessage(groupId, kind, { groupName: group?.name });
				return true;
			}
			// 全员停止：未读成员历史 + idle 通知合成一张 group_message 卡片（内嵌一条 notice 行），
			// 用 triggerTurn 触发群主一轮；忙时 followUp 排到当前轮结束后。
			const { group } = await readGroupWithName(groupId);
			if (group && group.members.some((member) => member.id === myId)) {
				if (!(await flushGroupManagement(groupId))) return false;
				const { state } = await readAgentGroupState(hc, myId);
				const entry = state.groups[groupId] ?? { seenSeq: 0, rosterVersion: 0 };
				const built = buildGroupChat(group, entry.seenSeq, myId, { notice: kind });
				const sent = sendGroupChatMessage(built.content, built.details, true);
				if (!sent) return false;
				await updateAgentGroupState(hc, myId, (current) => {
					current.groups[groupId] = { seenSeq: built.nextSeen, rosterVersion: group.rosterVersion };
					return current;
				});
				myGroups.set(groupId, { seenSeq: built.nextSeen, rosterVersion: group.rosterVersion });
				stopDestroyCountdown();
				try {
					await clearPendingMentions(hc, groupId, myId, built.nextSeen);
				} catch (error) {
					appendNote(`could not clear pending mention in ${groupId}: ${errorMessage(error)}`);
				}
				void syncGroupWatches();
				return true;
			}
			sendGroupNoticeMessage(groupId, kind, { groupName: group?.name, triggerTurn: true });
			return true;
		} catch (error) {
			if (error instanceof HcError) return false;
			appendNote(`could not handle group notice ${groupId}: ${errorMessage(error)}`);
			return true;
		}
	};

	const processGroupInboxEntry = async (entry: InboxEntry): Promise<boolean> => {
		switch (entry.kind) {
			case "group_sync":
				return handleGroupSync(entry.group);
			case "group_trigger":
				return handleGroupTrigger(entry.group, entry.seq);
			case "group_notice":
				return handleGroupNotice(entry.group, entry.noticeKind);
			default:
				return true;
		}
	};

	/** 启动时核对成员状态：保留仍然存在且自己仍在成员表中的群，清理陈旧条目。 */
	const reconcileGroups = async (): Promise<void> => {
		try {
			const { state } = await readAgentGroupState(hc, myId);
			const kept = new Map<string, { seenSeq: number; rosterVersion: number }>();
			const lagging: string[] = [];
			const stale: string[] = [];
			for (const [groupId, entry] of Object.entries(state.groups)) {
				try {
					const { group } = await readGroupWithName(groupId);
					if (!group || !group.members.some((member) => member.id === myId)) {
						stale.push(groupId);
						continue;
					}
					if (entry.rosterVersion < group.rosterVersion) lagging.push(groupId);
					kept.set(groupId, { seenSeq: entry.seenSeq, rosterVersion: entry.rosterVersion });
				} catch {
					kept.set(groupId, { seenSeq: entry.seenSeq, rosterVersion: entry.rosterVersion });
				}
			}
			if (stale.length > 0) {
				await updateAgentGroupState(hc, myId, (current) => {
					for (const groupId of stale) delete current.groups[groupId];
					return current;
				}).catch(() => undefined);
			}
			myGroups = kept;
			for (const groupId of lagging) scheduleGroupManagementFlush(groupId);
			if (kept.size > 0) stopDestroyCountdown();
			void syncGroupWatches();
		} catch (error) {
			appendNote(`could not reconcile groups: ${errorMessage(error)}`);
		}
	};

	const handleWatchedTerminalGone = async (
		groupId: string,
		targetId: string,
		ownerWatch: boolean,
	): Promise<void> => {
		try {
			const { group } = await readGroupWithName(groupId);
			if (!group) return;
			if (ownerWatch) {
				if (group.owner !== targetId) return;
				const terminals = await listTerminals();
				if (terminals.some((terminal) => terminal.state === "live" && agentIdOf(terminal) === targetId)) {
					void syncGroupWatches();
					return;
				}
				await deleteGroupInternal(groupId, group, true, true);
			} else {
				if (group.owner !== myId || !group.members.some((member) => member.id === targetId)) return;
				const terminals = await listTerminals();
				if (terminals.some((terminal) => terminal.state === "live" && agentIdOf(terminal) === targetId)) {
					void syncGroupWatches();
					return;
				}
				await removeMemberInternal(groupId, targetId, "gone");
			}
		} catch (error) {
			appendNote(`could not handle terminal exit for group ${groupId}: ${errorMessage(error)}`);
		}
	};

	const scheduleGroupWatchRetry = (): void => {
		if (extensionClosed || groupWatchRetryTimer) return;
		const timer = setTimeout(() => {
			groupWatchRetryTimer = undefined;
			if (!extensionClosed) void syncGroupWatches();
		}, inboxRetryMs);
		timer.unref?.();
		groupWatchRetryTimer = timer;
	};

	const watchGroupTerminal = async (
		key: string,
		groupId: string,
		targetId: string,
		ownerWatch: boolean,
		address: string,
	): Promise<void> => {
		let subscription: HcSubscription | typeof WATCH_GONE | undefined;
		subscription = await watchSubscription({ terminal: address }, (message) => {
			if (message.kind === "lost") {
				const current = groupWatches.get(key);
				if (current && current.subscription === subscription) {
					current.subscription.close();
					groupWatches.delete(key);
				}
				scheduleGroupWatchRetry();
				return;
			}
			if (message.kind === "snapshot" || message.kind === "missed") {
				if (!message.terminals.some((terminal) => terminal.state === "live")) {
					void handleWatchedTerminalGone(groupId, targetId, ownerWatch);
				}
				return;
			}
			if (message.kind === "event" && (message.type === "finished" || message.type === "removed")) {
				void handleWatchedTerminalGone(groupId, targetId, ownerWatch);
			}
		});
		if (subscription === WATCH_GONE) {
			void handleWatchedTerminalGone(groupId, targetId, ownerWatch);
			return;
		}
		if (!subscription) return;
		const existing = groupWatches.get(key);
		if (existing) existing.subscription.close();
		groupWatches.set(key, { subscription, address, gid: groupId, targetId, ownerWatch });
	};

	const syncGroupWatches = async (): Promise<void> => {
		if (extensionClosed) return;
		if (groupWatchSync) {
			groupWatchSyncAgain = true;
			return groupWatchSync;
		}
		const run = async (): Promise<void> => {
			do {
				groupWatchSyncAgain = false;
				if (extensionClosed) return;
				try {
					const terminals = await listTerminals();
					const liveById = new Map<string, string>();
					for (const terminal of terminals) {
						if (terminal.state !== "live") continue;
						const id = agentIdOf(terminal);
						if (id) liveById.set(id, terminal.address);
					}
					const desired = new Map<
						string,
						{ gid: string; targetId: string; ownerWatch: boolean; address: string }
					>();
					for (const groupId of [...myGroups.keys()]) {
						const { group } = await readGroupWithName(groupId).catch(() => ({ group: undefined, version: 0 }));
						if (!group) continue;
						if (group.owner && group.owner !== myId) {
							const address = liveById.get(group.owner);
							if (address) {
								desired.set(`${groupId}:owner`, {
									gid: groupId,
									targetId: group.owner,
									ownerWatch: true,
									address,
								});
							}
						} else if (group.owner === myId) {
							for (const member of group.members) {
								if (member.id === myId) continue;
								const address = liveById.get(member.id);
								if (!address) continue;
								desired.set(`${groupId}:member:${member.id}`, {
									gid: groupId,
									targetId: member.id,
									ownerWatch: false,
									address,
								});
							}
						}
					}
					for (const [key, watch] of [...groupWatches]) {
						const want = desired.get(key);
						if (!want || want.address !== watch.address) {
							watch.subscription.close();
							groupWatches.delete(key);
						}
					}
					for (const [key, want] of desired) {
						if (groupWatches.has(key)) continue;
						await watchGroupTerminal(key, want.gid, want.targetId, want.ownerWatch, want.address);
					}
				} catch {
					// 同步终端观察失败不阻塞主流程；下一次管理/触发事件再同步。
				}
			} while (groupWatchSyncAgain && !extensionClosed);
		};
		const job = run();
		groupWatchSync = job;
		try {
			await job;
		} finally {
			if (groupWatchSync === job) groupWatchSync = undefined;
		}
	};

	const closeAllGroupWatches = (): void => {
		if (groupWatchRetryTimer) {
			clearTimeout(groupWatchRetryTimer);
			groupWatchRetryTimer = undefined;
		}
		for (const watch of groupWatches.values()) watch.subscription.close();
		groupWatches.clear();
		groupWatchSync = undefined;
		groupWatchSyncAgain = false;
	};

	const removeMemberInternal = async (
		groupId: string,
		memberId: string,
		mode: "removed" | "gone" | "leave",
	): Promise<boolean> => {
		const updated = await updateGroupDoc(hc, groupId, (doc) => {
			const index = doc.members.findIndex((member) => member.id === memberId);
			if (index < 0 || memberId === doc.owner) return undefined;
			const removed = doc.members[index]!;
			const cleanName = memberDisplayName(removed.id, removed.name);
			doc.members.splice(index, 1);
			doc.rosterVersion += 1;
			doc.pendingMentions = doc.pendingMentions.filter((entry) => entry.memberId !== memberId);
			pushGroupChange(doc, {
				action: mode === "removed" ? "member_removed" : "member_left",
				...(mode === "removed" ? { by: myId } : {}),
				id: removed.id,
				...(cleanName ? { name: cleanName } : {}),
			});
			return doc;
		});
		if (!updated) return false;
		await setMemberGroupState(hc, memberId, groupId, undefined).catch((error) => {
			appendNote(`could not clear member state ${memberId}/${groupId}: ${errorMessage(error)}`);
		});
		if (memberId === myId) {
			myGroups.delete(groupId);
			maybeRearmDestroyAfterGroups();
		}
		if (mode === "removed") {
			await enqueueInbox(memberId, formatGroupNoticeSignal(groupId, "removed")).catch((error) => {
				appendNote(`could not notify removed member ${memberId}: ${errorMessage(error)}`);
			});
		}
		await broadcastGroupSync(updated);
		void syncGroupWatches();
		return true;
	};

	const deleteGroupInternal = async (
		groupId: string,
		group: GroupDoc,
		notify: boolean,
		notifySelf = false,
	): Promise<boolean> => {
		const deleted = await deleteGroupDoc(hc, groupId);
		if (!deleted) return false;
		await updateGroupIndex(hc, (index) => {
			if (!(groupId in index.groups)) return undefined;
			delete index.groups[groupId];
			return index;
		}).catch((error) => {
			appendNote(`could not remove group ${groupId} from index: ${errorMessage(error)}`);
		});
		for (const member of group.members) {
			await setMemberGroupState(hc, member.id, groupId, undefined).catch(() => undefined);
			if (notify && (notifySelf || member.id !== myId)) {
				await enqueueInbox(member.id, formatGroupNoticeSignal(groupId, "disbanded")).catch((error) => {
					appendNote(`could not notify ${member.id} of group deletion: ${errorMessage(error)}`);
				});
				if (member.id === myId) scheduleInboxDrain();
			}
		}
		removeArchiveFile(group.archive?.path ?? archivePathForGroup(groupId));
		clearGroupManagementTimer(groupId);
		groupManagementPending.delete(groupId);
		myGroups.delete(groupId);
		maybeRearmDestroyAfterGroups();
		void syncGroupWatches();
		return true;
	};

	const leaveGroupsOnTermination = async (): Promise<void> => {
		try {
			const { index } = await readGroupIndex(hc);
			const owned = new Set(
				Object.entries(index.groups)
					.filter(([, entry]) => entry.owner === myId)
					.map(([groupId]) => groupId),
			);
			for (const groupId of owned) {
				const { group } = await readGroupWithName(groupId);
				if (group) await deleteGroupInternal(groupId, group, true);
			}
			for (const groupId of new Set([...myGroups.keys(), ...Object.keys(index.groups)])) {
				if (owned.has(groupId)) continue;
				const { group } = await readGroupWithName(groupId);
				if (!group) continue;
				if (group.owner === myId) {
					await deleteGroupInternal(groupId, group, true);
					continue;
				}
				if (!group.members.some((member) => member.id === myId)) continue;
				const updated = await updateGroupDoc(hc, groupId, (doc) => {
					const position = doc.members.findIndex((member) => member.id === myId);
					if (position < 0 || doc.owner === myId) return undefined;
					const leaving = doc.members[position]!;
					const cleanName = memberDisplayName(leaving.id, leaving.name);
					doc.members.splice(position, 1);
					doc.rosterVersion += 1;
					doc.pendingMentions = doc.pendingMentions.filter((entry) => entry.memberId !== myId);
					pushGroupChange(doc, {
						action: "member_left",
						id: leaving.id,
						...(cleanName ? { name: cleanName } : {}),
					});
					return doc;
				});
				if (updated) await broadcastGroupSync(updated);
				await setMemberGroupState(hc, myId, groupId, undefined).catch(() => undefined);
				clearGroupManagementTimer(groupId);
				groupManagementPending.delete(groupId);
				myGroups.delete(groupId);
			}
		} catch (error) {
			appendNote(`could not clean up groups on shutdown: ${errorMessage(error)}`);
		}
	};

	/** 所有成员停止且没有待处理 @ 时，通知群主一次（同一 head 只通知一次）。 */
	const checkQuietGroups = async (ctx: ExtensionContext): Promise<void> => {
		currentCtx = ctx;
		if (extensionClosed || myGroups.size === 0) return;
		for (const groupId of [...myGroups.keys()]) {
			try {
				const { group } = await readGroupWithName(groupId);
				if (!group || !group.members.some((member) => member.id === myId)) continue;
				if (group.pendingMentions.length > 0 || group.head <= group.ownerNotifiedSeq) continue;
				const terminals = await listTerminals();
				const working = group.members.some(
					(member) =>
						member.id !== myId &&
						terminals.some(
							(terminal) =>
								terminal.state === "live" &&
								agentIdOf(terminal) === member.id &&
								terminal.status?.state === "working",
						),
				);
				if (working) continue;
				const updated = await updateGroupDoc(hc, groupId, (doc) => {
					if (doc.pendingMentions.length > 0 || doc.head <= doc.ownerNotifiedSeq) return undefined;
					doc.ownerNotifiedSeq = doc.head;
					return doc;
				});
				if (!updated || !updated.owner) continue;
				await enqueueInbox(updated.owner, formatGroupNoticeSignal(groupId, "idle"));
				if (updated.owner === myId) scheduleInboxDrain();
			} catch (error) {
				appendNote(`could not check quiet group ${groupId}: ${errorMessage(error)}`);
			}
		}
	};

	// 有新活就不销毁：人提交输入发生在 agent_start 之前。
	pi.on("input", () => {
		stopDestroyCountdown();
	});

	// ─── 收工 ───

	/**
	 * 收工时还欠着 ask：直接给提问方发一条 notice，然后清账。
	 * 这一条由扩展发，不进本地模型上下文；对方可能已经退出，发不到就放弃
	 * （对方自己的退出事件会兜底）。
	 */
	const giveUpReplies = async (ctx: ExtensionContext): Promise<void> => {
		if (owedReplies.size === 0) return;
		const pending = [...owedReplies];
		owedReplies.clear();

		let terminals: HcTerminal[];
		try {
			terminals = await listTerminals();
		} catch {
			return;
		}
		const liveIds = new Set<string>();
		for (const terminal of terminals) {
			if (terminal.state !== "live") continue;
			const id = agentIdOf(terminal);
			if (id) liveIds.add(id);
		}

		const body = piHerdrAgentPrompt.notices.selfStoppedWithoutReply();
		for (const [id] of pending) {
			if (!liveIds.has(id) || id === myId) continue;
			try {
				await enqueueInbox(id, formatAgentEnvelope({ from: myId, name: displayName(ctx), type: "notice", body }));
			} catch (error) {
				appendNote(`could not report ${id}: ${errorMessage(error)}`);
			}
		}
	};

	// 收工前还欠 ask：追加一条提醒并续一轮，逼模型真的回信。每笔 ask 最多催一次。
	pi.on("agent_before_settle", (event) => {
		// 中止/报错的 run 不再续轮；留给 agent_settled 发放弃通知。
		if (event.outcome !== "completed") return;
		const pending = [...owedReplies].filter(([, entry]) => !entry.nudged);
		if (pending.length === 0) return;
		for (const [, entry] of pending) entry.nudged = true;
		const senders = pending.map(([id, entry]) => (entry.name ? `${entry.name} (${id})` : id));
		return {
			entries: [
				...event.entries,
				{
					type: "custom_message" as const,
					customType: REPLY_REMINDER,
					content: piHerdrAgentPrompt.reminders.outstandingReplies(senders),
					display: true,
				},
			],
			continue: true,
		};
	});

	// 一轮结束：先把还欠的 ask 交代掉，检查群静默通知，再重新武装空闲倒计时。
	pi.on("agent_settled", async (_event, ctx) => {
		currentCtx = ctx;
		await flushPendingGroupManagement();
		await giveUpReplies(ctx);
		await checkQuietGroups(ctx);
		await armDestroyCountdown(ctx);
	});

	// 不论因为什么起了一轮（cron 投递、人打字、send），倒计时都作废。
	pi.on("agent_start", () => {
		stopDestroyCountdown();
	});

	pi.on("ui_prompt_start", () => {
		// 弹窗等人回答：这一轮还没结束，先把倒计时停掉（settle 后会重新武装）。
		stopDestroyCountdown();
	});

	pi.on("session_shutdown", async (event) => {
		extensionClosed = true;
		stopDestroyCountdown();
		for (const cancel of replyGrace.values()) cancel();
		replyGrace.clear();
		for (const entry of awaitingReply.values()) closeOutbound(entry);
		awaitingReply.clear();
		owedReplies.clear();
		// 结束当前 agent 身份的群关系：真正退出（quit）都清理；根 agent 切换会话导致 id
		// 变化（new/resume/fork）也把旧身份当终止；/reload 不换 session id，不清理。
		const isRootProcess = !injectedId;
		const terminating = event.reason === "quit" || (isRootProcess && event.reason !== "reload");
		if (terminating) await leaveGroupsOnTermination();
		closeAllGroupWatches();
		myGroups.clear();
		closeChildrenWatch();
		closeInbox();

		// 只有真正退出（quit）才收尸；/reload、/new、/resume、/fork 不动子 agent。
		if (event.reason === "quit") {
			try {
				const terminals = await listTerminals();
				const children = terminals.filter((terminal) => terminal.parent === self);
				await Promise.allSettled(children.map((terminal) => hc.kill(terminal.address)));
			} catch {
				// 退出路径尽力而为：清理失败不能盖住正常退出。
			}
		}

		// 这个扩展实例要退场了：长连接与订阅一起关掉；/reload 后新实例再懒建。
		hc.close?.();
	});

	// ─── 空闲销毁 ───

	/** 倒计时代数：取消与重开都 +1，让在飞的检查作废。 */
	let destroyGeneration = 0;
	let destroyTimer: (() => void) | undefined;
	let destroyQuietSince: number | undefined;
	let destroyChecking = false;

	/**
	 * 安静 = 本 agent 空闲 + 活动状态 keepAlive 为假（无 bg/cron/活子终端）。
	 * 子终端由 `children_of: self` 的事件快照维护，这里不再定时 `terminal.list`；
	 * 事件不可用（旧 core / 断线）时才退回列表。
	 * `hc.list` 失败时不知道有没有子 agent，按「忙」处理。
	 */
	const isQuiet = async (ctx: ExtensionContext): Promise<boolean> => {
		if (extensionClosed || !ctx.isIdle()) return false;
		// 群成员永不自动销毁：只要还在任意群成员表里就不安静。
		if (myGroups.size > 0) return false;
		// 统一活动状态：bg（含 service）、cron（待触发/未来排期）、活子终端都算保活。
		if (activity.state.keepAlive) return false;
		if (await ensureChildrenWatch()) {
			const children = liveChildren;
			if (children) return children.size === 0;
		}
		try {
			const terminals = await listTerminals();
			return !terminals.some((terminal) => terminal.parent === self && terminal.state === "live");
		} catch {
			return false;
		}
	};

	const stopDestroyCountdown = (): void => {
		destroyGeneration += 1;
		destroyTimer?.();
		destroyTimer = undefined;
		destroyQuietSince = undefined;
	};

	const checkDestroy = async (generation: number, ctx: ExtensionContext): Promise<void> => {
		if (extensionClosed || generation !== destroyGeneration || destroyChecking) return;
		destroyChecking = true;
		try {
			const quiet = await isQuiet(ctx);
			if (generation !== destroyGeneration) return;
			if (!quiet) {
				// 从「忙」回到「安静」的开始时刻才起算：子树 / 任务刚结束还要再等满一整钟。
				destroyQuietSince = undefined;
				return;
			}

			const stamp = now();
			if (destroyQuietSince === undefined) destroyQuietSince = stamp;
			if (stamp - destroyQuietSince < destroyTime * 1000) return;

			if (extensionClosed) return;
			stopDestroyCountdown();
			ctx.shutdown();
		} finally {
			destroyChecking = false;
		}
	};

	/** settle 之后武装倒计时；根 agent（env 缺省）与 `0` 都不做任何事。 */
	const armDestroyCountdown = async (ctx: ExtensionContext): Promise<void> => {
		if (extensionClosed || destroyTime <= 0 || myGroups.size > 0) return;
		stopDestroyCountdown();
		const generation = destroyGeneration;
		destroyQuietSince = (await isQuiet(ctx)) ? now() : undefined;
		// await 期间又 settle / 来了新输入 / 实例已关闭：这一代已经作废。
		if (extensionClosed || generation !== destroyGeneration) return;
		destroyTimer = schedule(() => void checkDestroy(generation, ctx), DESTROY_TICK_S * 1000);
	};

	// ─── 工具：agent ───

	const agentLaunchRenderers = createAgentLaunchRenderers(resolveName);
	const agentOpsRenderCall = createAgentOpsRenderCall(resolveName);

	const registerAgentTool = (): void => {
		pi.registerTool({
			name: "agent",
			label: "Agent",
			description: piHerdrAgentPrompt.declarations.agent.description,
			promptSnippet: piHerdrAgentPrompt.system.snippets.agent,
			parameters: Type.Object({
				prompt: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.agent.parameters.prompt }),
				),
				name: Type.Optional(Type.String({ description: piHerdrAgentPrompt.declarations.agent.parameters.name })),
				model: Type.Optional(Type.String({ description: piHerdrAgentPrompt.declarations.agent.parameters.model })),
				thinking: Type.Optional(
					StringEnum(THINKING_LEVELS, { description: piHerdrAgentPrompt.declarations.agent.parameters.thinking }),
				),
				cwd: Type.Optional(Type.String()),
				resume: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.agent.parameters.resume }),
				),
				destroy_time: Type.Optional(
					Type.Number({ description: piHerdrAgentPrompt.declarations.agent.parameters.destroy_time }),
				),
			}),

			renderCall: agentLaunchRenderers.renderCall,
			renderResult: agentLaunchRenderers.renderResult,

			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				const typed = params as AgentParams;
				try {
					if (typed.resume) return await resumeAgent(typed, ctx);
					return await startAgent(typed, ctx);
				} catch (error) {
					return fail(errorMessage(error), typed.resume ? "resume" : "start", typed.resume);
				}
			},
		});
	};

	const startAgent = async (params: AgentParams, ctx: ExtensionContext) => {
		if (!params.prompt?.trim()) return fail(piHerdrAgentPrompt.results.errors.promptRequired(), "start");

		// 先把目录准备好：建不出来就不该去碰 hc。
		const cwd = prepareChildCwd(params.cwd, ctx.cwd || process.cwd());
		const terminals = await listTerminals();
		const taken = new Set(
			terminals
				.filter((terminal) => terminal.state === "live")
				.map(agentIdOf)
				.filter((id): id is string => Boolean(id)),
		);
		const id = newAgentId(cwd, taken);
		if (!id) return fail(piHerdrAgentPrompt.results.errors.noId(), "start");

		const name = params.name ?? id;
		const invalidName = validateAgentName(name);
		if (invalidName) return fail(piHerdrAgentPrompt.results.errors.invalidName(name, invalidName), "start", id);

		const model = params.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
		const thinking = params.thinking ?? ctx.thinkingLevel;

		await launch({
			id,
			name,
			cwd,
			model,
			thinking,
			prompt: params.prompt,
			ctx,
			destroyTime: normalizeDestroyTime(params.destroy_time),
		});
		return ok(piHerdrAgentPrompt.results.startedAgent(id, name), {
			action: "start",
			id,
			name,
		});
	};

	const resumeAgent = async (params: AgentParams, ctx: ExtensionContext) => {
		const id = params.resume!;
		if (!params.prompt?.trim()) return fail(piHerdrAgentPrompt.results.errors.promptRequired(), "resume", id);
		// 换目录 resume 会让 pi 在自己的 sessions 目录下找不到会话，静默开一个空会话。
		if (params.cwd) return fail(piHerdrAgentPrompt.results.errors.cwdOnResume(id), "resume", id);
		const terminals = await listTerminals();
		if (terminals.some((terminal) => agentIdOf(terminal) === id && terminal.state === "live")) {
			return fail(piHerdrAgentPrompt.results.errors.stillRunning(id), "resume", id);
		}

		const session = await findSession(`pi-${id}`, options.sessionDir);
		if (!session) return fail(piHerdrAgentPrompt.results.errors.noSession(id), "resume", id);

		const facts = readSessionFacts(session.path);
		if (!facts?.cwd) return fail(piHerdrAgentPrompt.results.errors.noSessionCwd(id), "resume", id);

		// resume 不允许换脑：缓存未命中的代价太大（见 ADR）。
		if (params.model) {
			const resolved = resolveModel(ctx, params.model);
			if (!resolved) return fail(piHerdrAgentPrompt.results.errors.unknownModel(params.model), "resume", id);
			if (resolved.provider !== facts.provider || resolved.id !== facts.modelId) {
				return fail(
					piHerdrAgentPrompt.results.errors.resumeModelMismatch(id, facts.provider ?? "?", facts.modelId ?? "?"),
					"resume",
					id,
				);
			}
		}
		if (params.thinking) {
			if (!facts.thinking)
				return fail(piHerdrAgentPrompt.results.errors.resumeThinkingMissing(id), "resume", id);
			if (params.thinking !== facts.thinking) {
				return fail(
					piHerdrAgentPrompt.results.errors.resumeThinkingMismatch(id, facts.thinking),
					"resume",
					id,
				);
			}
		}

		const name = params.name ?? facts.name ?? id;
		const invalidName = validateAgentName(name);
		if (invalidName) return fail(piHerdrAgentPrompt.results.errors.invalidName(name, invalidName), "resume", id);

		await launch({
			id,
			name,
			cwd: facts.cwd,
			// 不给就不传：pi 打开会话时沿用会话里记录的模型与思考级别。
			model: params.model,
			thinking: params.thinking,
			prompt: params.prompt,
			ctx,
			destroyTime: normalizeDestroyTime(params.destroy_time),
		});
		return ok(piHerdrAgentPrompt.results.resumedAgent(id, name), {
			action: "resume",
			id,
			name,
		});
	};

	interface LaunchOptions {
		id: string;
		/** hc 终端名（ASCII、活终端唯一）。 */
		name: string;
		/** 会话/界面显示名；缺省同 terminal name。 */
		displayName?: string;
		cwd: string;
		model?: string;
		thinking?: string;
		prompt?: string;
		ctx: ExtensionContext;
		/** 空闲销毁秒数；0 = 永不。 */
		destroyTime: number;
	}

	const launch = async (launchOptions: LaunchOptions): Promise<{ address: string }> => {
		const { id, name, displayName: sessionName = name, cwd, model, thinking, prompt, ctx, destroyTime } = launchOptions;
		const argv = ["pi", "--session-id", `pi-${id}`, "--name", sessionName];
		if (model) argv.push("--model", model);
		if (thinking) argv.push("--thinking", thinking);

		let run: Awaited<ReturnType<HcClient["run"]>>;
		try {
			run = await hc.run({
				argv,
				cwd,
				name,
				parent: self,
				labels: { "pi.agent": id },
				env: {
					PI_AGENT_ID: id,
					PI_AGENT_NAME: sessionName,
					PI_AGENT_PARENT: myId,
					PI_AGENT_ROOT: myRoot,
					PI_AGENT_DEPTH: String(myDepth + 1),
					[MAX_DEPTH_ENV]: String(maxDepth),
					[DESTROY_ENV]: String(destroyTime),
				},
				no_notify: true,
				rm: true,
				wait: true,
				timeout: READY_TIMEOUT_S,
			});
		} catch (error) {
			if (error instanceof HcError && error.kind === "name_taken") {
				throw new Error(`name '${name}' is already used by a running agent.`);
			}
			throw error;
		}

		knownNames.set(id, sessionName);
		const ready = await waitForReady(run.address, run.wait, run.output, run.state);
		if (!ready.ok) {
			await hc.kill(run.address).catch(() => undefined);
			throw new Error(ready.reason);
		}

		if (prompt !== undefined) {
			const asked = rememberAnswer({ id, name: sessionName }, run.address);
			try {
				await enqueueInbox(id, formatAgentEnvelope({ from: myId, name: displayName(ctx), type: "ask", body: prompt }));
			} catch (error) {
				if (asked) dropOutbound(id);
				await hc.kill(run.address).catch(() => undefined);
				throw error;
			}
			if (asked) void watchAnswer(id, asked, true);
		}
		return { address: run.address };
	};

	/**
	 * 等子 pi 就绪：`terminal.run(wait: true)` 已经等过一轮；超时（还在启动）再等一轮。
	 * 退出/卡在弹窗/一直不 ready 都算失败，返回给人看的原因（附屏幕尾部）。
	 */
	const waitForReady = async (
		address: string,
		first: HcWaitResult | null,
		output: string | null,
		state: string,
	): Promise<{ ok: true } | { ok: false; reason: string }> => {
		let wait = first;
		if (!wait || wait.reason === "timeout") {
			try {
				wait = await hc.wait({ terminal: address, timeout: READY_TIMEOUT_S, caller: self });
			} catch (error) {
				return { ok: false, reason: `could not confirm startup: ${errorMessage(error)}` };
			}
		}

		if (state !== "live" || wait.reason === "exit") {
			return { ok: false, reason: `pi exited before it was ready${excerpt(output)}` };
		}
		if (!wait.ended || wait.reason === "timeout") {
			return { ok: false, reason: `pi did not become ready within ${READY_TIMEOUT_S * 2}s${excerpt(output)}` };
		}
		if (wait.status !== "idle" && wait.status !== "done") {
			return { ok: false, reason: `pi is '${wait.status ?? "unknown"}' at startup${excerpt(output)}` };
		}
		return { ok: true };
	};

	/** 成员仍在群成员表但没有 live 终端时，按 id 找 `pi-<id>` 会话重新拉起；成功返回 true。 */
	const resumeGroupMember = async (agentId: string): Promise<boolean> => {
		if (agentId === myId) return true;
		const terminals = await listTerminals();
		if (terminals.some((terminal) => terminal.state === "live" && agentIdOf(terminal) === agentId)) return true;
		const session = await findSession(`pi-${agentId}`, options.sessionDir);
		if (!session) return false;
		const facts = readSessionFacts(session.path);
		if (!facts?.cwd) return false;
		const candidateName = facts.name?.trim();
		const displayName = normalizeDisplayName(candidateName) ?? agentId;
		const takenNames = new Set(
			terminals
				.filter((terminal) => terminal.state === "live")
				.map((terminal) => terminal.name?.trim())
				.filter((name): name is string => Boolean(name)),
		);
		const terminalName = terminalNameFor(candidateName, agentId, takenNames);
		try {
			const run = await hc.run({
				argv: ["pi", "--session-id", `pi-${agentId}`, "--name", displayName],
				cwd: facts.cwd,
				name: terminalName,
				parent: self,
				labels: { "pi.agent": agentId },
				env: {
					PI_AGENT_ID: agentId,
					PI_AGENT_NAME: displayName,
					PI_AGENT_PARENT: myId,
					PI_AGENT_ROOT: myRoot,
					PI_AGENT_DEPTH: String(myDepth + 1),
					[MAX_DEPTH_ENV]: String(maxDepth),
					[DESTROY_ENV]: String(DEFAULT_DESTROY_TIME_S),
				},
				no_notify: true,
				rm: true,
				wait: true,
				timeout: READY_TIMEOUT_S,
			});
			const ready = await waitForReady(run.address, run.wait, run.output, run.state);
			if (!ready.ok) {
				await hc.kill(run.address).catch(() => undefined);
				return false;
			}
			knownNames.set(agentId, displayName);
			return true;
		} catch {
			return false;
		}
	};

	// ─── 工具：agent_ops ───

	const registerOpsTool = (): void => {
		pi.registerTool({
			name: "agent_ops",
			label: "Agent ops",
			description: piHerdrAgentPrompt.declarations.agentOps.description,
			promptSnippet: piHerdrAgentPrompt.system.snippets.agentOps,
			// 守则挂在 agent_ops 上：它全深度都有，而 agent 在最深一层不注册。
			promptGuidelines: [piHerdrAgentPrompt.system.guidelines.agentOps],
			parameters: Type.Object({
				action: StringEnum(["list", "send", "kill"] as const, {
					description: piHerdrAgentPrompt.declarations.agentOps.parameters.action,
				}),
				id: Type.Optional(Type.String({ description: piHerdrAgentPrompt.declarations.agentOps.parameters.id })),
				message: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.agentOps.parameters.message }),
				),
				type: Type.Optional(
					StringEnum(["ask", "send", "reply"] as const, {
						description: piHerdrAgentPrompt.declarations.agentOps.parameters.type,
					}),
				),
			}),

			renderCall: agentOpsRenderCall,

			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				const typed = params as AgentOpsParams;
				try {
					switch (typed.action) {
						case "list": {
							const terminals = await listTerminals();
							// 只看自己、一级父、一级子、兄弟；爷爷、侄子、别的树都看不到。
							const rows = buildRows(terminals, myId, self).filter((row) => row.relation !== "other");
							return ok(formatRows(rows), { action: "list", agents: rows });
						}
						case "kill":
							return await killJob(typed);
						case "send":
							return await sendJob(typed, ctx);
					}
				} catch (error) {
					return fail(humanError(error, typed.id), typed.action);
				}
			},
		});
	};

	const killJob = async (params: AgentOpsParams) => {
		if (!params.id) return fail(piHerdrAgentPrompt.results.errors.idRequired("kill"), "kill");
		const terminals = await listTerminals();
		const target = terminals.find((terminal) => agentIdOf(terminal) === params.id && terminal.state === "live");
		if (!target) return fail(piHerdrAgentPrompt.results.errors.notRunning(params.id), "kill", params.id);
		if (target.address === self)
			return fail(piHerdrAgentPrompt.results.errors.cannotActOnSelf("kill"), "kill", params.id);
		if (!isDescendant(target, terminals, self)) {
			return fail(piHerdrAgentPrompt.results.errors.notDescendant(params.id), "kill", params.id);
		}
		await requestQuit(target.address);
		// 是我叫它停的：不要再补一条「它没回信」；它欠我的回复也不用再还了。
		dropOutbound(params.id);
		dropOwed(params.id);
		return ok(piHerdrAgentPrompt.results.killed(params.id), { action: "kill", id: params.id });
	};

	/**
	 * 先请对方自己退出：只有优雅退出才会跑到 `session_shutdown`，
	 * 来得及做完退出清理。`hc.kill` 是硬杀，进程来不及做任何事；
	 * 宽限期内没走才用它兜底。
	 */
	const requestQuit = async (address: string): Promise<void> => {
		// 工作状态下第一下 ctrl+d 是「中止」，停下来的第二下才是「退出」；
		// 两次各给一段宽限，还不走就硬杀。
		for (const attempt of [1, 2]) {
			try {
				await hc.keys({ terminal: address, keys: ["ctrl+d"] });
			} catch {
				break; // 旧 core 没有 terminal.keys：直接去硬杀。
			}

			const finished = await waitUntilGone(address, killGraceMs / 1000);
			if (finished) return;
			if (attempt === 2) break;
		}

		await hc.kill(address).catch((error: unknown) => {
			// `rm: true` 的终端在 kill 成功后会被立刻删除，core 有时把这次删除回成 not_found /
			// finished；目标刚刚还在，所以这仍然是「已结束」，不是失败。
			if (error instanceof HcError && (error.kind === "not_found" || error.kind === "finished")) return;
			throw error;
		});
	};

	/**
	 * 等终端消失：有事件订阅就等 `finished` / `removed` 推送（不再 250 ms 抡 `terminal.get`）；
	 * 旧 core / 订阅失败才退回轮询。不用 `terminal.wait`：它等的是「下一次停」，
	 * 对一个已经停下来的 pi 会立即返回，分不清「退出了」和「只是闲置」。
	 */
	const waitUntilGone = async (address: string, seconds: number): Promise<boolean> => {
		if (hc.subscribe && !eventsUnsupported) {
			let settle: ((gone: boolean) => void) | undefined;
			const watched = new Promise<boolean>((resolve) => {
				settle = resolve;
			});
			const subscription = await watchSubscription({ terminal: address }, (message) => {
				if (message.kind === "lost") {
					settle?.(false);
					return;
				}
				if (message.kind === "snapshot" || message.kind === "missed") {
					if (!message.terminals.some((terminal) => terminal.state === "live")) settle?.(true);
					return;
				}
				if (message.kind === "event" && (message.type === "finished" || message.type === "removed")) {
					settle?.(true);
				}
			});

			if (subscription === WATCH_GONE) return true;
			if (subscription) {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const timeout = new Promise<boolean>((resolve) => {
					timer = setTimeout(() => resolve(false), seconds * 1000);
					timer.unref?.();
				});
				const gone = await Promise.race([watched, timeout]);
				if (timer) clearTimeout(timer);
				subscription.close();
				return gone;
			}
		}

		const deadline = now() + seconds * 1000;
		while (now() < deadline) {
			try {
				const terminal = await hc.get(address);
				if (terminal.state === "finished") return true;
			} catch (error) {
				if (error instanceof HcError && (error.kind === "not_found" || error.kind === "finished")) return true;
			}
			await new Promise((resolve) => setTimeout(resolve, KILL_POLL_MS));
		}
		return false;
	};

	/** 往群发一条消息并触发被 mention 的成员；目标不是群时不会走到这里。 */
	const sendGroupMessage = async (
		groupId: string,
		body: string,
		explicitMentions: readonly string[] | undefined,
		ctx: ExtensionContext,
	) => {
		const { group } = await readGroupWithName(groupId);
		if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(groupId), "send", groupId);
		const selfMember = group.members.find((member) => member.id === myId);
		if (!selfMember) return fail(piHerdrAgentPrompt.results.errors.notMember(groupId), "send", groupId);
		const explicit: string[] = [];
		for (const raw of explicitMentions ?? []) {
			const id = raw.trim();
			if (!id || id === myId) continue;
			if (!group.members.some((member) => member.id === id)) {
				return fail(piHerdrAgentPrompt.results.errors.memberNotFound(groupId, id), "send", groupId);
			}
			if (!explicit.includes(id)) explicit.push(id);
		}
		const parsed = parseGroupMentions(body, group.members, myId);
		const mentions = [...explicit, ...parsed.filter((id) => !explicit.includes(id))];
		let appended;
		const ownName =
			memberDisplayName(myId, selfMember.name) ?? memberDisplayName(myId, displayName(ctx));
		try {
			appended = await appendGroupMessage(hc, groupId, {
				from: myId,
				...(ownName ? { name: ownName } : {}),
				body,
				mentions,
				now: now(),
				maxBytes: groupHistoryMaxBytes,
				archivePath: archivePathForGroup(groupId),
			});
		} catch (error) {
			if (error instanceof GroupMessageTooLargeError) {
				return fail(piHerdrAgentPrompt.results.errors.groupMessageTooLarge(groupId), "send", groupId);
			}
			throw error;
		}
		const triggered: string[] = [];
		let terminals: HcTerminal[] | undefined;
		for (const memberId of mentions) {
			try {
				await enqueueInbox(memberId, formatGroupTrigger(groupId, appended.message.seq));
			} catch (error) {
				appendNote(`could not trigger ${memberId} in ${groupId}: ${errorMessage(error)}`);
				continue;
			}
			if (!terminals) terminals = await listTerminals().catch(() => []);
			const live = terminals.some(
				(terminal) => terminal.state === "live" && agentIdOf(terminal) === memberId,
			);
			if (!live) {
				const resumed = await resumeGroupMember(memberId);
				if (!resumed) {
					appendNote(`could not resume group member ${memberId}; removing from ${groupId}`);
					await removeMemberInternal(groupId, memberId, "gone").catch(() => undefined);
					continue;
				}
				terminals = await listTerminals().catch(() => []);
			}
			triggered.push(memberId);
		}
		return ok(piHerdrAgentPrompt.results.sentGroup(groupId, triggered), {
			action: "send",
			id: groupId,
			group: groupId,
			triggered,
		});
	};

	/** `agent_ops send` 发往群聊：沿用正文 `@` 解析。 */
	const sendGroupJob = async (params: AgentOpsParams, ctx: ExtensionContext) =>
		sendGroupMessage(params.id!, params.message!, undefined, ctx);

	/**
	 * 发一条消息。不检查对方状态：忙就由对方插进当前轮或排队，闲就起一轮。
	 * 派活与回信走同一条路：回不回、回给谁，由收到消息的一方自己决定。
	 */
	const sendJob = async (params: AgentOpsParams, ctx: ExtensionContext) => {
		if (!params.id) return fail(piHerdrAgentPrompt.results.errors.idRequired("send"), "send");
		if (!params.message?.trim()) return fail(piHerdrAgentPrompt.results.errors.messageRequired("send"), "send", params.id);
		if (GROUP_ID_PATTERN.test(params.id)) return sendGroupJob(params, ctx);
		const target = await requireTarget(params.id);
		if (target.row.id === myId) return fail(piHerdrAgentPrompt.results.errors.cannotActOnSelf("send to"), "send", params.id);

		const type = params.type ?? "ask";
		// 先记账再发：回得快时 reply 不会落在空账上。
		const asked =
			type === "ask"
				? rememberAnswer({ id: target.row.id, name: target.row.name }, target.terminal.address)
				: undefined;
		try {
			await enqueueInbox(
				target.row.id,
				formatAgentEnvelope({
					from: myId,
					name: displayName(ctx),
					type,
					body: params.message,
				}),
			);
		} catch (error) {
			// 没发出去就不欠答复；发出去之前对方不可能已经回。
			if (asked) dropOutbound(target.row.id);
			throw error;
		}
		if (asked) void watchAnswer(target.row.id, asked, target.terminal.parent === self);
		else if (type === "reply") {
			// 回信真的发出去了，才销掉自己欠对方的那一笔。
			dropOwed(target.row.id);
		}
		return ok(piHerdrAgentPrompt.results.sent(target.row.id, target.row.name), {
			action: "send",
			id: target.row.id,
		});
	};

	const requireTarget = async (id: string): Promise<{ terminal: HcTerminal; row: AgentRow }> => {
		const terminals = await listTerminals();
		const terminal = terminals.find((candidate) => agentIdOf(candidate) === id && candidate.state === "live");
		if (!terminal) throw new Error(piHerdrAgentPrompt.results.errors.notRunning(id));
		const row = buildRows(terminals, myId, self).find((candidate) => candidate.id === id);
		if (!row) throw new Error(piHerdrAgentPrompt.results.errors.notRunning(id));
		return { terminal, row };
	};

	// ─── 工具：group_ops ───

	const registerGroupTool = (): void => {
		const renderCall = createGroupOpsRenderCall(resolveGroupName, resolveName);
		pi.registerTool({
			name: "group_ops",
			label: "Group ops",
			description: piHerdrAgentPrompt.declarations.groupOps.description,
			promptSnippet: piHerdrAgentPrompt.system.snippets.groupOps,
			promptGuidelines: [piHerdrAgentPrompt.system.guidelines.groupOps],
			parameters: Type.Object({
				action: StringEnum(
					["create", "add", "remove", "role", "owner", "send", "list", "show", "delete"] as const,
					{
						description: piHerdrAgentPrompt.declarations.groupOps.parameters.action,
					},
				),
				group: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.group }),
				),
				name: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.name }),
				),
				id: Type.Optional(Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.id })),
				role: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.role }),
				),
				join: Type.Optional(
					Type.Boolean({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.join }),
				),
				owner: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.owner }),
				),
				members: Type.Optional(
					Type.Array(Type.String(), {
						description: piHerdrAgentPrompt.declarations.groupOps.parameters.members,
					}),
				),
				message: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.message }),
				),
				mentions: Type.Optional(
					Type.Array(Type.String(), {
						description: piHerdrAgentPrompt.declarations.groupOps.parameters.mentions,
					}),
				),
				model: Type.Optional(
					Type.String({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.model }),
				),
				thinking: Type.Optional(
					StringEnum(THINKING_LEVELS, {
						description: piHerdrAgentPrompt.declarations.groupOps.parameters.thinking,
					}),
				),
				cwd: Type.Optional(Type.String()),
				destroy_time: Type.Optional(
					Type.Number({ description: piHerdrAgentPrompt.declarations.groupOps.parameters.destroy_time }),
				),
			}),
			renderCall,
			renderResult: groupOpsResultRenderer,
			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				const typed = params as GroupOpsParams;
				currentCtx = ctx;
				try {
					switch (typed.action) {
						case "create": {
							const join = typed.join !== false;
							const memberInputs: GroupMember[] = [];
							const seenMembers = new Set<string>();
							if (join) {
								const selfTarget = await liveAgentTerminal(myId).catch(() => undefined);
								const selfName =
									memberDisplayName(myId, selfTarget?.name) ??
									memberDisplayName(myId, displayName(ctx));
								memberInputs.push({ id: myId, ...(selfName ? { name: selfName } : {}) });
								seenMembers.add(myId);
							}
							for (const rawId of typed.members ?? []) {
								const id = rawId.trim();
								if (!id || seenMembers.has(id)) continue;
								const target = await liveAgentTerminal(id);
								if (!target) {
									return fail(piHerdrAgentPrompt.results.errors.notRunning(id), "create", id);
								}
								const cleanName = memberDisplayName(id, target.name);
								memberInputs.push({ id, ...(cleanName ? { name: cleanName } : {}) });
								seenMembers.add(id);
							}
							const explicitOwner = typed.owner?.trim() || undefined;
							if (explicitOwner && !seenMembers.has(explicitOwner)) {
								return fail(piHerdrAgentPrompt.results.errors.ownerNotMember(explicitOwner), "create", explicitOwner);
							}
							const owner = explicitOwner ?? memberInputs[0]?.id;

							const { index } = await readGroupIndex(hc);
							const taken = new Set(Object.keys(index.groups));
							let groupId: string | undefined;
							for (let attempt = 0; attempt < 32; attempt++) {
								const candidate = newGroupId(taken);
								if (!candidate) break;
								const existing = await readGroupWithName(candidate).catch(() => ({ group: undefined, version: 0 }));
								if (!existing.group) {
									groupId = candidate;
									break;
								}
								taken.add(candidate);
							}
							if (!groupId) return fail(piHerdrAgentPrompt.results.errors.noId(), "create");
							const groupName = typed.name?.trim() || undefined;
							const createdAt = now();
							const rosterVersion = 1 + memberInputs.length;
							const group: GroupDoc = {
								id: groupId,
								...(groupName ? { name: groupName } : {}),
								createdBy: myId,
								createdAt,
								rosterVersion,
								members: memberInputs,
								changes: [
									{
										version: rosterVersion,
										at: createdAt,
										action: "created",
										by: myId,
										...(owner ? { owner } : {}),
									},
								],
								head: 0,
								messages: [],
								pendingMentions: [],
								ownerNotifiedSeq: 0,
								...(owner ? { owner } : {}),
							};
							await createGroupDoc(hc, group);
							rememberGroup(group);
							await updateGroupIndex(hc, (current) => {
								current.groups[groupId!] = {
									...(groupName ? { name: groupName } : {}),
									...(owner ? { owner } : {}),
								};
								return current;
							});
							for (const member of memberInputs) {
								await setMemberGroupState(hc, member.id, groupId, { seenSeq: 0, rosterVersion: 0 }).catch((error) => {
									appendNote(`could not initialize member state ${member.id}/${groupId}: ${errorMessage(error)}`);
								});
							}
							if (memberInputs.length > 0) {
								await broadcastGroupSync(group);
								void syncGroupWatches();
							}
							return ok(piHerdrAgentPrompt.results.groupCreated(groupId), {
								action: "create",
								id: groupId,
								group: groupId,
							});
						}
						case "add": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("add"), "add");
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "add", typed.group);
							if (!canManageGroup(group)) return fail(piHerdrAgentPrompt.results.errors.notOwner(typed.group), "add", typed.group);
							const existingId = typed.id?.trim() || undefined;
							const role = normalizeRoleInput(typed.role);
							let memberId: string;
							let memberName: string | undefined;
							let launchedAddress: string | undefined;
							if (existingId) {
								const hasSpawnOptions =
									typed.name !== undefined ||
									typed.model !== undefined ||
									typed.thinking !== undefined ||
									typed.cwd !== undefined ||
									typed.destroy_time !== undefined;
								if (hasSpawnOptions) {
									return fail(piHerdrAgentPrompt.results.errors.spawnWithId(), "add", existingId);
								}
								if (group.members.some((member) => member.id === existingId)) {
									return fail(piHerdrAgentPrompt.results.errors.alreadyMember(typed.group, existingId), "add", existingId);
								}
								const target = await liveAgentTerminal(existingId);
								if (!target) return fail(piHerdrAgentPrompt.results.errors.notRunning(existingId), "add", existingId);
								memberId = existingId;
								memberName = target.name;
							} else {
								// 不传 id：在加群时拉起一个闲置成员，等被 @ 才开第一轮。
								// name 是任意显示名（可中文）；hc 终端名自动派生，不因显示名报错。
								const cwd = prepareChildCwd(typed.cwd, ctx.cwd || process.cwd());
								const terminals = await listTerminals();
								const takenIds = new Set(
									terminals
										.filter((terminal) => terminal.state === "live")
										.map(agentIdOf)
										.filter((id): id is string => Boolean(id)),
								);
								const id = newAgentId(cwd, takenIds);
								if (!id) return fail(piHerdrAgentPrompt.results.errors.noId(), "add");
								const takenNames = new Set(
									terminals
										.filter((terminal) => terminal.state === "live")
										.map((terminal) => terminal.name?.trim())
										.filter((name): name is string => Boolean(name)),
								);
								const displayName = normalizeDisplayName(typed.name);
								const terminalName = terminalNameFor(displayName, id, takenNames);
								const model = typed.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
								const thinking = typed.thinking ?? ctx.thinkingLevel;
								const launched = await launch({
									id,
									name: terminalName,
									displayName: displayName ?? id,
									cwd,
									model,
									thinking,
									ctx,
									destroyTime: normalizeDestroyTime(typed.destroy_time),
								});
								launchedAddress = launched.address;
								memberId = id;
								memberName = displayName ? memberDisplayName(id, displayName) : undefined;
							}
							const added = await addMemberToGroup(typed.group, {
								id: memberId,
								...(memberName ? { name: memberName } : {}),
								...(role ? { role } : {}),
							});
							if (!added) {
								if (launchedAddress) await hc.kill(launchedAddress).catch(() => undefined);
								const after = await readGroupWithName(typed.group);
								if (!after.group) {
									return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "add", typed.group);
								}
								return fail(
									piHerdrAgentPrompt.results.errors.alreadyMember(typed.group, memberId),
									"add",
									memberId,
								);
							}
							rememberGroup(added.group);
							const resultText = added.becameOwner
								? piHerdrAgentPrompt.results.groupAddedOwner(memberId, typed.group)
								: piHerdrAgentPrompt.results.groupAdded(memberId, typed.group);
							return ok(resultText, {
								action: "add",
								id: memberId,
								group: typed.group,
								...(memberName ? { name: memberName } : {}),
							});
						}
						case "send": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("send"), "send");
							if (!typed.message?.trim()) {
								return fail(piHerdrAgentPrompt.results.errors.messageRequired("send"), "send", typed.group);
							}
							return await sendGroupMessage(typed.group, typed.message, typed.mentions, ctx);
						}
						case "remove": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("remove"), "remove");
							if (!typed.id) return fail(piHerdrAgentPrompt.results.errors.idRequired("remove"), "remove", typed.group);
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "remove", typed.group);
							if (!canManageGroup(group)) return fail(piHerdrAgentPrompt.results.errors.notOwner(typed.group), "remove", typed.group);
							if (typed.id === group.owner) {
								return fail(piHerdrAgentPrompt.results.errors.removeOwner(typed.group), "remove", typed.id);
							}
							if (!group.members.some((member) => member.id === typed.id)) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "remove", typed.id);
							}
							const removed = await removeMemberInternal(typed.group, typed.id, "removed");
							if (!removed) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "remove", typed.id);
							}
							return ok(piHerdrAgentPrompt.results.groupRemoved(typed.id, typed.group), {
								action: "remove",
								id: typed.id,
								group: typed.group,
							});
						}
						case "role": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("role"), "role");
							if (!typed.id) return fail(piHerdrAgentPrompt.results.errors.idRequired("role"), "role", typed.group);
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "role", typed.group);
							if (!canManageGroup(group)) return fail(piHerdrAgentPrompt.results.errors.notOwner(typed.group), "role", typed.group);
							if (!group.members.some((member) => member.id === typed.id)) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "role", typed.id);
							}
							const role = normalizeRoleInput(typed.role);
							const updated = await updateGroupDoc(hc, typed.group, (doc) => {
								const member = doc.members.find((entry) => entry.id === typed.id);
								if (!member) return undefined;
								const cleanName = memberDisplayName(member.id, member.name);
								if (role) member.role = role;
								else delete member.role;
								doc.rosterVersion += 1;
								pushGroupChange(doc, {
									action: role ? "role_set" : "role_cleared",
									by: myId,
									id: member.id,
									...(cleanName ? { name: cleanName } : {}),
									...(role ? { role } : {}),
								});
								return doc;
							});
							if (!updated) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "role", typed.id);
							}
							await broadcastGroupSync(updated);
							const text = role
								? piHerdrAgentPrompt.results.groupRoleSet(typed.id, typed.group)
								: piHerdrAgentPrompt.results.groupRoleCleared(typed.id, typed.group);
							return ok(text, { action: "role", id: typed.id, group: typed.group });
						}
						case "owner": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("owner"), "owner");
							if (!typed.id) return fail(piHerdrAgentPrompt.results.errors.idRequired("owner"), "owner", typed.group);
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "owner", typed.group);
							if (!canManageGroup(group)) return fail(piHerdrAgentPrompt.results.errors.notOwner(typed.group), "owner", typed.group);
							if (!group.members.some((member) => member.id === typed.id)) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "owner", typed.id);
							}
							const updated = await updateGroupDoc(hc, typed.group, (doc) => {
								const member = doc.members.find((entry) => entry.id === typed.id);
								if (!member) return undefined;
								const cleanName = memberDisplayName(member.id, member.name);
								doc.owner = member.id;
								doc.rosterVersion += 1;
								pushGroupChange(doc, {
									action: "owner_set",
									by: myId,
									id: member.id,
									...(cleanName ? { name: cleanName } : {}),
								});
								return doc;
							});
							if (!updated) {
								return fail(piHerdrAgentPrompt.results.errors.memberNotFound(typed.group, typed.id), "owner", typed.id);
							}
							await updateGroupIndexOwner(typed.group, updated.owner);
							await broadcastGroupSync(updated);
							void syncGroupWatches();
							return ok(piHerdrAgentPrompt.results.groupOwnerSet(typed.group, typed.id), {
								action: "owner",
								id: typed.id,
								group: typed.group,
							});
						}
						case "list": {
							const { index } = await readGroupIndex(hc);
							const groups: GroupDoc[] = [];
							for (const groupId of Object.keys(index.groups)) {
								try {
									const { group } = await readGroupWithName(groupId);
									if (!group) continue;
									if (isGroupVisibleToMe(group)) groups.push(group);
								} catch {
									// 单个群读失败不影响列表。
								}
							}
							groups.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
							if (groups.length === 0) {
								return ok(piHerdrAgentPrompt.results.groupListEmpty(), { action: "list" });
							}
							const text = groups
								.map((group) =>
									piHerdrAgentPrompt.results.groupListRow(
										group.id,
										group.owner ?? "none",
										group.members.length,
										group.head,
									),
								)
								.join("\n");
							return ok(text, { action: "list" });
						}
						case "show": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("show"), "show");
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "show", typed.group);
							if (!isGroupVisibleToMe(group)) {
								return fail(piHerdrAgentPrompt.results.errors.notMember(typed.group), "show", typed.group);
							}
							return ok(formatGroupShow(group), { action: "show", group: typed.group });
						}
						case "delete": {
							if (!typed.group) return fail(piHerdrAgentPrompt.results.errors.groupRequired("delete"), "delete");
							const { group } = await readGroupWithName(typed.group);
							if (!group) return fail(piHerdrAgentPrompt.results.errors.unknownGroup(typed.group), "delete", typed.group);
							if (!canManageGroup(group)) return fail(piHerdrAgentPrompt.results.errors.notOwner(typed.group), "delete", typed.group);
							await deleteGroupInternal(typed.group, group, true);
							return ok(piHerdrAgentPrompt.results.groupDeleted(typed.group), {
								action: "delete",
								group: typed.group,
							});
						}
					}
				} catch (error) {
					return fail(humanError(error, typed.id), typed.action, typed.id ?? typed.group);
				}
			},
		});
	};

	// ─── 命令：/agent list ───

	pi.registerEntryRenderer<TreeEntry>(TREE_ENTRY, agentTreeEntryRenderer);

	pi.registerCommand("agent", {
		description: "子 agent：/agent list 显示当前 agent 树，/agent list-all 显示全部 agent 树",
		getArgumentCompletions: (prefix) => {
			if (prefix.trim().includes(" ")) return null;
			const wanted = prefix.trim();
			const items = [
				{ value: "list", label: "list" },
				{ value: "list-all", label: "list-all" },
			].filter((item) => item.value.startsWith(wanted));
			return items.length > 0 ? items : null;
		},
		handler: async (rawArgs) => {
			const args = rawArgs.trim();
			if (args && args !== "list" && args !== "list-all") {
				pi.appendEntry<TreeEntry>(TREE_ENTRY, {
					lines: [{ left: [{ text: "用法：/agent list | /agent list-all", tone: "muted" }], right: [] }],
				});
				return;
			}

			// 默认只看自己所在的树；list-all 才跨树。
			const all = args === "list-all";
			try {
				const rows = buildRows(await listTerminals(), myId, self);
				pi.appendEntry<TreeEntry>(TREE_ENTRY, {
					lines: all ? formatAgentTree(rows, "全部 agent 树") : formatAgentTree(currentTree(rows, myId)),
				});
			} catch (error) {
				pi.appendEntry<TreeEntry>(TREE_ENTRY, {
					lines: [{ left: [{ text: `✗ 读取 agent 树失败：${errorMessage(error)}`, tone: "error" }], right: [] }],
				});
			}
		},
	});

	// ─── 命令：/group ───

	/** `/group` 的人看输出（不进模型上下文）。 */
	const appendGroupLines = (lines: GroupCommandLine[]): void => {
		pi.appendEntry<GroupCommandEntry>(GROUP_COMMAND_ENTRY, { lines });
	};

	const groupSeg = (text: string, tone?: GroupCommandSegment["tone"], bold = false): GroupCommandSegment => ({
		text,
		...(tone ? { tone } : {}),
		...(bold ? { bold: true } : {}),
	});

	const groupLine = (segments: GroupCommandSegment[]): GroupCommandLine => ({
		text: segments.map((segment) => segment.text).join(""),
		segments,
	});

	const groupRow = (left: GroupCommandSegment[], right: GroupCommandSegment[]): GroupCommandLine => ({
		text: `${left.map((segment) => segment.text).join("")}  ${right.map((segment) => segment.text).join("")}`,
		segments: left,
		right,
	});

	const groupDisplayName = (group: GroupDoc | undefined, fallbackName?: string): string =>
		group?.name?.trim() || fallbackName?.trim() || "(未命名)";

	const groupOwnerText = (group: GroupDoc | undefined, ownerId: string | undefined): string => {
		if (!ownerId) return "未指定";
		const ownerMember = group?.members.find((member) => member.id === ownerId);
		return agentLabel(ownerId, ownerMember?.name);
	};

	const groupTargetsText = (
		mentions: readonly string[],
		members: readonly { id: string; name?: string }[],
	): string =>
		mentions.length > 0
			? mentions
					.map((id) => `@${agentLabel(id, members.find((member) => member.id === id)?.name)}`)
					.join(", ")
			: "无提及";

	const groupUsageLines = (): GroupCommandLine[] => [
		{ text: "用法：/group [list] | /group show <gid> | /group history <gid> [n] | /group export <gid>", tone: "muted" },
	];

	const groupListHumanLines = async (): Promise<GroupCommandLine[]> => {
		const { index } = await readGroupIndex(hc);
		const groupIds = Object.keys(index.groups).sort();
		if (groupIds.length === 0) return [{ text: "没有群。", tone: "muted" }];
		const lines: GroupCommandLine[] = [
			{ text: `群列表 · ${groupIds.length} 个`, tone: "accent" },
			{ text: "" },
		];
		for (const groupId of groupIds) {
			const { group } = await readGroupWithName(groupId);
			const name = groupDisplayName(group, index.groups[groupId]?.name);
			const owner = group?.owner ?? index.groups[groupId]?.owner;
			const ownerLabel = groupOwnerText(group, owner);
			const members = group?.members.length ?? 0;
			const head = group?.head ?? 0;
			lines.push(
				groupRow(
					[
						groupSeg("▌ ", "borderAccent"),
						groupSeg(name, "text", true),
						groupSeg(` · ${groupId}`, "muted"),
					],
					[
						groupSeg("owner ", "dim"),
						groupSeg(ownerLabel, owner ? "text" : "muted", Boolean(owner)),
						groupSeg(` · ${members} 人 · ${head} 条消息`, "muted"),
					],
				),
			);
		}
		return lines;
	};

	const groupMemberRow = (
		member: { id: string; name?: string; role?: string },
		prefix: string,
		isOwner: boolean,
	): GroupCommandLine[] => {
		const lines: GroupCommandLine[] = [
			groupLine([
				groupSeg(prefix, isOwner ? "borderAccent" : "borderMuted"),
				groupSeg(agentLabel(member.id, member.name), "text", true),
				...(isOwner ? [groupSeg(" · owner", "accent", true)] : []),
				...(member.role && !member.role.includes("\n")
					? [groupSeg(` — ${member.role}`, "muted")]
					: []),
			]),
		];
		if (member.role && member.role.includes("\n")) {
			for (const roleLine of member.role.split("\n")) {
				lines.push({ text: `${isOwner ? "    " : "    "}${roleLine}`, tone: "muted" });
			}
		}
		return lines;
	};

	const groupShowHumanLines = (groupId: string, group: GroupDoc): GroupCommandLine[] => {
		const name = groupDisplayName(group);
		const lines: GroupCommandLine[] = [
			groupLine([
				groupSeg("群 · ", "accent", true),
				groupSeg(name, "text", true),
				groupSeg(` · ${groupId}`, "muted"),
			]),
			{ text: "" },
			groupLine([
				groupSeg("群主  ", "dim"),
				groupSeg(groupOwnerText(group, group.owner), group.owner ? "text" : "muted", Boolean(group.owner)),
			]),
			groupLine([
				groupSeg("消息  ", "dim"),
				groupSeg(`${group.head} 条`, "text"),
				...(group.archive
					? [
							groupSeg(` · 归档 ${group.archive.count} 条（through ${group.archive.through}）`, "muted"),
						]
					: [groupSeg(" · 无归档", "muted")]),
			]),
		];
		if (group.archive) {
			lines.push(
				groupLine([groupSeg("归档  ", "dim"), groupSeg(group.archive.path, "muted")]),
			);
		}
		lines.push({ text: "" });
		if (group.members.length === 0) {
			lines.push({ text: "  （暂无成员）", tone: "muted" });
			return lines;
		}
		const ownerMember = group.members.find((member) => member.id === group.owner);
		const ordered = ownerMember
			? [ownerMember, ...group.members.filter((member) => member.id !== ownerMember.id)]
			: [...group.members];
		ordered.forEach((member, index) => {
			const isOwner = member.id === group.owner;
			const prefix = isOwner ? "▌ " : index === ordered.length - 1 ? "└─ " : "├─ ";
			lines.push(...groupMemberRow(member, prefix, isOwner));
		});
		return lines;
	};

	const groupHistoryHumanLines = (group: GroupDoc, limit: number): GroupCommandLine[] => {
		const name = groupDisplayName(group);
		const shown = group.messages.slice(-limit);
		const lines: GroupCommandLine[] = [
			groupLine([
				groupSeg("群 · ", "accent", true),
				groupSeg(name, "text", true),
				groupSeg(` · ${group.id}`, "muted"),
				groupSeg(` · 最近 ${shown.length} 条`, "muted"),
			]),
		];
		if (group.archive) {
			lines.push(
				groupLine([
					groupSeg("更早 ", "dim"),
					groupSeg(`${group.archive.count} 条已归档：`, "dim"),
					groupSeg(group.archive.path, "muted"),
				]),
			);
		}
		lines.push({ text: "" });
		if (shown.length === 0) {
			lines.push({ text: "  （暂无消息）", tone: "muted" });
			return lines;
		}
		for (const message of shown) {
			const sender = agentLabel(message.from, message.name);
			const targets = groupTargetsText(message.mentions, group.members);
			lines.push(
				groupLine([
					groupSeg(`#${message.seq}`, "accent", true),
					groupSeg("  "),
					groupSeg(sender, "text", true),
					...(message.from === group.owner ? [groupSeg(" · owner", "accent", true)] : []),
					groupSeg(" → ", "accent", true),
					groupSeg(targets, message.mentions.length > 0 ? "text" : "dim", message.mentions.length > 0),
					groupSeg(`  ${new Date(message.at).toLocaleString()}`, "dim"),
				]),
			);
			if (message.body) {
				for (const bodyLine of message.body.split("\n")) {
					lines.push({ text: `    ${bodyLine}`, tone: "text" });
				}
			}
			lines.push({ text: "" });
		}
		if (lines.at(-1)?.text === "") lines.pop();
		return lines;
	};

	const handleGroupCommand = async (rawArgs: string): Promise<void> => {
		const parts = rawArgs.trim().split(/\s+/).filter(Boolean);
		const action = parts[0] ?? "list";
		const groupId = parts[1];
		try {
			if (action === "list") {
				appendGroupLines(await groupListHumanLines());
				return;
			}
			if (action === "show" || action === "history" || action === "export") {
				if (!groupId) {
					appendGroupLines(groupUsageLines());
					return;
				}
				const { group } = await readGroupWithName(groupId);
				if (!group) {
					appendGroupLines([{ text: `✗ 找不到群 ${groupId}。`, tone: "error" }]);
					return;
				}
				if (action === "show") {
					appendGroupLines(groupShowHumanLines(groupId, group));
					return;
				}
				if (action === "history") {
					const parsed = Number.parseInt(parts[2] ?? "", 10);
					const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 200) : 20;
					appendGroupLines(groupHistoryHumanLines(group, limit));
					return;
				}
				const path = exportGroupHistory({ group, tempDir: exportDir, timestamp: now() });
				appendGroupLines([
					groupLine([
						groupSeg("导出 · ", "accent", true),
						groupSeg(groupDisplayName(group), "text", true),
						groupSeg(` · ${groupId}`, "muted"),
					]),
					{ text: "" },
					groupLine([groupSeg("文件  ", "dim"), groupSeg(path, "muted")]),
					groupLine([groupSeg("格式  ", "dim"), groupSeg("Markdown（.md）", "muted")]),
					groupLine([
						groupSeg("范围  ", "dim"),
						groupSeg(
							`归档 ${group.archive?.count ?? 0} 条 + 保留 ${group.messages.length} 条`,
							"muted",
						),
					]),
				]);
				return;
			}
			appendGroupLines(groupUsageLines());
		} catch (error) {
			appendGroupLines([{ text: `✗ /group 执行失败：${errorMessage(error)}`, tone: "error" }]);
		}
	};

	pi.registerCommand("group", {
		description: "群聊：/group [list] | /group show <gid> | /group history <gid> [n] | /group export <gid>",
		getArgumentCompletions: (prefix) => {
			const trimmed = prefix.trim();
			if (trimmed.includes(" ")) return null;
			const items = ["list", "show", "history", "export"]
				.filter((value) => value.startsWith(trimmed))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (rawArgs) => {
			await handleGroupCommand(rawArgs);
		},
	});

	// ─── 注册 ───

	// 深度达到上限这一层就不再提供 agent：树深上限由 root 配置，默认五层。
	if (myDepth < maxDepth) registerAgentTool();
	registerOpsTool();
	registerGroupTool();
}

// ─── 纯函数 ───

/**
 * 工具参数 → 实际秒数：小数向下取整，非法值 / 负数回到默认；`0` 保留为「永不销毁」。
 */
export function normalizeDestroyTime(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value) || value < 0) return DEFAULT_DESTROY_TIME_S;
	return Math.floor(value);
}

/** 子 agent 从 env 读自己的空闲销毁秒数；缺省 / 非法 / `<= 0` 都是 `0`（不销毁）。 */
export function parseDestroyTime(raw: string | undefined): number {
	if (raw === undefined) return 0;
	const value = Number.parseInt(raw.trim(), 10);
	return Number.isFinite(value) && value > 0 ? value : 0;
}

/** settings 里的树深上限：非数字 / 负数回到默认，小数向下取整，超过硬上限按硬上限。 */
export function normalizeMaxDepth(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_DEPTH;
	const depth = Math.floor(value);
	if (depth < 0) return DEFAULT_MAX_DEPTH;
	return Math.min(depth, MAX_DEPTH_LIMIT);
}

/** 群聊历史上限：默认 51200（对齐 bash 的 50 KiB）；非数字 / 非正数回默认，超过 1 MiB 压到 1 MiB。 */
export function normalizeGroupHistoryMaxBytes(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_GROUP_HISTORY_MAX_BYTES;
	return Math.min(Math.floor(value), 1024 * 1024);
}

/** 子 agent 从 env 继承的树深上限；缺省 / 非法返回 undefined（回退到读本地配置）。 */
export function parseMaxDepth(raw: string | undefined): number | undefined {
	const text = raw?.trim();
	if (!text) return undefined;
	const value = Number(text);
	return Number.isFinite(value) ? normalizeMaxDepth(value) : undefined;
}

/** 目标此刻在干什么：判定「停止工作但没回信」用。 */
export type WorkState = "working" | "stopped" | "gone" | "unknown";

/**
 * 子终端现在的干活状态：`working` 才算在干活；`idle` / `done` / `blocked` /
 * `error` 都是停了（后两个是停下来的理由）；程序从不上报状态时是 `unknown`，
 * 这类目标只能靠退出事件。
 */
export function workStateOf(terminal: Pick<HcTerminal, "state" | "status">): WorkState {
	if (terminal.state === "finished") return "gone";
	const state = terminal.status?.state;
	if (!state) return "unknown";
	return state === "working" ? "working" : "stopped";
}

/** 把程序上报的错误压成一句话：首行、去尾句号、截断。 */
export function firstLine(message: string | null | undefined, max = 200): string | undefined {
	const line = message
		?.split(/\r?\n/)
		.map((part) => part.trim())
		.find(Boolean);
	if (!line) return undefined;
	return line.replace(/[.。]+$/, "").slice(0, max);
}

/** `status` 事件里的状态对象；形状不对就当它没上报。 */
function statusFromEvent(data: Record<string, unknown> | undefined): HcStatus | null {
	const status = data?.status;
	return status && typeof status === "object" ? (status as HcStatus) : null;
}

/** 事件只带状态、不带整条记录：按「还活着」组装一份够判定的形状。 */
function liveRecord(status: HcStatus | null): Pick<HcTerminal, "state" | "status"> {
	return { state: "live", status };
}

/** 收件箱文档里的单条消息：id 用于 CAS 冲突重试自救，text 是完整信封。 */
export interface InboxMessage {
	id: string;
	text: string;
}

/** agent id → 收件箱文档名；按 hc 的文档名规则压成 32 位以内的小写安全名。 */
export function inboxDocName(agentId: string): string {
	const cleaned = agentId
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]/g, "-")
		.slice(0, 32 - INBOX_DOC_PREFIX.length);
	return `${INBOX_DOC_PREFIX}${cleaned || "unknown"}`;
}

/** 文档值 → 消息数组；null（从未写过 / 已清空）和形状不对的值都当空。 */
export function parseInboxMessages(value: unknown): InboxMessage[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(item): item is InboxMessage =>
			typeof item === "object" &&
			item !== null &&
			typeof (item as InboxMessage).id === "string" &&
			typeof (item as InboxMessage).text === "string",
	);
}

/** 默认调度器：`setInterval`，返回取消函数。 */
function defaultSchedule(tick: () => void, ms: number): () => void {
	const handle = setInterval(tick, ms);
	// 不拿着进程不放：pi 自己会活到退出，测试里也不该被它挂住。
	handle.unref();
	return () => clearInterval(handle);
}


/**
 * 根的显示名：跟 pi 的终端标题走（交互模式启动/`/name` 时由 pi 写入）。
 * - 命名会话的标题是 `π - <会话名> - <cwd>`，只取会话名；
 * - 未命名会话的标题是 `π - <cwd>`，原样显示这句默认终端名；
 * - 标题缺失或被别的程序改写时，退回 hc 终端名。
 */
function rootLabel(terminal: HcTerminal): string {
	const fallback = terminal.name?.trim() || "(root)";
	const title = terminal.title?.trim() ?? "";
	const stripped = title.replace(/^π\s*-\s*/, "").trim();
	if (!stripped || stripped === title) return fallback;

	// 用终端 cwd 的末段判断标题里有没有会话名：`<会话名> - <cwd>` 还是只有 `<cwd>`。
	const cwdName = basename(terminal.cwd ?? "");
	if (!cwdName) return stripped.replace(/\s+-\s*$/, "") || fallback;
	if (stripped === cwdName) return title;
	const suffix = ` - ${cwdName}`;
	if (stripped.endsWith(suffix)) return stripped.slice(0, -suffix.length).trim() || fallback;
	// cwd 与标题对不上（目录被挪动等）：照原样显示，别把信息丢掉。
	return stripped;
}

/** 子 agent 的 id 由 `pi.agent` label 给出；根用自己写的 `pi.agent.root`；
 * 都没有时退回终端地址（旧版本 / label 写入失败的兑底）*/
function agentIdOf(terminal: HcTerminal): string | undefined {
	const labeled = terminal.labels["pi.agent"]?.trim();
	if (labeled) return labeled;
	const rootLabeled = terminal.labels["pi.agent.root"]?.trim();
	// 只在它仍是 pi 时算数：pi 退出后留在 keep 终端上的旧 label 不当 agent。
	if (rootLabeled && terminal.status?.app === "pi") return rootLabeled;
	if (terminal.status?.app === "pi") return terminal.address;
	return undefined;
}

/** 群成员显示名清理：压掉空白/换行，空串视为未命名。 */
function normalizeDisplayName(name: string | undefined): string | undefined {
	const text = name?.replace(/\s+/g, " ").trim();
	return text ? text : undefined;
}

/**
 * 由显示名推导 hc 终端名：显示名本身合法且未占用就直接用；否则取 ASCII slug；
 * 仍冲突或没有可用 ASCII（如纯中文名）时退回 agent id。显示名保留原文。
 */
function terminalNameFor(displayName: string | undefined, id: string, taken: ReadonlySet<string>): string {
	const trimmed = displayName?.trim();
	if (!trimmed) return id;
	if (!validateAgentName(trimmed) && !taken.has(trimmed)) return trimmed;
	const slug = trimmed
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "")
		.slice(0, 32)
		.replace(/[-.]+$/g, "");
	if (slug && !validateAgentName(slug) && !taken.has(slug)) return slug;
	return id;
}

/**
 * 子 agent 的工作目录：相对路径按调用方 cwd 解析，不存在就递归建（不必先建目录）。
 * 建不出来（权限、同名文件）时把 Node 的错误抛给调用方。
 */
function prepareChildCwd(requested: string | undefined, base: string): string {
	const asked = requested?.trim();
	if (!asked) return base;
	const target = resolvePath(base, asked);
	mkdirSync(target, { recursive: true });
	return target;
}

/** 6 位十六进制；与活着的 id、目标 cwd 里已存在的会话 id 都查重。 */
function newAgentId(cwd: string, taken: Set<string>): string | undefined {
	for (let attempt = 0; attempt < 32; attempt++) {
		const id = randomBytes(3).toString("hex");
		if (taken.has(id)) continue;
		if (SessionManager.findById(cwd, `pi-${id}`)) continue;
		return id;
	}
	return undefined;
}

/** 根 agent 的短 id：会话 id 末尾 6 位字母数字（uuidv7 的尾段就是随机 hex）。 */
export function rootIdOf(sessionId: string): string {
	return sessionId.replace(/[^A-Za-z0-9]/g, "").slice(-6).toLowerCase();
}

/**
 * 生成 list 行：发现规则是「有 `pi.agent` label 的终端」加上「上报自己是 pi 的终端」
 * （后者是没有 label 的根）。父/深度沿 hc 的 parent 链推导。
 */
export function buildRows(terminals: HcTerminal[], selfId: string, selfAddr: string): AgentRow[] {
	const agents = terminals
		.map((terminal) => ({ terminal, id: agentIdOf(terminal) }))
		.filter((entry): entry is { terminal: HcTerminal; id: string } => Boolean(entry.id));
	const byAddress = new Map(agents.map((entry) => [entry.terminal.address, entry]));
	const selfParentAddr = byAddress.get(selfAddr)?.terminal.parent ?? null;

	const depthCache = new Map<string, number>();
	const visiting = new Set<string>();
	// 深度只数「扩展拉起的 agent」（带 pi.agent label）：根（没有 label）无论挂在谁下面都是 0，
	// 这样 list 的 depth 与子进程的 PI_AGENT_DEPTH 同口径（验收时发现过两者不一致）。
	const depthOf = (address: string): number => {
		const cached = depthCache.get(address);
		if (cached !== undefined) return cached;
		if (visiting.has(address)) return 0; // 防御：parent 链成环
		visiting.add(address);

		const entry = byAddress.get(address);
		let depth = 0;
		if (entry?.terminal.labels["pi.agent"]) {
			const parent = entry.terminal.parent ? byAddress.get(entry.terminal.parent) : undefined;
			depth = parent ? 1 + depthOf(parent.terminal.address) : 1;
		}

		visiting.delete(address);
		depthCache.set(address, depth);
		return depth;
	};

	return agents
		.map(({ terminal, id }) => {
			const parentAddr = terminal.parent;
			const parent = parentAddr ? byAddress.get(parentAddr)?.id ?? null : null;
			let relation: AgentRow["relation"] = "other";
			// 根的 pi.agent.root label 可能写失败（或还没写完）：再认一次本终端地址。
			if (id === selfId || terminal.address === selfAddr) relation = "self";
			else if (selfParentAddr && terminal.address === selfParentAddr) relation = "parent";
			else if (terminal.parent === selfAddr) relation = "child";
			else if (selfParentAddr && terminal.parent === selfParentAddr) relation = "sibling";

			// 子 agent 的 name 就是拉起时给 hc 的终端名；根没有自己的 name，从 pi 标题推导。
			const name = terminal.labels["pi.agent"]
				? terminal.name?.trim() || id
				: rootLabel(terminal);
			return {
				id,
				name,
				relation,
				status: terminal.state === "finished" ? "finished" : terminal.status?.state ?? "starting",
				parent,
				depth: depthOf(terminal.address),
				cwd: terminal.cwd,
				orphan: parentAddr !== null && !byAddress.has(parentAddr),
			};
		})
		.sort((left, right) => left.depth - right.depth || left.id.localeCompare(right.id));
}

/**
 * 当前树：`self` 所在的连通树——沿 parent 链爬到最上层（父不在列表里就停在 `self`），
 * 再收该节点下的整棵子树。列表里找不到 self 时退回全部行（宁可多显示，不可报错）。
 */
export function currentTree(rows: AgentRow[], selfId: string): AgentRow[] {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const self = byId.get(selfId) ?? rows.find((row) => row.relation === "self");
	if (!self) return rows;

	let rootId = self.id;
	const climbed = new Set<string>([rootId]);
	while (true) {
		const parent = byId.get(rootId)?.parent;
		if (!parent || !byId.has(parent) || climbed.has(parent)) break;
		climbed.add(parent);
		rootId = parent;
	}

	const children = new Map<string, string[]>();
	for (const row of rows) {
		if (!row.parent || !byId.has(row.parent)) continue;
		children.set(row.parent, [...(children.get(row.parent) ?? []), row.id]);
	}

	const inTree = new Set<string>();
	const stack = [rootId];
	while (stack.length > 0) {
		const id = stack.pop()!;
		if (inTree.has(id)) continue;
		inTree.add(id);
		for (const kid of children.get(id) ?? []) stack.push(kid);
	}
	return rows.filter((row) => inTree.has(row.id));
}

/**
 * 把扁平行渲染成卡片式森林（`/agent list`）：每棵独立的树一块，根用 `▌` 引导，
 * 子层用 ├─ / └─；名字在前、id 在后，状态右对齐。
 */
export function formatAgentTree(rows: AgentRow[], title = "agent 树"): TreeLine[] {
	if (rows.length === 0) {
		return [{ left: [{ text: "没有正在运行的 agent。", tone: "muted" }], right: [] }];
	}

	const byId = new Map(rows.map((row) => [row.id, row]));
	const children = new Map<string, AgentRow[]>();
	const roots: AgentRow[] = [];

	for (const row of rows) {
		const parent = row.parent && byId.has(row.parent) ? row.parent : null;
		if (parent) children.set(parent, [...(children.get(parent) ?? []), row]);
		else roots.push(row);
	}

	const self = rows.find((row) => row.relation === "self");
	const lines: TreeLine[] = [
		{ left: [{ text: `${title} · ${rows.length} 个 agent`, tone: "muted" }], right: [] },
		{ left: [], right: [] },
	];

	const markerOf = (row: AgentRow): TreeSegment | undefined => {
		if (row.relation === "self") return { text: "● ", tone: "accent" };
		if (self?.parent === row.id) return { text: "↑ ", tone: "muted" };
		return undefined;
	};

	const statusOf = (row: AgentRow): TreeSegment[] => {
		const segments: TreeSegment[] = [{ text: row.status, tone: statusTone(row.status) }];
		if (row.orphan) segments.push({ text: " · 失联", tone: "warning" });
		return segments;
	};

	const push = (row: AgentRow, prefix: string, glyph: string, isRoot: boolean): void => {
		const left: TreeSegment[] = isRoot
			? [{ text: "▌ ", tone: "borderAccent" }]
			: [
					{ text: prefix, tone: "borderMuted" },
					{ text: glyph, tone: "borderMuted" },
				];

		const marker = markerOf(row);
		if (marker) left.push(marker);
		left.push({ text: row.name, tone: row.relation === "self" ? "accent" : "text" });
		if (row.name !== row.id) left.push({ text: ` (${row.id})`, tone: "dim" });
		lines.push({ left, right: statusOf(row) });
	};

	const walk = (row: AgentRow, prefix: string, isLast: boolean, isRoot: boolean): void => {
		push(row, prefix, isRoot ? "" : isLast ? "└─ " : "├─ ", isRoot);
		const kids = children.get(row.id) ?? [];
		const childPrefix = isRoot ? "  " : `${prefix}${isLast ? "   " : "│  "}`;
		kids.forEach((kid, index) => walk(kid, childPrefix, index === kids.length - 1, false));
	};

	roots.forEach((root, index) => {
		if (index > 0) lines.push({ left: [], right: [] });
		walk(root, "", index === roots.length - 1, true);
	});

	lines.push({ left: [], right: [] });
	const hasOrphan = rows.some((row) => row.orphan);
	lines.push({
		left: [
			{
				text: hasOrphan ? "● 自己   ↑ 父 agent   失联 = 父终端已消失" : "● 自己   ↑ 父 agent",
				tone: "dim",
			},
		],
		right: [],
	});
	return lines;
}

function statusTone(status: string): ThemeColor {
	switch (status) {
		case "working":
			return "accent";
		case "done":
			return "success";
		case "blocked":
			return "warning";
		case "error":
			return "error";
		case "starting":
			return "muted";
		case "idle":
		case "finished":
			return "dim";
		default:
			return "text";
	}
}

/** 表格化 list；孤儿在 status 后面标出来，免得只看到 parent 为空。 */
export function formatRows(rows: AgentRow[]): string {
	if (rows.length === 0) return piHerdrAgentPrompt.results.listEmpty();
	const header = ["id", "name", "relation", "status", "depth"];
	const cells = rows.map((row) => [
		row.id,
		row.name,
		row.relation,
		row.orphan ? `${row.status} (orphan)` : row.status,
		String(row.depth),
	]);
	const widths = header.map((title, index) =>
		Math.max(title.length, ...cells.map((row) => row[index].length)),
	);
	const line = (row: string[]): string =>
		row.map((cell, index) => cell.padEnd(widths[index])).join("  ").trimEnd();
	return [line(header), ...cells.map(line)].join("\n");
}

/** 目标是不是本终端的后代：沿 parent 链往上走，遇到自己就算。 */
export function isDescendant(target: HcTerminal, terminals: HcTerminal[], self: string): boolean {
	const byAddress = new Map(terminals.map((terminal) => [terminal.address, terminal]));
	let cursor = target.parent;
	const seen = new Set<string>();
	while (cursor && !seen.has(cursor)) {
		if (cursor === self) return true;
		seen.add(cursor);
		cursor = byAddress.get(cursor)?.parent ?? null;
	}
	return false;
}

/** 失败原因里附屏幕尾部：pi 启动失败的原因通常就在最后几行。 */
function excerpt(output: string | null | undefined, max = 600): string {
	const text = output?.trim();
	if (!text) return "";
	const lines = text.split("\n").filter((line) => line.trim());
	return `: ${lines.slice(-12).join("\n").slice(-max)}`;
}

/** 找某个 pi 会话（`pi-<agentId>`），跨 cwd 的所有会话目录。 */
async function findSession(sessionId: string, sessionDir?: string) {
	const sessions = await SessionManager.listAll(sessionDir);
	return sessions.find((session) => session.id === sessionId);
}

/** 读会话文件的头与最后的状态变更；用于 resume 的 cwd / 名称 / 模型 / 思考级别。 */
export function readSessionFacts(path: string): SessionFacts | undefined {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}

	let facts: SessionFacts | undefined;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let entry: {
			type?: string;
			cwd?: string;
			name?: string;
			provider?: string;
			modelId?: string;
			thinkingLevel?: string;
		};
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}

		if (entry.type === "session") {
			facts = { cwd: String(entry.cwd ?? "") };
			continue;
		}
		if (!facts) continue;
		if (entry.type === "model_change") {
			facts.provider = entry.provider;
			facts.modelId = entry.modelId;
		} else if (entry.type === "thinking_level_change") {
			facts.thinking = entry.thinkingLevel;
		} else if (entry.type === "session_info") {
			facts.name = entry.name || undefined;
		}
	}
	return facts;
}

/** 把调用方给的经验模型引用解析成具体模型；解析不了返回 undefined。 */
function resolveModel(ctx: ExtensionContext, reference: string): { provider: string; id: string } | undefined {
	const models = ctx.modelRegistry.getAll();
	const wanted = reference.toLowerCase();
	const exact = models.filter(
		(model) => `${model.provider}/${model.id}`.toLowerCase() === wanted || model.id.toLowerCase() === wanted,
	);
	const named = exact.length > 0 ? exact : models.filter((model) => (model.name ?? "").toLowerCase() === wanted);
	if (named.length === 1) return { provider: named[0].provider, id: named[0].id };
	if (named.length > 1) return undefined;
	const fuzzy = models.filter(
		(model) =>
			model.id.toLowerCase().includes(wanted) || (model.name ?? "").toLowerCase().includes(wanted),
	);
	return fuzzy.length === 1 ? { provider: fuzzy[0].provider, id: fuzzy[0].id } : undefined;
}

/** core 错误码翻成人话。 */
function humanError(error: unknown, id?: string): string {
	if (error instanceof HcError) {
		switch (error.kind) {
			case "not_found":
				return id ? piHerdrAgentPrompt.results.errors.notRunning(id) : piHerdrAgentPrompt.results.errors.terminalNotFound();
			case "finished":
				return id ? piHerdrAgentPrompt.results.errors.agentExited(id) : piHerdrAgentPrompt.results.errors.terminalExited();
			case "blocked":
				return id ? piHerdrAgentPrompt.results.errors.agentBlocked(id) : piHerdrAgentPrompt.results.errors.terminalBlocked();
			case "status_mismatch":
				return id
					? piHerdrAgentPrompt.results.errors.agentStatusMismatch(id)
					: piHerdrAgentPrompt.results.errors.terminalStatusMismatch();
			case "name_taken":
				return piHerdrAgentPrompt.results.errors.nameTaken();
			case "spawn_failed":
				return piHerdrAgentPrompt.results.errors.spawnFailed(error.message);
			default:
				return piHerdrAgentPrompt.results.errors.coreError(error.kind, error.message);
		}
	}
	return errorMessage(error);
}

const fail = (message: string, action?: AgentToolDetails["action"], id?: string) => ({
	content: [{ type: "text" as const, text: `${ERROR_PREFIX}${message}` }],
	details: { action, id, error: message } as AgentToolDetails,
});

const ok = (text: string, details: AgentToolDetails) => ({
	content: [{ type: "text" as const, text }],
	details,
});
