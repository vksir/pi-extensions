/**
 * agent 之间的消息格式（纯函数，无 I/O，便于测试）。
 *
 * 消息写进对方在 hc 上的 `am.<id>` 文档收件箱，JSON 文本原样保存，不套运输层。
 *
 *   <agent_message from="a7k2" name="reviewer" type="ask">
 *     <content>
 *       正文
 *     </content>
 *     <note>
 *       Your output is not returned automatically. Use agent_ops send with type="reply" to reply.
 *     </note>
 *   </agent_message>
 *
 * type：ask（要回）/ send（不用回）/ reply（回信）/ notice（扩展通知）。`<note>` 只在 ask 带。
 * 正文统一缩进 4 格，解析时剥回；首尾由扩展生成，模型只写 content。
 *
 * 发送方地址就是 `from`：寻址一律用 id，发送时用 id 计算收件箱文档名。
 */

import { piHerdrAgentPrompt } from "../prompt/pi-herdr-agent.ts";

/** 消息类型：要回、不用回、回信、扩展通知。 */
export type AgentMessageType = "ask" | "send" | "reply" | "notice";

/** 解析出来的信封。 */
export interface AgentEnvelope {
	/** 发送方的 agent id。 */
	from: string;
	/** 发送方的显示名（可缺省）。 */
	name?: string;
	/** ask / send / reply / notice。 */
	type: AgentMessageType;
	/** `<content>` 里的正文，缩进已剥掉。 */
	body: string;
}

export interface AgentEnvelopeInput {
	from: string;
	name?: string;
	/** 缺省按 ask 处理。 */
	type?: AgentMessageType;
	body: string;
}

const HEADER_PATTERN =
	/^<agent_message\s+from="([^"]+)"(?:\s+name="([^"]*)")?\s+type="(ask|send|reply|notice)">[ \t]*\r?\n?/;
const CONTENT_OPEN = "<content>";
const CONTENT_CLOSE = "</content>";
/** 正文缩进：格式化时加、解析时剥。 */
const INDENT = "    ";

/** 引号与尖括号会破坏属性；id/name 都来自受控取值，这里只做防御性清理。 */
function clean(value: string): string {
	return value.replace(/["<>\r\n]/g, "");
}

/** 每行非空加 4 格缩进；空行保持空行。 */
function indentBody(body: string): string {
	return body
		.split("\n")
		.map((line) => (line ? `${INDENT}${line}` : line))
		.join("\n");
}

/** 剥掉 `</content>` 两侧的换行与 4 格缩进。 */
function dedentBody(raw: string): string {
	const body = raw
		.replace(/^\r?\n/, "")
		.replace(/\r?\n[ \t]*$/, "")
		.split("\n")
		.map((line) => line.replace(/^ {4}/, ""))
		.join("\n");
	return body.trim() ? body : "";
}

/** 拼一条完整消息：根元素 + content（+ ask 的 note）。 */
export function formatAgentEnvelope(envelope: AgentEnvelopeInput): string {
	const type = envelope.type ?? "ask";
	const name = envelope.name ? ` name="${clean(envelope.name)}"` : "";
	const lines = [`<agent_message from="${clean(envelope.from)}"${name} type="${type}">`, `  ${CONTENT_OPEN}`];
	if (envelope.body) lines.push(indentBody(envelope.body));
	lines.push(`  ${CONTENT_CLOSE}`);
	if (type === "ask") {
		lines.push("  <note>", `${INDENT}${piHerdrAgentPrompt.protocol.note}`, "  </note>");
	}
	lines.push("</agent_message>");
	return lines.join("\n");
}

/** 解析消息；不是信封返回 undefined。 */
export function parseAgentEnvelope(text: string): AgentEnvelope | undefined {
	const header = HEADER_PATTERN.exec(text);
	if (!header) return undefined;

	const rest = text.slice(header[0].length);
	const open = rest.indexOf(CONTENT_OPEN);
	const close = rest.indexOf(CONTENT_CLOSE, open + CONTENT_OPEN.length);
	if (open < 0 || close < 0) return undefined;

	return {
		from: header[1],
		name: header[2] || undefined,
		type: header[3] as AgentMessageType,
		body: dedentBody(rest.slice(open + CONTENT_OPEN.length, close)),
	};
}

/** 收件箱条目：普通 agent 消息，或扩展内部的群聊控制条目。 */
export type InboxEntry =
	| { kind: "envelope"; raw: string; envelope: AgentEnvelope }
	| { kind: "group_trigger"; group: string; seq: number }
	| { kind: "group_sync"; group: string }
	| { kind: "group_notice"; group: string; noticeKind: GroupNoticeKind };

/** 群通知种类：被移除、群解散、全员停止且无人被 @。 */
export type GroupNoticeKind = "removed" | "disbanded" | "idle";

const GROUP_TRIGGER_PATTERN = /^<group_trigger\s+group="([^"]+)"\s+seq="(\d+)"\s*\/>$/;
const GROUP_SYNC_PATTERN = /^<group_sync\s+group="([^"]+)"\s*\/>$/;
const GROUP_NOTICE_PATTERN = /^<group_notice_signal\s+group="([^"]+)"\s+kind="(removed|disbanded|idle)"\s*\/>$/;

/** 内部：通知目标成员有未读的 @ 触发。 */
export function formatGroupTrigger(group: string, seq: number): string {
	return `<group_trigger group="${clean(group)}" seq="${seq}"/>`;
}

/** 内部：通知目标成员管理信息有变化，需重新注入最新成员表。 */
export function formatGroupSync(group: string): string {
	return `<group_sync group="${clean(group)}"/>`;
}

/** 内部：发给成员/群主的群通知信号。 */
export function formatGroupNoticeSignal(group: string, noticeKind: GroupNoticeKind): string {
	return `<group_notice_signal group="${clean(group)}" kind="${noticeKind}"/>`;
}

/** 解析收件箱条目：普通 agent 信封或群聊内部条目；都不是返回 undefined。 */
export function parseInboxEntry(text: string): InboxEntry | undefined {
	const trimmed = text.trim();
	const envelope = parseAgentEnvelope(trimmed);
	if (envelope) return { kind: "envelope", raw: trimmed, envelope };

	const trigger = GROUP_TRIGGER_PATTERN.exec(trimmed);
	if (trigger) return { kind: "group_trigger", group: trigger[1]!, seq: Number(trigger[2]) };

	const sync = GROUP_SYNC_PATTERN.exec(trimmed);
	if (sync) return { kind: "group_sync", group: sync[1]! };

	const notice = GROUP_NOTICE_PATTERN.exec(trimmed);
	if (notice) {
		return {
			kind: "group_notice",
			group: notice[1]!,
			noticeKind: notice[2] as GroupNoticeKind,
		};
	}
	return undefined;
}

/** hc 终端名规则：1–32 位 `[a-z0-9._-]`。 */
export const AGENT_NAME_PATTERN = /^[a-z0-9._-]{1,32}$/;

/** 合法返回 undefined，否则返回给模型看的英文说明。 */
export function validateAgentName(name: string): string | undefined {
	if (AGENT_NAME_PATTERN.test(name)) return undefined;
	return "name must be 1-32 characters of a-z, 0-9, '.', '_' or '-' (herdr-core terminal name rule)";
}
