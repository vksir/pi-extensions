// The prompt's `skills` section as text: Pi Roam's prompt plugin renders the list of skills (`skillsText`,
// `plugins/prompt/skills-section.ts`: pi's `formatSkillsForPrompt`) under the section key `skills`, and a plugin
// changes it through Durable's `wrapSection` (`worker.ts`). This file reads that text and drops the skills whose name
// a predicate hides, pure, no Pi Roam import (the wrap and the tests call it).
//
// The shape it reads (what pi's formatter writes; a description's markup is escaped, so a block never holds a closing
// tag of its own):
//
//   The following skills provide specialized instructions for specific tasks.
//   ...
//
//   <available_skills>
//     <skill>
//       <name>herdr</name>
//       <description>...</description>
//       <location>/home/me/.config/pi/skills/herdr/SKILL.md</location>
//     </skill>
//   </available_skills>
//
// A text that is not this list (no `<available_skills>` with `<skill>` blocks) comes back unchanged, so a section of
// another shape (a newer Pi Roam, another plugin's `skills` section) is never broken. No skill left: `undefined`, the
// section left out as the prompt plugin sends none.

/**
 * `text` with every skill `hidden` refuses (its name) dropped; `undefined` when none is left. See the file's head for
 * a text that comes back unchanged.
 */
export function hideSkillsInText(text: string, hidden: (name: string) => boolean): string | undefined {
	const lines = text.split("\n");
	const open = lines.findIndex((line) => line.trim() === "<available_skills>");
	const close = open === -1 ? -1 : lines.findIndex((line, i) => i > open && line.trim() === "</available_skills>");
	if (open === -1 || close === -1) return text;
	const head = lines.slice(0, open + 1);
	const tail = lines.slice(close);
	const kept: string[][] = [];
	let at = open + 1;
	while (at < close) {
		const line = lines[at]!;
		if (line.trim() === "") {
			at++;
			continue;
		}
		if (line.trim() !== "<skill>") return text; // not the list's shape: leave it be
		const end = lines.findIndex((each, i) => i > at && i < close && each.trim() === "</skill>");
		if (end === -1) return text;
		const block = lines.slice(at, end + 1);
		const name = nameOfBlock(block.join("\n"));
		// A block the form cannot read is kept: a skill is never dropped by a parse it did not understand.
		if (name === undefined || !hidden(name)) kept.push(block);
		at = end + 1;
	}
	if (kept.length === 0) return undefined;
	return [...head, ...kept.flat(), ...tail].join("\n");
}

/** The name a `<skill>` block gives (`<name>`), XML entities unescaped; `undefined` when it has none. */
export function nameOfBlock(block: string): string | undefined {
	const match = /<name>([\s\S]*?)<\/name>/.exec(block);
	return match === null ? undefined : unescapeXml(match[1]!);
}

/** `text` with the XML entities pi's formatter escapes (`escapeXml`) turned back. */
function unescapeXml(text: string): string {
	return text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&amp;", "&");
}
