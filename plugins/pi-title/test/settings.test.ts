// The settings kind on its server (`kindServer`): the seeded thing's first values (titles on, no title model — the
// session's own model), `set` writing the fields given keeping the others, a Viewer reading but not editing, and the
// values kept across a reload of the plugin's server facet.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { TitleSettingsKind } from "../contract.ts";
import { titlePlugin } from "../plugin.ts";
import titleServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof TitleSettingsKind>;
beforeEach(async () => {
	k = await kindServer({ name: titlePlugin.name, root: ROOT, server: titleServer }, TitleSettingsKind, context);
});
afterEach(() => k.close());

/** The settings thing the plugin seeded in Pi. */
function seeded(): Promise<ThingId> {
	return k.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: TitleSettingsKind.name });
		return (await until(one.thing, (thing) => thing !== "", within("the seeded settings thing", ctx))) as ThingId;
	}, context);
}

const MODEL = { provider: "prov-1" as never, model: "model-1" as never, thinking: "off" as const };

it("seeds one settings thing in Pi: titles on, no title model of their own", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.enabled!, (enabled) => enabled === true, within("titles on at first", ctx));
		assert.equal(ref.model!.value, null, "no title model: follow the session's own model");
	});
});

it("sets the fields given and keeps the others", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.set!({ model: MODEL }, ctx);
		await until(ref.model!, (model) => model !== null, within("the title model", ctx));
		assert.equal(ref.enabled!.value, true, "enabled stays on");
		await ref.set!({ enabled: false }, ctx);
		await until(ref.enabled!, (enabled) => enabled === false, within("titles off", ctx));
		assert.deepEqual(ref.model!.value, MODEL, "the title model stays");
		await ref.set!({ model: null }, ctx);
		await until(ref.model!, (model) => model === null, within("back to the session model", ctx));
		assert.equal(ref.enabled!.value, false, "enabled stays off");
	});
});

it("lets a Viewer read and not edit", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.role(k.pi, settings, { kind: "person", person: ann.person }, "viewer");
	const granted = await k.granted(ann, k.pi, settings);
	assert.ok(granted.includes("read"));
	assert.ok(granted.includes("enabled") && granted.includes("model"));
	assert.ok(!granted.includes("edit") && !granted.includes("set"));
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		assert.equal(ref.set, undefined);
		await until(ref.enabled!, (enabled) => enabled === true, within("reading the switch", ctx));
	});
});

it("keeps the values across a reload of the server facet", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.set!({ enabled: false, model: MODEL }, ctx);
		await until(ref.enabled!, (enabled) => enabled === false, within("titles off", ctx));
	});
	await k.reload();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.enabled!, (enabled) => enabled === false, within("the switch after the reload", ctx));
		assert.deepEqual(ref.model!.value, MODEL, "the title model after the reload");
	});
});
