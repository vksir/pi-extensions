// The settings kind on its server (`kindServer`): the seeded thing's first values (no skill hidden), `set` and
// `switchSkill` writing the hidden names (a name switched on or off in any case, the others kept), the list's bound, a
// Viewer reading but not editing, and the values kept across a reload of the plugin's server facet.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { HIDDEN_MAX, SkillSettingsKind } from "../contract.ts";
import { skillPlugin } from "../plugin.ts";
import skillServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof SkillSettingsKind>;
beforeEach(async () => {
	k = await kindServer({ name: skillPlugin.name, root: ROOT, server: skillServer }, SkillSettingsKind, context);
});
afterEach(() => k.close());

/** The settings thing the plugin seeded in Pi. */
function seeded(): Promise<ThingId> {
	return k.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: SkillSettingsKind.name });
		return (await until(one.thing, (thing) => thing !== "", within("the seeded settings thing", ctx))) as ThingId;
	}, context);
}

it("seeds one settings thing in Pi: no skill hidden", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.hidden!, (hidden) => hidden.length === 0, within("nothing hidden", ctx));
	});
});

it("sets the hidden names given, and switches one name off and on keeping the others", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.set!({ hidden: ["herdr", "code-review"] }, ctx);
		await until(ref.hidden!, (hidden) => hidden.join(",") === "herdr,code-review", within("the hidden names", ctx));

		// Off: the name is added once (in the case it is switched, not again for another case).
		await ref.switchSkill!({ name: "grilling", visible: false }, ctx);
		await until(
			ref.hidden!,
			(hidden) => hidden.join(",") === "herdr,code-review,grilling",
			within("a name hidden", ctx),
		);
		await ref.switchSkill!({ name: "Grilling", visible: false }, ctx);
		assert.deepEqual(ref.hidden!.value, ["herdr", "code-review", "grilling"]);

		// On: every entry naming it, in any case, goes; the others stay.
		await ref.switchSkill!({ name: "HERDR", visible: true }, ctx);
		await until(ref.hidden!, (hidden) => hidden.join(",") === "code-review,grilling", within("a name shown", ctx));
		await ref.switchSkill!({ name: "research", visible: true }, ctx);
		assert.deepEqual(ref.hidden!.value, ["code-review", "grilling"], "a name not hidden is no change");
	});
});

it("takes a long name and up to the list's bound; more is refused", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	const long = "a".repeat(600);
	const many = Array.from({ length: HIDDEN_MAX }, (_, i) => `skill-${i}`);
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.switchSkill!({ name: long, visible: false }, ctx);
		await until(ref.hidden!, (hidden) => hidden[0] === long, within("the long name", ctx));
		await ref.set!({ hidden: many }, ctx);
		await until(ref.hidden!, (hidden) => hidden.length === HIDDEN_MAX, within("the bound's names", ctx));
		await assert.rejects(ref.set!({ hidden: [...many, "one-more"] }, ctx));
		await assert.rejects(ref.switchSkill!({ name: "one-more", visible: false }, ctx));
		await until(ref.hidden!, (hidden) => hidden.length === HIDDEN_MAX, within("the names kept", ctx));
	});
});

it("lets a Viewer read and not edit", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.role(k.pi, settings, { kind: "person", person: ann.person }, "viewer");
	const granted = await k.granted(ann, k.pi, settings);
	assert.ok(granted.includes("read"));
	assert.ok(granted.includes("hidden"));
	assert.ok(!granted.includes("edit") && !granted.includes("set") && !granted.includes("switchSkill"));
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		assert.equal(ref.set, undefined);
		assert.equal(ref.switchSkill, undefined);
		await until(ref.hidden!, (hidden) => hidden.length === 0, within("reading the hidden names", ctx));
	});
});

it("keeps the values across a reload of the server facet", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.switchSkill!({ name: "herdr", visible: false }, ctx);
		await until(ref.hidden!, (hidden) => hidden.join(",") === "herdr", within("the name hidden", ctx));
	});
	await k.reload();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.hidden!, (hidden) => hidden.join(",") === "herdr", within("the names after the reload", ctx));
	});
});
