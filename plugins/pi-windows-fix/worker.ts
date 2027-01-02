// The VK Windows Fix plugin on a session's worker: an always-installed extension (`HarnessPlugins`) whose
// `beforeTool` hook rewrites the Windows-incompatible parts of a call before it runs (`fix.ts`). Elsewhere no
// extension is contributed, as the pi agent extension registers no handler off Windows.
//
// The hook sees every tool call, model-issued and nested (code mode's `tools.read(...)`, `tools.bash(...)`):
// Durable's `beforeTool` replaces a call's arguments when it returns `{ arguments }`, and the first `block` or
// `sleep` stops the chain. Only the calls `fix.ts` names are touched.
//
// The platform is the worker process's (`process.platform`): on Windows the worker runs on This device, whose files
// and commands are those this fixes. A remote Windows machine reached from a Pi on another system is not covered: the
// harness gives a hook no environment, so the worker cannot read the location machine's platform.

import { tmpdir } from "node:os";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, hook, type ToolHooks, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { fixedArguments } from "./fix.ts";
import { windowsFixPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	// Only Windows needs the rewrites: elsewhere `/tmp` exists and `>nul` is a plain file name.
	if (process.platform !== "win32") return;
	self.contribute(HarnessPlugins, [windowsFixExtension()]);
});

/** What a `beforeTool` hook may return as a call's replaced arguments (Durable's `JsonObject`). */
type HookArguments = NonNullable<NonNullable<Awaited<ReturnType<ToolHooks["beforeTool"]>>>["arguments"]>;

/** The always-installed extension: its `beforeTool` hook replaces a call's arguments when `fixedArguments` rewrites one. */
export function windowsFixExtension(tempDir: string = tmpdir()) {
	return defineExtension({
		name: windowsFixPlugin.id("agent"),
		hooks: [
			hook(ToolTask, {
				beforeTool: (call) => {
					const fixed = fixedArguments(call.name, call.arguments, tempDir);
					// The call's arguments are pi-ai's JsonObject and the hook's are Durable's (Chord's JsonValue): the same JSON,
					// two declarations.
					return fixed === undefined ? undefined : { arguments: fixed as unknown as HookArguments };
				},
			}),
		],
	});
}
