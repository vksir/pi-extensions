// The settings kind's Settings part: the automatic-titles switch (the kind's `enabled`, saved at once with `set`).
//
// ASCII (the Settings face, for a caller with Edit):
//   Automatic session titles                                              [ on ]
//     Name a new session with a short AI-generated title from its first message.

import { RowList, SwitchRow, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { TitleSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the read tick's members (`web.tsx`). */
export const SETTINGS_READ = ["enabled"] as const;

/** The Settings part: the switch `enabled`. */
export function TitleSettings({ held, readOnly }: ThingSettingsProps<typeof TitleSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const enabled = held.data.enabled;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	return (
		<RowList data={{ "data-title-settings": "" }}>
			<SwitchRow
				checked={enabled}
				data={{ "data-title-enabled": String(enabled) }}
				description={t("enabledHint")}
				label={t("enabled")}
				onChange={
					edit === undefined ? undefined : (next) => void action.run((ctx) => edit.set({ enabled: next }, ctx))
				}
			/>
		</RowList>
	);
}
