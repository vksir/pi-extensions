// The two Windows rewrites of a coding tool call, as pure functions: a `/tmp...` path goes to the system temp folder
// and bash's `>nul` becomes `>/dev/null`. Ported from the pi agent extension `extensions/pi-windows-fix.ts`.
//
// Why the rewrites (on a Windows machine the files and the shell disagree):
// - The files tools resolve paths with Node's rules (`node:path`): `/tmp/x` is the current drive's `\tmp\x`.
// - bash runs in Git Bash (pi-env's shell on Windows), where `/tmp` is the user's temp folder (`os.tmpdir()`) and
//   `nul` is no device: `>nul` creates a file named `nul` instead of discarding the output.

import { normalize } from "node:path";
import type { ToolHookCall } from "@earendil-works/pi-roam/v1/worker";

/** A call's arguments as Durable's tool hooks hold them. */
type ToolArguments = ToolHookCall["arguments"];

/**
 * The tools whose `path` argument is rewritten: Durable's coding tools (`read`, `write`, `edit`) and the path
 * tools of the pi agent extension (`grep`, `find`, `ls`, which only another plugin's tools would answer to here).
 */
export const PATH_TOOLS: ReadonlySet<string> = new Set(["write", "read", "edit", "grep", "find", "ls"]);

/** The bash tool, whose `command` argument gets `>nul` rewritten. */
const BASH = "bash";

/**
 * `path` with a leading `/tmp` mapped into `tempDir`: `/tmp` itself becomes `tempDir`, `/tmp/a/b` becomes
 * `normalize(tempDir + "/a/b")`. Any other path, including `/tmpfoo` and `/tmp\a`, is returned unchanged.
 */
export function fixTmpPath(path: string, tempDir: string): string {
	if (!path.startsWith("/tmp")) return path;
	if (path.length === 4) return tempDir;
	if (path[4] === "/") return normalize(`${tempDir}${path.slice(4)}`);
	return path;
}

/** `command` with every `>nul` (any case, one optional space after `>`) rewritten to `>/dev/null`. */
export function fixBashCommand(command: string): string {
	return command.replace(/> ?nul\b/gi, ">/dev/null");
}

/**
 * What a call's arguments become: a new arguments object when one of the two rewrites applies to the call, and
 * `undefined` when the call is left as it is. Never mutates `args`; other arguments stay as they were.
 */
export function fixedArguments(name: string, args: ToolArguments, tempDir: string): ToolArguments | undefined {
	if (PATH_TOOLS.has(name)) {
		const path = args.path;
		if (typeof path !== "string") return undefined;
		const fixed = fixTmpPath(path, tempDir);
		return fixed === path ? undefined : { ...args, path: fixed };
	}
	if (name === BASH) {
		const command = args.command;
		if (typeof command !== "string") return undefined;
		const fixed = fixBashCommand(command);
		return fixed === command ? undefined : { ...args, command: fixed };
	}
	return undefined;
}
