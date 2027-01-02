// Pi Fix on the page: the answer foot with a fork button after Quote (`AnswerFoot` replaced), the page's fork runner
// (`pageHold`), the composer's Up/Down history part (a `ComposerParts` control), and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, pageHold } from "@earendil-works/pi-roam/v1/web";
import { AnswerFoot, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { FixAnswerFoot } from "./fork/answer-foot.tsx";
import { ForkHost } from "./fork/fork-host.tsx";
import { HistoryRecall } from "./history/history.tsx";
import { messages } from "./messages.ts";
import { fixPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(Components, [componentOf(AnswerFoot, FixAnswerFoot, { replaces: true })]);
	composerPart(self, { slot: "controls", part: fixPlugin.id("history"), component: HistoryRecall });
	pageHold(self, ForkHost);
	self.contribute(Translations, messages.translations);
});
