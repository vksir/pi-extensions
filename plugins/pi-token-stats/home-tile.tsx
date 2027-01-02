// The Home tile that opens the token stats app.

import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { TokenStatsApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** A simple bar chart on the brand's pixel grid: each cell its row, column and color. */
const CHART: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 4, "cyan"],
		[1, 3, "cyan"],
		[1, 4, "cyan"],
		[2, 2, "blue"],
		[2, 3, "blue"],
		[2, 4, "blue"],
		[3, 1, "coral"],
		[3, 2, "coral"],
		[3, 3, "coral"],
		[3, 4, "coral"],
		[4, 0, "yellow"],
		[4, 1, "yellow"],
		[4, 2, "yellow"],
		[4, 3, "yellow"],
		[4, 4, "yellow"],
	],
};

export function TokenStatsTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("homeTile");
	useLayoutEffect(() => {
		onTile({ title, glyph: CHART, path: homePath([], TokenStatsApp) });
	}, [onTile, title]);
	return null;
}
