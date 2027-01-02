// The settings kind's Settings part: the automatic-titles switch (the kind's `enabled`, saved at once with `set`) and
// the title model (`model`, a `ModelPicker` in rows; its "No model" choice follows the session's own model).
//
// ASCII (the Settings face, for a caller with Edit):
//   Automatic session titles                                              [ on ]
//     Name a new session with a short AI-generated title from its first message.
//   Model
//     Claude Haiku 4.5 (Anthropic)                                        ›
//   Leave the title model as “No model” to follow the session's own model.

import {
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { TitleSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the read tick's members (`web.tsx`). */
export const SETTINGS_READ = ["enabled", "model"] as const;

/** The Settings part: the switch `enabled` and the picker for `model`. */
export function TitleSettings({
	workspace,
	held,
	readOnly,
}: ThingSettingsProps<typeof TitleSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const enabled = held.data.enabled;
	const model = held.data.model;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const offered = useSessionModels(workspace, "new");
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
			<ModelPicker
				addProvidersAt={workspace}
				models={offered.kind === "ready" ? offered.rows : undefined}
				onChange={
					edit === undefined ? undefined : (choice) => void action.run((ctx) => edit.set({ model: choice }, ctx))
				}
				onNone={edit === undefined ? undefined : () => void action.run((ctx) => edit.set({ model: null }, ctx))}
				value={model}
				variant="rows"
			/>
			<RowNote data={{ "data-title-model-note": "" }}>{t("modelNote")}</RowNote>
		</RowList>
	);
}
