/**
 * pi-herdr-agent 的模型可见文案。
 *
 * 呈现场景见每条注释。规则见 ./README.md，改动前的审核流程见 docs/prompt-review.md。
 * 本文件不 import 任何扩展代码：只收已格式化的原始值。
 *
 * 去重口径：
 * - 动作的语义在工具描述里，`action` 只列可选值。
 * - 回信到达方式只在守则里说一次：完成时自动作为消息回来。`<note>` 只负责提醒接收方显式 reply。
 * - 「不等待、不睡、不轮询」只在守则里，守则挂 `agent_ops`（最深一层没有 `agent` 工具）。
 * - 可见范围不进文案：模型看不到的 agent，本来就不会出现在它的参数里。
 */

/** 错误结果的统一前缀。 */
export const ERROR_PREFIX = "Error: ";

/** 属性值清理：引号与尖括号会破坏属性，换行压掉。 */
function attr(value: string): string {
	return value.replace(/["<>\r\n]/g, "");
}

/** 每行非空正文缩进；空行保持空行。 */
function indent(text: string, spaces = 4): string[] {
	const prefix = " ".repeat(spaces);
	return text.split("\n").map((line) => (line ? `${prefix}${line}` : line));
}

/** 单个成员元素；role 为空时自闭合。模型可见内容只保留 id 与 role，不带 agent 名称。 */
function memberElement(
	indentSpaces: number,
	tag: "you" | "member",
	member: { id: string; role?: string },
): string[] {
	const pad = " ".repeat(indentSpaces);
	const open = `${pad}<${tag} id="${attr(member.id)}"`;
	if (!member.role) return [`${open}/>`];
	return [open, ...indent(member.role, indentSpaces + 2), `${pad}</${tag}>`];
}

interface GroupChangeView {
	action: string;
	by?: string;
	id?: string;
	role?: string;
	owner?: string;
}

/** 单条管理变更；带 role 的 action 把完整 role 原文放在元素正文里。 */
function changeElement(change: GroupChangeView): string[] {
	const attrs = [`action="${attr(change.action)}"`];
	if (change.by) attrs.push(`by="${attr(change.by)}"`);
	if (change.id) attrs.push(`id="${attr(change.id)}"`);
	if (change.owner) attrs.push(`owner="${attr(change.owner)}"`);
	const open = `    <change ${attrs.join(" ")}`;
	if (!change.role) return [`${open}/>`];
	return [open + ">", ...indent(change.role, 6), "    </change>"];
}

const GROUP_NOTICE_BODY = {
	removed: "You were removed from this group.",
	disbanded: "The group owner stopped and the group was deleted.",
	idle: "All group members have stopped. No member is mentioned.",
} as const;

export const piHerdrAgentPrompt = {
	// ─── 常驻·工具声明（每次请求随参数 schema 序列化） ───

	declarations: {
		agent: {
			// 常驻·工具声明。参数规则只在参数描述里，这里不再复述。
			description: "Start a sub-agent in its own terminal. It runs a separate pi session.",
			parameters: {
				prompt: "The task for the sub-agent.",
				name: "Sidebar name: 1-32 chars of a-z, 0-9, '.', '_' or '-', unique among running agents. Defaults to the agent id.",
				model: "Model as provider/id or a fuzzy name. Defaults to your current model.",
				thinking: "Thinking level. Defaults to yours.",
				resume:
					"Agent id whose exited session to continue instead of starting a new one. Model and thinking must match the session. A destroyed agent can be resumed by its id.",
				destroy_time:
					"Seconds of idleness before the agent process is destroyed. Default 180. 0 never destroys it.",
			},
		},
		agentOps: {
			// 常驻·工具声明。三个动作的语义都写在这里。
			description:
				"The list action returns the running agents. " +
				"The send action sends a message to an agent or a group. " +
				"The kill action ends one of your own descendants.",
			parameters: {
				action: "One of: list, send, kill.",
				id: "Agent id or group id. Required for every action except list.",
				message: "Message for send.",
				type: "Message kind for an agent: ask when you need an answer, send for a message that needs no reply, reply for an answer. Defaults to ask. Ignored for a group.",
			},
		},
		groupOps: {
			// 常驻·工具声明。群聊管理工具；群名只供人工查看，不进入模型文案。
			description:
				"Create and manage group chats. create starts a group, joining the creator as owner by default. " +
				"join, owner, and members set the roster. " +
				"add, remove, and role change members. owner sets the group owner. " +
				"send posts a message. list and show query groups. " +
				"delete removes a group. Only the group owner or creator can change members. Only members can send.",
			parameters: {
				action: "One of: create, add, remove, role, owner, send, list, show, delete.",
				group: "Group id. Required for add, remove, role, owner, send, show, and delete.",
				name: "Group name for create (display only). For add without id, the new agent's name must be 1-32 chars of a-z, 0-9, '.', '_' or '-', unique among running agents. Defaults to the agent id.",
				id: "Agent id for add, remove, role, and owner.",
				role: "A member's role on add and role. Free text. Omit on role to clear it.",
				join: "Whether the creator joins on create. Defaults to true.",
				owner: "Agent id to make owner on create. Must be a member.",
				members: "Agent ids to add on create. Each must be running.",
				message: "Message for send.",
				mentions: "Member ids to mention on send.",
				model: "Model as provider/id or a fuzzy name for an agent started by add. Defaults to your current model.",
				thinking: "Thinking level for an agent started by add. Defaults to yours.",
				destroy_time:
					"Seconds of idleness before an agent started by add is destroyed. Default 180. 0 never destroys it.",
			},
		},
	},

	// ─── 消息协议（首尾由扩展生成，模型只写 content） ───

	protocol: {
		/** ask 消息里的 `<note>`：告诉接收方输出不会自动回传。 */
		note: 'Your output is not returned automatically. Use agent_ops send with type="reply" to reply.',
	},

	// ─── 每次投递·扩展自己发的通知（模型可见） ───

	notices: {
		/** 消息发出去后，目标整个子树都退出了，一直没有回信。 */
		exitedWithoutReply: () => "It exited without replying.",
		/** 目标停止工作（idle / done）了，再没回信。cron 唤醒的目标会自己再开一轮，别当成故障。 */
		stoppedWithoutReply: () => "It stopped without replying.",
		/** 目标卡在弹窗上：它自己动不了，除非有人回答那个弹窗。 */
		blockedWithoutReply: (kind: string) => `It is blocked (${kind}) and has not replied.`,
		/** 目标以错误收场（例如 413）：附错误首行。 */
		failedWithoutReply: (message: string) => `It hit an error: ${message} and has not replied.`,
		/** 收件方收工时仍未回 ask：由扩展代发给提问方（模型不可发 notice）。 */
		selfStoppedWithoutReply: () => "I stopped without replying.",
	},

	// ─── 每次投递·收工前催回信（模型可见） ───

	reminders: {
		/**
		 * `agent_before_settle` 里追加：还有 ask 没回时逼模型再跑一轮。
		 * 只列发送方；原消息已经在上下文里，不复述正文。
		 */
		outstandingReplies: (senders: readonly string[]) =>
			`You still owe a reply to ${senders.join(", ")}. Use agent_ops send with type="reply" now.`,
	},

	// ─── 常驻·系统提示词 ───

	system: {
		snippets: {
			agent: "Start a sub-agent that reports back by message",
			// 动作名与 action 的枚举值逐字一致，避免模型在两套词之间做映射。
			agentOps: "List, message, or kill sub-agents",
			groupOps: "Create and manage group chats",
		},
		/**
		 * 常驻·系统提示词：Guidelines 段的规则。挂在 `agent_ops` 上——它全深度都有，
		 * 而 `agent` 在树深上限那一层不会注册。
		 */
		guidelines: {
			agentOps:
				"Never sleep, poll, or wait for an agent you started or messaged. " +
				"Its reply arrives automatically as a message when it finishes.",
			groupOps:
				"To start a group chat: call group_ops create, then group_ops add for each member. " +
				"Pass id to add an existing agent, or omit id to start a new idle agent. " +
				"When speaking to other members, always pass their ids in mentions: only mentioned members are woken and receive the unread group history. " +
				"The owner also receives unread member messages with a notice after everyone stops.",
		},
	},

	// ─── 每次调用·工具返回 ───

	results: {
		/** 每次调用。`agent` 启动成功。 */
		startedAgent: (id: string, name: string) => `Started agent ${id} as '${name}'.`,

		/** 每次调用。`agent` resume 成功。 */
		resumedAgent: (id: string, name: string) => `Resumed agent ${id} as '${name}'.`,

		/** 每次调用。`agent_ops list` 没有 agent。 */
		listEmpty: () => "No agents are running.",

		/** 每次调用。`agent_ops send` 投递成功。 */
		sent: (id: string, name: string) => `Sent to ${id} (${name}).`,

		/** 每次调用。`agent_ops send` / `group_ops send` 发往群聊成功；triggered 为被触发的成员 id。 */
		sentGroup: (id: string, triggered: readonly string[]) =>
			triggered.length > 0
				? `Sent to group ${id}. Triggered ${triggered.join(", ")}.`
				: `Sent to group ${id}. Triggered none.`,

		/** 每次调用。`agent_ops kill` 成功。 */
		killed: (id: string) => `Killed agent ${id}.`,

		/** 每次调用。`group_ops create` 成功。 */
		groupCreated: (id: string) => `Created group ${id}.`,

		/** 每次调用。`group_ops add` 成功。 */
		groupAdded: (id: string, group: string) => `Added ${id} to group ${group}.`,

		/** 每次调用。`group_ops add` 加入空群的第一个成员：自动成为群主，必须明确告知。 */
		groupAddedOwner: (id: string, group: string) =>
			`Added ${id} to group ${group}. ${id} is now the group owner.`,

		/** 每次调用。`group_ops remove` 成功。 */
		groupRemoved: (id: string, group: string) => `Removed ${id} from group ${group}.`,

		/** 每次调用。`group_ops role` 设置 role 成功。 */
		groupRoleSet: (id: string, group: string) => `Set role for ${id} in group ${group}.`,

		/** 每次调用。`group_ops role` 清空 role 成功。 */
		groupRoleCleared: (id: string, group: string) => `Cleared role for ${id} in group ${group}.`,

		/** 每次调用。`group_ops owner` 指定群主成功。 */
		groupOwnerSet: (group: string, id: string) => `Set owner of group ${group} to ${id}.`,

		/** 每次调用。`group_ops delete` 成功。 */
		groupDeleted: (group: string) => `Deleted group ${group}.`,

		/** 每次调用。`group_ops list` 没有群。 */
		groupListEmpty: () => "No groups.",

		/** 每次调用。`group_ops list` 的行；表格型文本，允许 `·` 与 `—`。 */
		groupListRow: (id: string, owner: string, members: number, head: number) =>
			`${id} — owner ${owner} · ${members} ${members === 1 ? "member" : "members"} · ${head} ${head === 1 ? "message" : "messages"}`,

		/** 每次调用。`group_ops show` 的头行。 */
		groupShowHead: (id: string) => `group ${id}`,

		/** 每次调用。`group_ops show` 的 owner 行。 */
		groupShowOwner: (owner: string) => `owner: ${owner}`,

		/** 每次调用。`group_ops show` 的消息计数行。 */
		groupShowMessages: (head: number) => `messages: ${head}`,

		/** 每次调用。`group_ops show` 的归档行。 */
		groupShowArchive: (count: number, path: string) => `archive: ${count} messages at ${path}`,

		/** 每次调用。`group_ops show` 没有归档。 */
		groupShowArchiveNone: () => "archive: none",

		/** 每次调用。`group_ops show` 的成员列表标题行。 */
		groupShowMembersHead: () => "members:",

		/** 每次调用。`group_ops show` 的成员行。 */
		groupShowMember: (id: string, role?: string) => (role ? `- ${id}: ${role}` : `- ${id}`),

		errors: {
			/** 每次调用。`agent` 缺少 prompt。 */
			promptRequired: () => "prompt is required.",
			/** 每次调用。 */
			idRequired: (action: string) => `id is required for ${action}.`,
			/** 每次调用。 */
			messageRequired: (action: string) => `message is required for ${action}.`,
			/** 每次调用。 */
			notRunning: (id: string) => `agent '${id}' is not running.`,
			/** 每次调用。 */
			notDescendant: (id: string) => `agent '${id}' is not your descendant; only your own subtree can be killed.`,
			/** 每次调用。 */
			cannotActOnSelf: (action: string) => `an agent cannot ${action} itself.`,
			/** 每次调用。 */
			noId: () => "could not allocate an unused agent id.",
			/** 每次调用。`group_ops create` 无法分配未使用的群 id。 */
			noGroupId: () => "could not allocate an unused group id.",
			/** 每次调用。 */
			invalidName: (name: string, reason: string) => `invalid name '${name}': ${reason}`,
			/** 每次调用。 */
			stillRunning: (id: string) => `agent '${id}' is still running; use agent_ops send.`,
			/** 每次调用。 */
			noSession: (id: string) => `no session for agent '${id}'.`,
			/** 每次调用。 */
			noSessionCwd: (id: string) => `session for agent '${id}' has no working directory.`,
			/** 每次调用。`agent` resume 时带了 cwd：会话与本目录绑定，换目录会开出空会话。 */
			cwdOnResume: (id: string) => `cannot resume agent '${id}' into a different working directory.`,
			/** 每次调用。 */
			unknownModel: (model: string) => `unknown model '${model}'. Pass provider/id.`,
			/** 每次调用。 */
			resumeModelMismatch: (id: string, provider: string, model: string) =>
				`agent '${id}' runs ${provider}/${model}; resume cannot switch models.`,
			/** 每次调用。 */
			resumeThinkingMissing: (id: string) =>
				`agent '${id}' has no recorded thinking level; resume cannot verify it.`,
			/** 每次调用。 */
			resumeThinkingMismatch: (id: string, thinking: string) =>
				`agent '${id}' uses thinking '${thinking}'; resume cannot switch thinking levels.`,
			/** 每次调用。herdr-core 的错误码翻成的模型可读消息。 */
			terminalNotFound: () => "terminal not found.",
			terminalExited: () => "terminal has exited.",
			terminalBlocked: () => "terminal is blocked on a dialog.",
			terminalStatusMismatch: () => "status mismatch.",
			agentExited: (id: string) => `agent '${id}' has exited.`,
			agentBlocked: (id: string) => `agent '${id}' is blocked on a dialog; answer it in its terminal first.`,
			agentStatusMismatch: (id: string) => `agent '${id}' changed state; the action needs the documented state.`,
			nameTaken: () => "name is already used by a running agent.",
			spawnFailed: (message: string) => `could not start pi in a new terminal: ${message}`,
			coreError: (kind: string, message: string) => `herdr-core ${kind}: ${message}`,
			/** 每次调用。`group_ops` 缺 group 参数。 */
			groupRequired: (action: string) => `group is required for ${action}.`,
			/** 每次调用。群 id 不存在。 */
			unknownGroup: (id: string) => `no group with id '${id}'.`,
			/** 每次调用。不是群主也不是建群者。 */
			notOwner: (group: string) => `you are not the owner or creator of group '${group}'.`,
			/** 每次调用。不是群成员。 */
			notMember: (group: string) => `you are not a member of group '${group}'.`,
			/** 每次调用。目标 agent 不是群成员。 */
			memberNotFound: (group: string, id: string) =>
				`agent '${id}' is not a member of group '${group}'.`,
			/** 每次调用。目标 agent 已经是群成员。 */
			alreadyMember: (group: string, id: string) =>
				`agent '${id}' is already a member of group '${group}'.`,
			/** 每次调用。不能移除群主。 */
			removeOwner: (group: string) => `the owner cannot be removed from group '${group}'.`,
			/** 每次调用。单条群消息超过 hc 文档 1 MiB 硬上限。 */
			groupMessageTooLarge: (group: string) => `message is too large for group '${group}'.`,
			/** 每次调用。`group_ops create` 指定的 owner 不在初始成员表中。 */
			ownerNotMember: (id: string) => `owner '${id}' must be a member of the group.`,
			/** 每次调用。`group_ops add` 同时传了已有 agent id 与创建新 agent 的参数。 */
			spawnWithId: () => "id cannot be combined with name, model, thinking, cwd, or destroy_time.",
		},
	},

	// ─── 每次投递·群聊模型可见内容（英文，群名与群主展示信息不进入这里） ───

	messages: {
		/**
		 * 被 @ 触发时注入的未读增量卡片；body 为模型上下文里的 XML。
		 * 旧消息只给截断提示和归档路径，管理信息另走 `groupManagement`。
		 */
		groupChat: (
			groupId: string,
			items: readonly { seq: number; from: string; name?: string; body: string }[],
			options: { truncatedCount?: number; truncatedPath?: string; notice?: "idle" } = {},
		): string => {
			const lines = [`<group_messages group="${attr(groupId)}">`];
			if (options.truncatedCount && options.truncatedCount > 0 && options.truncatedPath) {
				lines.push(
					`  <truncated count="${options.truncatedCount}" path="${attr(options.truncatedPath)}"/>`,
				);
			}
			for (const item of items) {
				lines.push(`  <group_message seq="${item.seq}" from="${attr(item.from)}">`);
				if (item.body) lines.push(...indent(item.body, 4));
				lines.push("  </group_message>");
			}
			if (options.notice) {
				lines.push(`  <group_notice kind="${options.notice}">`);
				lines.push(`    ${GROUP_NOTICE_BODY[options.notice]}`);
				lines.push("  </group_notice>");
			}
			lines.push("  <note>");
			lines.push(`    Reply with group_ops send using group="${attr(groupId)}".`);
			lines.push("  </note>");
			lines.push("</group_messages>");
			return lines.join("\n");
		},

		/**
		 * 管理信息卡片：完整成员表和每个成员的 role 原文直接注入，不截断。
		 * changes 为上次管理信息版本之后的全部变更（已合并），放在成员表前。
		 */
		groupManagement: (
			groupId: string,
			owner: string,
			you: { id: string; role?: string },
			members: readonly { id: string; role?: string }[],
			changes: readonly GroupChangeView[] = [],
		): string => {
			const lines = [`<group_management group="${attr(groupId)}" owner="${attr(owner)}">`];
			if (changes.length > 0) {
				lines.push("  <changes>");
				for (const change of changes) lines.push(...changeElement(change));
				lines.push("  </changes>");
			}
			lines.push(...memberElement(2, "you", you));
			lines.push("  <members>");
			for (const member of members) lines.push(...memberElement(4, "member", member));
			lines.push("  </members>");
			lines.push("</group_management>");
			return lines.join("\n");
		},

		/** 群通知：被移除、群解散、全员停止且无人被 @。 */
		groupNotice: (groupId: string, kind: "removed" | "disbanded" | "idle"): string => {
			return [
				`<group_notice group="${attr(groupId)}" kind="${kind}">`,
				`  ${GROUP_NOTICE_BODY[kind]}`,
				"</group_notice>",
			].join("\n");
		},
	},
} as const;
