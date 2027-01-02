// The coding rail's "Token stats" header action: opens the Token stats app. `navigate` closes an open phone
// drawer's sheet on the move (route.ts), so it works at both widths.

import { Button } from "@earendil-works/elanor-react";
import { homePath, MonitoringIcon, navigate, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TokenStatsApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** The rail header button: a tertiary Elanor Button with an icon and the visible label "Token stats". */
export function TokenStatsRailButton() {
	const { t } = useMessages(messages);
	return (
		<Button
			data-token-stats-rail=""
			hierarchy="tertiary"
			iconStart={<MonitoringIcon />}
			onClick={() => navigate(homePath([], TokenStatsApp))}
		>
			{t("appTitle")}
		</Button>
	);
}
