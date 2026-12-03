/**
 * pi-context —— 导出下一次模型请求的系统提示词与工具声明。
 *
 * 来源分工：
 * - 系统提示词：请求时 transcript 的 system 消息，用 pi-ai 的 getCurrentSystemMessage 还原。
 *   provider 适配器读提示词走的是同一条路径，所以正文就是模型收到的文本。
 * - 工具声明：provider 请求体的 tools 字段。每个声明一节：\`## 描述\` 放原文（按 Markdown
 *   渲染，不套代码块），\`## 定义\` 放 JSON，长文本位置留占位。
 *
 * 两份文件都用 YAML 抬头（`---` 包住键值）与正文分开。
 *
 * 落盘通知与两份抬头上各有一行名单，列出上下文中的 skill 与 tool 名称：
 * - skill 名来自回放后提示词的 skills 分段，即模型实际看到的名录
 *   （pi-skill-visibility 隐藏后的形态），用于核对隐藏是否生效。
 * - tool 名来自请求体 tools 字段，与 tools.md 的节标题同源。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "./lib/errors.ts";
import { isExtensionEnabled } from "./lib/settings.ts";

const SETTINGS_KEY = "pi-context";
const OUT_DIR = join(getAgentDir(), "pi-context");
const PROMPT_FILE = join(OUT_DIR, "system-prompt.md");
const TOOLS_FILE = join(OUT_DIR, "tools.md");

/** 触发空转的自定义消息：/context 用它让 pi 真的发一次请求。 */
const TRIGGER_TYPE = "pi-context";
const TRIGGER_TEXT = "[pi-context] 导出上下文快照。不要调用工具，只回复 ok。";

/** 超过这个长度或含换行的字符串从 JSON 移出，按原文渲染。 */
const LONG_TEXT_CHARS = 200;

/** 移出 JSON 的文本块：标题是它的 JSON 路径，工具描述固定叫「描述」。 */
interface TextBlock {
	title: string;
	text: string;
}

/** 只读 transcript；replay 助手只读 role === "system" 的消息。 */
type TranscriptMessages = readonly { role: string }[];

// ─── 通用读取 ───

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

/** 触发用的空转消息：捕获完成后不再进入上下文。 */
function isTrigger(message: unknown): boolean {
	const record = asRecord(message);
	return record?.role === "custom" && record.customType === TRIGGER_TYPE;
}

/** 工具声明只有两个位置：顶层（OpenAI、Anthropic）与 config 内（Google SDK）。 */
function requestTools(payload: unknown): unknown[] | undefined {
	const root = asRecord(payload);
	const tools = root?.tools ?? asRecord(root?.config)?.tools;
	return Array.isArray(tools) ? tools : undefined;
}

/** YAML 抬头：`---` 包住键值，正文从下一个空行开始。 */
function frontmatter(lines: string[]): string {
	return ["---", ...lines, "---", ""].join("\n");
}

function metaLines(ctx: ExtensionContext, capturedAt: string, source: string): string[] {
	const model = ctx.model;
	return [
		`捕获时间: ${capturedAt}`,
		`模型: ${model ? `${model.provider}/${model.id}（${model.api}）` : "未知"}`,
		`来源: ${source}`,
	];
}

/** YAML 键按需加引号，避免分段名里的特殊字符破坏抬头。 */
function yamlKey(name: string): string {
	return /^[A-Za-z0-9_.-]+$/.test(name) ? name : JSON.stringify(name);
}

/** XML 实体反转义：skills 名录的 <name> 文本可能被 escapeXml 转过；&amp; 必须最后还原。 */
function unescapeXml(text: string): string {
	return text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

/**
 * 上下文中的 skill 名：回放后提示词 skills 分段里 <skill> 名录的 <name>，按出现顺序。
 * 分段缺失或名录为空返回空数组。
 */
function skillNames(messages: TranscriptMessages | undefined): string[] {
	const system = messages ? getCurrentSystemMessage(messages) : undefined;
	const section = system?.sections?.skills;
	if (typeof section !== "string") return [];
	return [...section.matchAll(/<name>([^<]*)<\/name>/g)].map((match) => unescapeXml(match[1]));
}

/** 请求体声明的工具名，与 tools.md 的节标题同源；取不到名字时用同款兜底。 */
function toolNames(payload: unknown): string[] {
	return (requestTools(payload) ?? []).map((tool, index) => findName(tool) ?? `工具 ${index + 1}`);
}

/** JSON 块；文本里出现同款围栏时自动加长，避免被截断。 */
function fence(language: string, text: string): string[] {
	let marker = "~~~";
	while (text.includes(marker)) marker += "~";
	return [`${marker}${language}`, text, marker];
}

/** 请求体缺少 tools 字段时，说明是「确实没有」还是「这个 API 读不到」。 */
function missingToolsSource(declared: number | undefined): string {
	if (declared === undefined) return "未捕获到 transcript，无法判断工具声明";
	if (declared === 0) return "本次请求没有工具声明";
	return `无法从该 API 的请求体读取工具声明（transcript 声明了 ${declared} 个）`;
}

// ─── Markdown 生成 ───

function promptMarkdown(messages: TranscriptMessages | undefined, ctx: ExtensionContext, capturedAt: string): string {
	const system = messages ? getCurrentSystemMessage(messages) : undefined;
	if (!system) return frontmatter(metaLines(ctx, capturedAt, "本次请求没有系统提示词"));
	const lines = metaLines(ctx, capturedAt, "本次请求 transcript 的 system 消息（provider 读取提示词的同一路径）");
	const skills = skillNames(messages);
	if (skills.length > 0) lines.push(`技能: ${skills.join(", ")}`);
	const sections = Object.entries(system.sections ?? {}).flatMap(([name, text]) =>
		text === null ? [] : [[name, text] as const],
	);
	if (sections.length > 0) {
		lines.push("分段字符数:");
		for (const [name, text] of sections) lines.push(`  ${yamlKey(name)}: ${text.length}`);
	}
	return `${frontmatter(lines)}\n${getSystemMessageText(system)}\n`;
}

/** 工具描述始终成节；其他长文本按 JSON 路径成节，重名加序号。 */
function textBlock(value: string, path: string, blocks: TextBlock[]): TextBlock | undefined {
	const isDescription = path.endsWith("description") && path.split(".").length <= 2;
	if (!isDescription && !value.includes("\n") && value.length <= LONG_TEXT_CHARS) return undefined;
	const base = isDescription ? "描述" : path;
	const taken = blocks.filter((block) => block.title === base || block.title.startsWith(`${base} (`)).length;
	return { title: taken === 0 ? base : `${base} (${taken + 1})`, text: value };
}

/**
 * 把不宜塞进 JSON 的字符串换成占位符，其余字段保持原样。占位符按节标题指路，
 * 读的人不用数序号。走任意深度，因此不需要知道 API 形状。
 */
function pullTextBlocks(value: unknown, blocks: TextBlock[], path = ""): unknown {
	if (typeof value === "string") {
		const block = textBlock(value, path, blocks);
		if (!block) return value;
		blocks.push(block);
		return `<见「${block.title}」>`;
	}
	if (Array.isArray(value)) return value.map((item, index) => pullTextBlocks(item, blocks, `${path}[${index}]`));
	const record = asRecord(value);
	if (!record) return value;
	return Object.fromEntries(
		Object.entries(record).map(([key, child]) => [
			key,
			pullTextBlocks(child, blocks, path === "" ? key : `${path}.${key}`),
		]),
	);
}

/** 工具名：任意深度第一个字符串型 `name`，同样不按 API 形状分支。 */
function findName(value: unknown): string | undefined {
	if (Array.isArray(value)) {
		for (const item of value) {
			const name = findName(item);
			if (name !== undefined) return name;
		}
		return undefined;
	}
	const record = asRecord(value);
	if (!record) return undefined;
	if (typeof record.name === "string") return record.name;
	for (const child of Object.values(record)) {
		const name = findName(child);
		if (name !== undefined) return name;
	}
	return undefined;
}

/**
 * 每个声明一节：\`# 工具名\` → \`## 描述\` → \`## 定义\`。
 * 描述按 Markdown 原样渲染，不套代码块——它自带标题与围栏，套上就没法识别了。
 */
function toolSections(tools: unknown[]): string[] {
	return tools.map((tool, index) => {
		const blocks: TextBlock[] = [];
		const declaration = pullTextBlocks(tool, blocks);
		const lines = [`# ${findName(tool) ?? `工具 ${index + 1}`}`, ""];
		for (const block of blocks) lines.push(`## ${block.title}`, "", block.text, "");
		lines.push("## 定义", "", ...fence("json", JSON.stringify(declaration, null, 2)), "");
		return lines.join("\n");
	});
}

/** 通知里的两份文件路径，缩进两格。 */
const FILE_LINES = `  ${PROMPT_FILE}\n  ${TOOLS_FILE}`;

/** 落盘通知：写入位置，附上下文中的 skill 与 tool 名单。 */
function capturedNotice(transcript: TranscriptMessages | undefined, payload: unknown): string {
	const lines = [`Context snapshot written\n${FILE_LINES}`];
	const skills = skillNames(transcript);
	if (skills.length > 0) lines.push(`Skills (${skills.length}): ${skills.join(", ")}`);
	const tools = toolNames(payload);
	if (tools.length > 0) lines.push(`Tools (${tools.length}): ${tools.join(", ")}`);
	return lines.join("\n");
}

function toolsMarkdown(payload: unknown, messages: TranscriptMessages | undefined, ctx: ExtensionContext, capturedAt: string): string {
	const tools = requestTools(payload);
	if (!tools) {
		const declared = messages ? getCurrentTools(messages).length : undefined;
		return frontmatter(metaLines(ctx, capturedAt, missingToolsSource(declared)));
	}
	const json = JSON.stringify(tools, null, 2);
	const names = toolNames(payload);
	const lines = [
		...metaLines(ctx, capturedAt, "provider 请求体的 tools 字段；描述与长文本移出 JSON，见各工具小节"),
		`数量: ${tools.length}`,
		...(names.length > 0 ? [`工具: ${names.join(", ")}`] : []),
		`JSON 字符数: ${json.length}`,
	];
	return `${frontmatter(lines)}\n${toolSections(tools).join("\n")}`;
}

// ─── 扩展入口 ───

export default function (pi: ExtensionAPI) {
	if (!isExtensionEnabled(pi, SETTINGS_KEY)) return;

	let pending = false;
	// 最近一次请求的 transcript：provider 从它的 system 消息读提示词与工具声明。
	let transcript: TranscriptMessages | undefined;

	pi.registerCommand("context", {
		description: "导出系统提示词与工具声明的快照",
		handler: async (_args, ctx) => {
			pending = true;
			if (!ctx.isIdle()) {
				// 正在跑的一轮里，下一次请求就会写出快照，不用再触发。
				ctx.ui.notify(`Agent is running — snapshot will be written with the next request of this turn\n${FILE_LINES}`, "info");
				return;
			}
			// 空转一轮，让 pi 真的发一次请求：要写的就是这次请求。
			pi.sendMessage({ customType: TRIGGER_TYPE, content: TRIGGER_TEXT, display: false }, { triggerTurn: true });
			ctx.ui.notify(`Request triggered — snapshot will be written when it completes\n${FILE_LINES}`, "info");
		},
	});

	/**
	 * 空转消息只在捕获那一次请求里保留，之后的请求把它去掉，
	 * 免得快照工具自己长期占用上下文。
	 */
	pi.on("context", (event) => {
		if (pending) return;
		// 每个请求都会走到这里：先无分配地扫一遍，只有真的夹着触发消息时才复制数组。
		// 触发消息捕获后会在下一次请求里被剔掉，绝大多数请求走不到 filter。
		if (!event.messages.some(isTrigger)) return;
		return { messages: event.messages.filter((message) => !isTrigger(message)) };
	});

	/** 只做快照，不修改消息，也不替换 handler 的输出。 */
	pi.on("context_with_system", (event) => {
		transcript = event.messages;
	});

	/** 请求体成型后落盘：两份文件来自同一次请求。 */
	pi.on("before_provider_request", (event, ctx) => {
		if (!pending) return;
		pending = false;
		try {
			// 两份文件来自同一次请求，共用一个捕获时间。
			const capturedAt = new Date().toISOString();
			mkdirSync(OUT_DIR, { recursive: true });
			writeFileSync(PROMPT_FILE, promptMarkdown(transcript, ctx, capturedAt), "utf-8");
			writeFileSync(TOOLS_FILE, toolsMarkdown(event.payload, transcript, ctx, capturedAt), "utf-8");
			ctx.ui.notify(capturedNotice(transcript, event.payload), "info");
		} catch (error) {
			// 导出失败只通知，不修改或阻断模型请求。
			ctx.ui.notify(`[context] ${errorMessage(error)}`, "error");
		}
	});
}
