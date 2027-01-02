/**
 * 与 pi agent 一致的数据位置：默认 `~/.pi/agent/pi-token-stats/token-stats.db`。
 *
 * 环境变量与 pi 的 `getAgentDir()` 保持一致：
 * - `PI_CODING_AGENT_DIR` 存在时作为 agent 目录（支持 `~` 开头）；
 * - 否则 `~/.pi/agent`。
 *
 * 这里不依赖 pi-coding-agent，Pi Roam 插件与测试都能直接使用。
 */

import { homedir } from "node:os";
import { join } from "node:path";

const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";

/** 按 pi 的规则展开 `~` 与 `~/`（Windows 上还接受 `~\`）。 */
function expandTilde(path: string, home: string): string {
	if (path === "~") return home;
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
	return path;
}

/** pi agent 目录：`PI_CODING_AGENT_DIR` 或 `~/.pi/agent`。 */
export function agentDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
	const configured = env[ENV_AGENT_DIR]?.trim();
	if (configured) return expandTilde(configured, home);
	return join(home, ".pi", "agent");
}

export interface TokenStatsPaths {
	/** `<agentDir>/pi-token-stats` */
	readonly dir: string;
	/** `<agentDir>/pi-token-stats/token-stats.db` */
	readonly dbPath: string;
	/** 旧版 JSON 缓存 `<agentDir>/token-stats.json`，仅用于首次静默迁移。 */
	readonly legacyPath: string;
}

/** token-stats 的数据库与旧缓存路径。 */
export function tokenStatsPaths(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): TokenStatsPaths {
	const dir = join(agentDir(env, home), "pi-token-stats");
	return {
		dir,
		dbPath: join(dir, "token-stats.db"),
		legacyPath: join(agentDir(env, home), "token-stats.json"),
	};
}
