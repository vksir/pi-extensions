// The cron tools kind and its switches value as **version 1** declared them (three tool switches: create, list and
// delete, and manage), kept apart so `contract.ts` evolves them to version 2 by name (data.md; recipes.md "I want to
// change a kind after it shipped") and `test/migration.test.ts` opens a version 1 store with them. Never changed: a
// shipped version stays as it was (data.md).

import { switchesValue, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { cronPlugin } from "./plugin.ts";

/** The switches version 1 knew, in Settings' order: one per tool then (`create`, `list`, `delete`), then `manage`. */
export const CRON_SWITCHES_V1 = ["create", "list", "delete"] as const;

/** The cron tools kind (`vksir.cron.tools`) as version 1 declared it. */
export const CronToolsKindV1 = cronPlugin.thing("tools", toolSwitches(CRON_SWITCHES_V1, "Cron"));

/** The switches value (`vksir.cron.switches`) as version 1 declared it; version 2's `migrate` reads what it stored. */
export const CronSwitchesV1 = cronPlugin.thingValue(CronToolsKindV1, "switches", switchesValue(CRON_SWITCHES_V1));
