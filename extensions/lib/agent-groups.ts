/**
 * pi-herdr-agent 群聊：协议数据结构、CAS 文档读写、历史截断与归档、模型消息格式化。
 *
 * 群数据存放在 hc core 文档里：
 * - `gr.<gid>` 群文档（成员表、近期消息、归档元信息、待触发 @、静默通知游标）
 * - `gr.index` 群索引（gid -> { name?, owner }，name 只供人工查看）
 * - `gp.<agentId>` 成员状态（每个群的未读游标与已注入的 rosterVersion）
 *
 * 本模块不碰 pi 扩展 API，也不发模型消息；扩展文件负责工具、事件与订阅。
 * 历史截断口径：按序列化字节上限从最旧端整条淘汰，绝不在单条消息中间截断；
 * 被淘汰的消息追加到归档日志（JSONL），保留窗口始终是更新的消息。
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { piHerdrAgentPrompt } from "../prompt/pi-herdr-agent.ts";
import { HcError, type HcClient } from "./hc.ts";
import { agentLabel } from "./tui/names.ts";

// ─── 常量 ───

export const GROUP_DOC_PREFIX = "gr.";
export const GROUP_INDEX_DOC = "gr.index";
export const MEMBER_STATE_PREFIX = "gp.";
export const GROUP_ID_PATTERN = /^g[0-9a-f]{5}$/;

/** 群聊历史保留上限，默认对齐 bash 工具：50 KiB。 */
export const DEFAULT_GROUP_HISTORY_MAX_BYTES = 50 * 1024;

/** hc 单文档硬上限（1 MiB）；留一点余量给文档其它字段。 */
export const GROUP_DOC_HARD_LIMIT = 1024 * 1024;

/** CAS 最大重试次数；与收件箱一致。 */
const CAS_ATTEMPTS = 32;

// ─── 类型 ───

export interface GroupMember {
	id: string;
	/** agent 名称（来自 hc 终端名或根显示名）；只作显示与 @name。 */
	name?: string;
	/** 群内身份/职责，一段自由文本。 */
	role?: string;
}

export interface GroupMessage {
	seq: number;
	from: string;
	name?: string;
	at: number;
	body: string;
	mentions: string[];
}

export interface PendingMention {
	seq: number;
	memberId: string;
}

export interface GroupArchive {
	path: string;
	/** 已归档的最大 seq。 */
	through: number;
	/** 已归档消息条数。 */
	count: number;
}

export type GroupChangeAction =
	| "created"
	| "member_added"
	| "member_removed"
	| "member_left"
	| "role_set"
	| "role_cleared"
	| "owner_set";

/** 群成员表/群主变更记录；`version` 为变更后的 rosterVersion，模型可见内容只使用 action/by/id/role/owner。 */
export interface GroupChange {
	version: number;
	at: number;
	action: GroupChangeAction;
	/** 触发变更的 agent id。 */
	by?: string;
	/** 被变更的成员 id。 */
	id?: string;
	/** TUI 展示用名称；不进入模型可见文案。 */
	name?: string;
	role?: string;
	/** created 时的群主 id。 */
	owner?: string;
}

export interface GroupDoc {
	id: string;
	/** 群名（仅人工查看；不进入模型可见文案）。 */
	name?: string;
	/** 群主（必须是成员）；空群（刚创建尚未加人）没有群主，第一个成员加入时自动成为群主。 */
	owner?: string;
	/** 建群 agent id（权限辅助；不进入模型可见文案）。 */
	createdBy?: string;
	createdAt: number;
	rosterVersion: number;
	members: GroupMember[];
	/** 变更日志（按 rosterVersion 递增，最多保留最近若干条）；用于合并管理信息并列出动作。 */
	changes: GroupChange[];
	head: number;
	messages: GroupMessage[];
	archive?: GroupArchive;
	pendingMentions: PendingMention[];
	ownerNotifiedSeq: number;
}

export interface GroupRegistryEntry {
	owner?: string;
	name?: string;
}

export interface GroupIndex {
	groups: Record<string, GroupRegistryEntry>;
}

export interface MemberGroupState {
	seenSeq: number;
	rosterVersion: number;
}

export interface AgentGroupState {
	groups: Record<string, MemberGroupState>;
}

export type GroupDocStore = Pick<HcClient, "docGet" | "docSet">;

/** 群消息被 @ 触发时注入模型的卡片详情（TUI 渲染用）。 */
export interface GroupChatDetails {
	groupId: string;
	/** 群名只给 TUI 展示，不进入模型可见文案。 */
	groupName?: string;
	/** 群主 id，供 TUI 在消息上标记 owner；不进入模型可见文案。 */
	owner?: string;
	/** 成员表，供 TUI 把 mention id 解析成 `name (id)`；不进入模型可见文案。 */
	members?: GroupMember[];
	/** 当前 agent 自己，供 TUI 判断谁 @ 了自己（`youId` 只用于 TUI）。 */
	you?: { id: string; name?: string };
	/** 合并进卡片的 idle 群通知（TUI 在卡片里多显示一条）。 */
	notice?: "idle";
	/** 这次卡片是什么触发的：@ 提及还是全员停止（TUI 头行标明来源）。 */
	source?: "mention" | "stopped";
	messages: GroupMessage[];
	truncated?: { count: number; path: string };
}

/** 管理信息注入的详情。 */
export interface GroupManagementDetails {
	groupId: string;
	groupName?: string;
	owner: string;
	you: { id: string; name?: string; role?: string };
	members: GroupMember[];
	changes: GroupChange[];
}

/** 群通知详情。 */
export interface GroupNoticeDetails {
	groupId: string;
	groupName?: string;
	kind: "removed" | "disbanded" | "idle";
}

export class GroupMessageTooLargeError extends Error {
	constructor() {
		super("group message too large");
		this.name = "GroupMessageTooLargeError";
	}
}

// ─── 文档名 / 清洗 ───

function docPart(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]/g, "-");
}

/** 群 id → 群文档名 `gr.<gid>`。 */
export function groupDocName(groupId: string): string {
	return `${GROUP_DOC_PREFIX}${docPart(groupId).slice(0, 32 - GROUP_DOC_PREFIX.length) || "unknown"}`;
}

/** agent id → 成员状态文档名 `gp.<agentId>`。 */
export function memberStateDocName(agentId: string): string {
	const cleaned = docPart(agentId).slice(0, 32 - MEMBER_STATE_PREFIX.length);
	return `${MEMBER_STATE_PREFIX}${cleaned || "unknown"}`;
}

/** 归档日志路径：`<agentDir>/pi-herdr-agent/groups/<gid>.log`。 */
export function groupArchivePath(agentDir: string, groupId: string): string {
	return join(agentDir, "pi-herdr-agent", "groups", `${docPart(groupId)}.log`);
}

/** 生成不冲突的群 id（`g` + 5 位十六进制）。 */
export function newGroupId(taken: ReadonlySet<string>): string | undefined {
	for (let attempt = 0; attempt < 32; attempt++) {
		const id = `g${randomBytes(3).toString("hex").slice(0, 5)}`;
		if (!taken.has(id)) return id;
	}
	return undefined;
}

// ─── 数据归一化 ───

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeMember(value: unknown): GroupMember | undefined {
	if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) return undefined;
	const member: GroupMember = { id: value.id.trim() };
	if (typeof value.name === "string" && value.name.trim()) member.name = value.name.trim();
	if (typeof value.role === "string" && value.role.trim()) member.role = value.role;
	return member;
}

function normalizeMessage(value: unknown): GroupMessage | undefined {
	if (!isRecord(value)) return undefined;
	if (
		typeof value.seq !== "number" ||
		!Number.isFinite(value.seq) ||
		typeof value.from !== "string" ||
		typeof value.body !== "string"
	) {
		return undefined;
	}
	const message: GroupMessage = {
		seq: Math.floor(value.seq),
		from: value.from,
		at: typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0,
		body: value.body,
		mentions: Array.isArray(value.mentions)
			? value.mentions.filter((entry): entry is string => typeof entry === "string")
			: [],
	};
	if (typeof value.name === "string" && value.name.trim()) message.name = value.name.trim();
	return message;
}

function normalizeMention(value: unknown): PendingMention | undefined {
	if (!isRecord(value)) return undefined;
	if (typeof value.seq !== "number" || typeof value.memberId !== "string") return undefined;
	return { seq: Math.floor(value.seq), memberId: value.memberId };
}

function normalizeChange(value: unknown): GroupChange | undefined {
	if (!isRecord(value)) return undefined;
	const actions: readonly string[] = [
		"created",
		"member_added",
		"member_removed",
		"member_left",
		"role_set",
		"role_cleared",
		"owner_set",
	];
	if (
		typeof value.version !== "number" ||
		!Number.isFinite(value.version) ||
		typeof value.action !== "string" ||
		!actions.includes(value.action)
	) {
		return undefined;
	}
	const change: GroupChange = {
		version: Math.max(0, Math.floor(value.version)),
		at: typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0,
		action: value.action as GroupChangeAction,
	};
	if (typeof value.by === "string" && value.by.trim()) change.by = value.by.trim();
	if (typeof value.id === "string" && value.id.trim()) change.id = value.id.trim();
	if (typeof value.name === "string" && value.name.trim()) change.name = value.name.trim();
	if (typeof value.role === "string" && value.role.trim()) change.role = value.role;
	if (typeof value.owner === "string" && value.owner.trim()) change.owner = value.owner.trim();
	return change;
}

function normalizeArchive(value: unknown): GroupArchive | undefined {
	if (!isRecord(value)) return undefined;
	if (
		typeof value.path !== "string" ||
		typeof value.through !== "number" ||
		typeof value.count !== "number"
	) {
		return undefined;
	}
	return { path: value.path, through: Math.floor(value.through), count: Math.floor(value.count) };
}

/** 文档值 → 群文档；结构不合法返回 undefined。 */
export function normalizeGroupDoc(value: unknown): GroupDoc | undefined {
	if (!isRecord(value) || typeof value.id !== "string") return undefined;
	const members = Array.isArray(value.members)
		? value.members.map(normalizeMember).filter((entry): entry is GroupMember => Boolean(entry))
		: [];
	const ownerCandidate = typeof value.owner === "string" ? value.owner : undefined;
	// 群主必须是成员；兼容旧文档：有成员但没写 owner 时默认第一个成员是群主。
	const owner = ownerCandidate && members.some((member) => member.id === ownerCandidate)
		? ownerCandidate
		: members[0]?.id;
	const messages = Array.isArray(value.messages)
		? value.messages.map(normalizeMessage).filter((entry): entry is GroupMessage => Boolean(entry))
		: [];
	const pendingMentions = Array.isArray(value.pendingMentions)
		? value.pendingMentions
				.map(normalizeMention)
				.filter((entry): entry is PendingMention => Boolean(entry))
		: [];
	const changes = Array.isArray(value.changes)
		? value.changes.map(normalizeChange).filter((entry): entry is GroupChange => Boolean(entry))
		: [];
	const doc: GroupDoc = {
		id: value.id,
		createdAt:
			typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : 0,
		rosterVersion:
			typeof value.rosterVersion === "number" && Number.isFinite(value.rosterVersion)
				? Math.max(0, Math.floor(value.rosterVersion))
				: 1,
		members,
		changes,
		head: typeof value.head === "number" && Number.isFinite(value.head) ? Math.max(0, Math.floor(value.head)) : 0,
		messages,
		pendingMentions,
		ownerNotifiedSeq:
			typeof value.ownerNotifiedSeq === "number" && Number.isFinite(value.ownerNotifiedSeq)
				? Math.max(0, Math.floor(value.ownerNotifiedSeq))
				: 0,
	};
	if (owner) doc.owner = owner;
	if (typeof value.createdBy === "string" && value.createdBy.trim()) doc.createdBy = value.createdBy.trim();
	if (typeof value.name === "string" && value.name.trim()) doc.name = value.name.trim();
	const archive = normalizeArchive(value.archive);
	if (archive) doc.archive = archive;
	return doc;
}

/** 索引值归一化：`{ groups: { [gid]: { owner, name? } } }`。 */
export function normalizeGroupIndex(value: unknown): GroupIndex {
	const result: GroupIndex = { groups: {} };
	if (!isRecord(value) || !isRecord(value.groups)) return result;
	for (const [gid, entry] of Object.entries(value.groups)) {
		if (!isRecord(entry)) continue;
		const clean: GroupRegistryEntry = {};
		if (typeof entry.owner === "string" && entry.owner.trim()) clean.owner = entry.owner;
		if (typeof entry.name === "string" && entry.name.trim()) clean.name = entry.name.trim();
		result.groups[gid] = clean;
	}
	return result;
}

/** 成员状态归一化。 */
export function normalizeAgentGroupState(value: unknown): AgentGroupState {
	const result: AgentGroupState = { groups: {} };
	if (!isRecord(value) || !isRecord(value.groups)) return result;
	for (const [gid, entry] of Object.entries(value.groups)) {
		if (!isRecord(entry)) continue;
		const seenSeq = typeof entry.seenSeq === "number" && Number.isFinite(entry.seenSeq) ? Math.max(0, Math.floor(entry.seenSeq)) : 0;
		const rosterVersion =
			typeof entry.rosterVersion === "number" && Number.isFinite(entry.rosterVersion)
				? Math.max(0, Math.floor(entry.rosterVersion))
				: 0;
		result.groups[gid] = { seenSeq, rosterVersion };
	}
	return result;
}

function cloneDoc(doc: GroupDoc): GroupDoc {
	return normalizeGroupDoc(structuredClone(doc)) ?? doc;
}

// ─── CAS 读写 ───

async function casUpdate<T>(
	read: () => Promise<{ value: T; version: number }>,
	write: (value: T, version: number) => Promise<void>,
	mutate: (value: T) => T | undefined,
): Promise<T | undefined> {
	for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
		const current = await read();
		const next = mutate(structuredClone(current.value));
		if (next === undefined) return undefined;
		try {
			await write(next, current.version);
			return next;
		} catch (error) {
			if (error instanceof HcError && error.kind === "conflict") continue;
			throw error;
		}
	}
	throw new HcError("conflict", "could not update group document");
}

/** 读取群文档；不存在 / 结构不合法返回 undefined。 */
export async function readGroup(
	store: GroupDocStore,
	groupId: string,
): Promise<{ group?: GroupDoc; version: number }> {
	const current = await store.docGet(groupDocName(groupId));
	const group = normalizeGroupDoc(current.value);
	return { group, version: current.version };
}

/** 新建群文档（仅当当前不存在时；冲突重试）。 */
export async function createGroupDoc(store: GroupDocStore, group: GroupDoc): Promise<void> {
	for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
		const current = await store.docGet(groupDocName(group.id));
		if (current.value !== null && normalizeGroupDoc(current.value)) {
			throw new HcError("name_taken", `group ${group.id} already exists`);
		}
		try {
			await store.docSet(groupDocName(group.id), group, current.version);
			return;
		} catch (error) {
			if (error instanceof HcError && error.kind === "conflict") continue;
			throw error;
		}
	}
	throw new HcError("conflict", `could not create group ${group.id}`);
}

/** CAS 更新群文档；mutate 返回 undefined 表示放弃。 */
export async function updateGroupDoc(
	store: GroupDocStore,
	groupId: string,
	mutate: (doc: GroupDoc) => GroupDoc | undefined,
): Promise<GroupDoc | undefined> {
	return casUpdate(
		async () => {
			const current = await readGroup(store, groupId);
			if (!current.group) {
				// 不存在的文档用 null 占位，mutate 永远不会被调用；直接返回 undefined。
				return { value: undefined as GroupDoc | undefined, version: current.version };
			}
			return { value: current.group, version: current.version };
		},
		async (value, version) => {
			if (value === undefined) return;
			await store.docSet(groupDocName(groupId), value, version);
		},
		(value) => (value === undefined ? undefined : mutate(value)),
	);
}

/** 删除群文档（写 null 保留版本墓碑）；返回是否真的删掉了（重复调用返回 false）。 */
export async function deleteGroupDoc(store: GroupDocStore, groupId: string): Promise<boolean> {
	for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
		const current = await store.docGet(groupDocName(groupId));
		if (current.value === null) return false;
		try {
			await store.docSet(groupDocName(groupId), null, current.version);
			return true;
		} catch (error) {
			if (error instanceof HcError && error.kind === "conflict") continue;
			throw error;
		}
	}
	throw new HcError("conflict", `could not delete group ${groupId}`);
}

/** 读取群索引。 */
export async function readGroupIndex(store: GroupDocStore): Promise<{ index: GroupIndex; version: number }> {
	const current = await store.docGet(GROUP_INDEX_DOC);
	return { index: normalizeGroupIndex(current.value), version: current.version };
}

/** CAS 更新群索引。 */
export async function updateGroupIndex(
	store: GroupDocStore,
	mutate: (index: GroupIndex) => GroupIndex | undefined,
): Promise<GroupIndex | undefined> {
	for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
		const current = await store.docGet(GROUP_INDEX_DOC);
		const index = normalizeGroupIndex(current.value);
		const next = mutate(structuredClone(index));
		if (next === undefined) return undefined;
		try {
			await store.docSet(GROUP_INDEX_DOC, next, current.version);
			return next;
		} catch (error) {
			if (error instanceof HcError && error.kind === "conflict") continue;
			throw error;
		}
	}
	throw new HcError("conflict", "could not update group index");
}

/** 读取成员状态文档。 */
export async function readAgentGroupState(
	store: GroupDocStore,
	agentId: string,
): Promise<{ state: AgentGroupState; version: number }> {
	const current = await store.docGet(memberStateDocName(agentId));
	return { state: normalizeAgentGroupState(current.value), version: current.version };
}

/** CAS 更新成员状态文档。 */
export async function updateAgentGroupState(
	store: GroupDocStore,
	agentId: string,
	mutate: (state: AgentGroupState) => AgentGroupState | undefined,
): Promise<AgentGroupState | undefined> {
	return casUpdate(
		async () => {
			const current = await store.docGet(memberStateDocName(agentId));
			return { value: normalizeAgentGroupState(current.value), version: current.version };
		},
		async (value, version) => {
			await store.docSet(memberStateDocName(agentId), value, version);
		},
		mutate,
	);
}

/** 设置/删除某成员在某个群里的状态条目。 */
export async function setMemberGroupState(
	store: GroupDocStore,
	agentId: string,
	groupId: string,
	state: MemberGroupState | undefined,
): Promise<void> {
	await updateAgentGroupState(store, agentId, (current) => {
		if (state === undefined) {
			if (!(groupId in current.groups)) return undefined;
			delete current.groups[groupId];
			return current;
		}
		current.groups[groupId] = state;
		return current;
	});
}

// ─── mentions ───

const MENTION_PATTERN = /@([A-Za-z0-9._-]{1,32})/g;

/**
 * 从消息正文解析 mentions：`@id` 或 `@name`，只认当前成员表中的成员，排除发送者自己。
 * 返回去重后的成员 id，保持首次出现顺序。
 */
export function parseGroupMentions(
	body: string,
	members: readonly GroupMember[],
	selfId: string,
): string[] {
	const byId = new Map<string, string>();
	const byName = new Map<string, string>();
	for (const member of members) {
		byId.set(member.id.toLowerCase(), member.id);
		if (member.name) byName.set(member.name.toLowerCase(), member.id);
	}
	const found: string[] = [];
	const seen = new Set<string>();
	for (const match of body.matchAll(MENTION_PATTERN)) {
		const token = match[1]!.toLowerCase();
		const id = byId.get(token) ?? byName.get(token);
		if (!id || id === selfId || seen.has(id)) continue;
		seen.add(id);
		found.push(id);
	}
	return found;
}

// ─── 历史截断与归档 ───

function serializedBytes(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * 保留最新消息：从最旧端整条移除，直到序列化字节数不超过 maxBytes。
 * 始终至少保留一条（单条超大消息独占窗口；文档总大小另行检查）。
 */
export function truncateGroupMessages(
	messages: readonly GroupMessage[],
	maxBytes: number,
): { kept: GroupMessage[]; evicted: GroupMessage[] } {
	const kept = [...messages];
	const evicted: GroupMessage[] = [];
	while (kept.length > 1 && serializedBytes(kept) > maxBytes) {
		evicted.push(kept.shift()!);
	}
	return { kept, evicted };
}

/** 读取归档日志（JSONL）里的全部消息。 */
export function readArchivedMessages(path: string): GroupMessage[] {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const messages: GroupMessage[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const message = normalizeMessage(JSON.parse(line));
			if (message) messages.push(message);
		} catch {
			// 单行损坏跳过。
		}
	}
	return messages;
}

/**
 * 追加归档消息（幂等）：按末尾已有 seq 过滤，CAS 重试不会重复写同一批旧消息。
 * 每条完整消息一行 JSONL，绝不拆消息。
 */
export function appendArchivedMessages(path: string, messages: readonly GroupMessage[]): void {
	if (messages.length === 0) return;
	const existing = readArchivedMessages(path);
	let lastSeq = existing.reduce((max, message) => Math.max(max, message.seq), 0);
	const lines: string[] = [];
	for (const message of messages) {
		if (message.seq <= lastSeq) continue;
		lines.push(JSON.stringify(message));
		lastSeq = message.seq;
	}
	if (lines.length === 0) return;
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

/** 删除归档文件（尽力而为）。 */
export function removeArchiveFile(path: string): void {
	try {
		if (existsSync(path)) unlinkSync(path);
	} catch {
		// 清理失败不影响群删除。
	}
}

/** 导出群完整历史（归档 + 保留窗口，按 seq 去重排序）为 Markdown 文档到临时目录；返回文件路径。 */
export function exportGroupHistory(options: {
	group: GroupDoc;
	tempDir: string;
	timestamp?: number;
}): string {
	const { group, tempDir } = options;
	const merged = new Map<number, GroupMessage>();
	const archivePath = group.archive?.path ?? groupArchivePath(tempDir, group.id);
	for (const message of readArchivedMessages(archivePath)) merged.set(message.seq, message);
	for (const message of group.messages) merged.set(message.seq, message);
	const ordered = [...merged.values()].sort((left, right) => left.seq - right.seq);
	const stamp = options.timestamp ?? Date.now();
	const nameById = new Map(group.members.map((member) => [member.id, member.name]));
	const ownerMember = group.members.find((member) => member.id === group.owner);
	const lines: string[] = [
		`# ${group.name ? `${group.name} · ` : ""}群聊记录（${group.id}）`,
		"",
		`- 群 id：\`${group.id}\``,
		`- 群主：${group.owner ? agentLabel(group.owner, ownerMember?.name) : "未指定"}`,
		`- 成员：${group.members.length} 人`,
		`- 消息：${group.head} 条（归档 ${group.archive?.count ?? 0} 条，保留 ${group.messages.length} 条）`,
		`- 导出时间：${new Date(stamp).toLocaleString()}`,
	];
	if (group.archive) {
		lines.push(`- 归档文件：\`${group.archive.path}\`（through ${group.archive.through}）`);
	}
	lines.push("", "---", "");
	if (ordered.length === 0) {
		lines.push("（暂无消息）");
	}
	for (const message of ordered) {
		const sender = `${agentLabel(message.from, message.name)}${message.from === group.owner ? " · owner" : ""}`;
		const targets =
			message.mentions.length > 0
				? message.mentions.map((id) => `@${agentLabel(id, nameById.get(id))}`).join(", ")
				: "无提及";
		lines.push(`### #${message.seq} · ${sender} → ${targets}`, "");
		lines.push(`*${new Date(message.at).toISOString()}*`, "");
		if (message.body) {
			for (const bodyLine of message.body.split("\n")) lines.push(`> ${bodyLine}`);
		} else {
			lines.push(">");
		}
		lines.push("");
	}
	const path = join(tempDir, `pi-herdr-agent-${group.id}-${stamp}.md`);
	mkdirSync(tempDir, { recursive: true });
	writeFileSync(path, `${lines.join("\n").trimEnd()}\n`, "utf8");
	return path;
}

// ─── 追加群消息 ───

export interface AppendGroupMessageInput {
	from: string;
	name?: string;
	body: string;
	mentions: string[];
	now: number;
	maxBytes: number;
	archivePath: string;
	/** 归档写入的幂等落盘（测试可替换）；默认 appendArchivedMessages。 */
	writeArchive?: (path: string, messages: readonly GroupMessage[]) => void;
}

/**
 * 追加一条群消息：分配 seq、按整条淘汰旧消息、写归档、更新 pendingMentions，一次 CAS 落盘。
 * 冲突重试时重新计算；归档写入按 seq 幂等。
 */
export async function appendGroupMessage(
	store: GroupDocStore,
	groupId: string,
	input: AppendGroupMessageInput,
): Promise<{ group: GroupDoc; message: GroupMessage }> {
	const writeArchive = input.writeArchive ?? appendArchivedMessages;
	for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
		const current = await readGroup(store, groupId);
		if (!current.group) throw new HcError("not_found", `no group with id '${groupId}'`);
		const doc = cloneDoc(current.group);
		const seq = doc.head + 1;
		const message: GroupMessage = {
			seq,
			from: input.from,
			at: input.now,
			body: input.body,
			mentions: [...new Set(input.mentions)],
		};
		if (input.name) message.name = input.name;

		const nextMessages = [...doc.messages, message];
		const { kept, evicted } = truncateGroupMessages(nextMessages, input.maxBytes);
		doc.messages = kept;
		doc.head = seq;
		for (const memberId of message.mentions) {
			if (memberId === input.from) continue;
			doc.pendingMentions.push({ seq, memberId });
		}
		if (evicted.length > 0) {
			doc.archive = {
				path: input.archivePath,
				through: evicted[evicted.length - 1]!.seq,
				count: (doc.archive?.count ?? 0) + evicted.length,
			};
		} else if (!doc.archive) {
			// 没有归档时不写字段。
		}

		// 群文档硬上限检查：写坏文档不如直接报错。
		if (serializedBytes(doc) > GROUP_DOC_HARD_LIMIT - 512) {
			throw new GroupMessageTooLargeError();
		}

		// 先归档再 CAS：CAS 冲突时按 seq 幂等，不会丢旧消息。
		if (evicted.length > 0) writeArchive(input.archivePath, evicted);

		try {
			await store.docSet(groupDocName(groupId), doc, current.version);
			return { group: doc, message };
		} catch (error) {
			if (error instanceof HcError && error.kind === "conflict") continue;
			throw error;
		}
	}
	throw new HcError("conflict", `could not append a message to group ${groupId}`);
}

/** 清除某成员已消费的待触发 @（seq <= throughSeq）。 */
export async function clearPendingMentions(
	store: GroupDocStore,
	groupId: string,
	memberId: string,
	throughSeq: number,
): Promise<GroupDoc | undefined> {
	return updateGroupDoc(store, groupId, (doc) => {
		const next = doc.pendingMentions.filter(
			(entry) => !(entry.memberId === memberId && entry.seq <= throughSeq),
		);
		if (next.length === doc.pendingMentions.length) return undefined;
		doc.pendingMentions = next;
		return doc;
	});
}

// ─── 模型可见内容 ───

/**
 * 构造被 @ 触发时注入的未读增量卡片：只取 seq > seenSeq 的群消息（过滤自己）；
 * 若游标落在归档范围之前，附带截断条数和归档路径。返回下一次游标（group.head）。
 */
export function buildGroupChat(
	group: GroupDoc,
	seenSeq: number,
	selfId: string,
	options: { notice?: "idle"; source?: "mention" | "stopped" } = {},
): {
	content: string;
	details: GroupChatDetails;
	unread: GroupMessage[];
	nextSeen: number;
} {
	const unread = group.messages.filter((message) => message.seq > seenSeq && message.from !== selfId);
	const omitted = group.archive && seenSeq < group.archive.through ? group.archive.through - seenSeq : 0;
	const truncated =
		omitted > 0 && group.archive ? { count: omitted, path: group.archive.path } : undefined;
	const content = piHerdrAgentPrompt.messages.groupChat(group.id, unread, {
		...(truncated ? { truncatedCount: truncated.count, truncatedPath: truncated.path } : {}),
		...(options.notice ? { notice: options.notice } : {}),
	});
	const self = group.members.find((member) => member.id === selfId);
	return {
		content,
		details: {
			groupId: group.id,
			...(group.name ? { groupName: group.name } : {}),
			...(group.owner ? { owner: group.owner } : {}),
			members: group.members.map((member) => ({ ...member })),
			you: { id: selfId, ...(self?.name ? { name: self.name } : {}) },
			...(options.notice ? { notice: options.notice } : {}),
			...(options.source ? { source: options.source } : {}),
			messages: unread,
			...(truncated ? { truncated } : {}),
		},
		unread,
		nextSeen: Math.max(seenSeq, group.head),
	};
}

/** 构造管理信息卡片：完整成员表 + 每个成员完整 role + 自 `sinceVersion` 以来的全部变更。 */
export function buildGroupManagement(
	group: GroupDoc,
	selfId: string,
	sinceVersion = 0,
): { content: string; details: GroupManagementDetails } | undefined {
	const self = group.members.find((member) => member.id === selfId);
	if (!self || !group.owner) return undefined;
	const members = group.members.map((member) => ({ ...member }));
	const changes = group.changes
		.filter((change) => change.version > sinceVersion && change.version <= group.rosterVersion)
		.map((change) => ({ ...change }));
	const content = piHerdrAgentPrompt.messages.groupManagement(
		group.id,
		group.owner,
		{ id: self.id, ...(self.role ? { role: self.role } : {}) },
		members.map((member) => ({
			id: member.id,
			...(member.role ? { role: member.role } : {}),
		})),
		changes,
	);
	return {
		content,
		details: {
			groupId: group.id,
			...(group.name ? { groupName: group.name } : {}),
			owner: group.owner,
			you: { id: self.id, ...(self.name ? { name: self.name } : {}), ...(self.role ? { role: self.role } : {}) },
			members,
			changes,
		},
	};
}

/** 构造群通知卡片。 */
export function buildGroupNotice(
	groupId: string,
	kind: "removed" | "disbanded" | "idle",
	groupName?: string,
): { content: string; details: GroupNoticeDetails } {
	return {
		content: piHerdrAgentPrompt.messages.groupNotice(groupId, kind),
		details: { groupId, ...(groupName ? { groupName } : {}), kind },
	};
}

/** 群消息发送给模型前的格式化：纯文本展示给群主查询用（`group_ops show`）。 */
export function formatGroupShow(group: GroupDoc): string {
	const lines = [
		piHerdrAgentPrompt.results.groupShowHead(group.id),
		piHerdrAgentPrompt.results.groupShowOwner(group.owner ?? "none"),
		piHerdrAgentPrompt.results.groupShowMessages(group.head),
		group.archive
			? piHerdrAgentPrompt.results.groupShowArchive(group.archive.count, group.archive.path)
			: piHerdrAgentPrompt.results.groupShowArchiveNone(),
		piHerdrAgentPrompt.results.groupShowMembersHead(),
	];
	for (const member of group.members) {
		lines.push(piHerdrAgentPrompt.results.groupShowMember(member.id, member.role));
	}
	return lines.join("\n");
}
