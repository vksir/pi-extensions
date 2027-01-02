// The plugin's public contract: its app id and texts. Data only: every facet imports it.

import { tokenStatsPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** The token stats app id. */
export const TokenStatsApp = tokenStatsPlugin.app("app");
