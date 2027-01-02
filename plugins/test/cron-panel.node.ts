// Node-side setup for the component test (`// roam-test: server cron-panel.node.ts`): the page's server leaves out
// the SSH hosts' built-in plugin, whose daemon a plugin's own test run does not set up on Windows.

export function server() {
	return {
		// The pi-env daemon the SSH hosts need is not set up for a plugin's own test run on Windows.
		options: { leaveOut: ["ssh"] },
	};
}
