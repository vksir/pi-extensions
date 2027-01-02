// The answer foot with the fork button after its quote button: the built-in foot draws the rest (`BuiltIn`), given
// the quote action's node followed by `ForkButton` as its `quoteButton` piece.

import type { AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { ForkButton } from "./fork-button.tsx";

/** `AnswerFoot` replaced: the built-in row plus the fork action after Quote. */
export function FixAnswerFoot(props: AnswerFootProps) {
	return (
		<props.BuiltIn
			{...props}
			quoteButton={
				<>
					{props.quoteButton}
					<ForkButton answer={props.answer} />
				</>
			}
		/>
	);
}
