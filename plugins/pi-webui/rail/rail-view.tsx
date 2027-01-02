// The VK WebUI rail view replacing the coding app's built-in `RailView` (Feature 2): the same nav shell over the rail
// model (header actions below "+ New", body sections), leaving out the coding plugin's built-in Places section, which
// this plugin's own `vksir.webui.places` section replaces with sessions grouped by their folder.

import { Heading, Stack } from "@earendil-works/elanor-react";
import { messages } from "@earendil-works/pi-roam/v1/coding";
import { useMessages, useMessageText } from "@earendil-works/pi-roam/v1/web";
import type { RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import type { ReactNode } from "react";
import styles from "./rail.module.css";
import { RailNew } from "./rail-new.tsx";
import { SessionArchiveButtons } from "./session-archive.tsx";

/** The coding plugin's built-in Places section: this plugin's `vksir.webui.places` draws the tree instead. */
const BUILT_IN_PLACES = "pi.coding.places";

/** The rail over `model`: its "+ New" and header sections, then every body section but the built-in Places. */
export function WebuiRailView({ model }: { readonly model: RailModel }): ReactNode {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const { root, sections } = model;
	const header: ReactNode[] = [];
	const body: ReactNode[] = [];
	for (const { part, slot, title, component: Section } of sections) {
		if (part === BUILT_IN_PLACES) continue;
		if (slot === "header") {
			header.push(<Section key={part} model={model} root={root} />);
			continue;
		}
		body.push(
			<section className={styles.section} data-coding-section={part} key={part}>
				{title === undefined ? null : (
					<Heading className={styles.sectionTitle} level={3} size={6}>
						{text(title)}
					</Heading>
				)}
				<Section model={model} root={root} />
			</section>,
		);
	}
	return (
		<nav aria-label={t("rail")} className={styles.rail} data-coding-rail={root}>
			<Stack align="stretch" className={`${styles.controls} ${styles.actions}`} data-coding-rail-actions="">
				<RailNew model={model} />
				{header}
			</Stack>
			<Stack align="stretch" data-coding-browse="" gap="small">
				{body}
			</Stack>
			<SessionArchiveButtons model={model} />
		</nav>
	);
}
