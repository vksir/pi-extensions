// The settings kind on its server (`kindServer`): the seeded thing's first value (titles on), `set` writing the field
// given, a Viewer reading but not editing, and the value kept across a reload of the plugin's server facet.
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

it("seeds one settings thing in Pi: titles on at first", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.enabled!, (enabled) => enabled === true, within("titles on at first", ctx));
	});
});

it("sets the switch off and on again", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.set!({ enabled: false }, ctx);
		await until(ref.enabled!, (enabled) => enabled === false, within("titles off", ctx));
		await ref.set!({ enabled: true }, ctx);
		await until(ref.enabled!, (enabled) => enabled === true, within("titles on again", ctx));
	});
});

it("lets a Viewer read and not edit", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.role(k.pi, settings, { kind: "person", person: ann.person }, "viewer");
	const granted = await k.granted(ann, k.pi, settings);
	assert.ok(granted.includes("read"));
	assert.ok(granted.includes("enabled"));
	assert.ok(!granted.includes("edit") && !granted.includes("set"));
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		assert.equal(ref.set, undefined);
		await until(ref.enabled!, (enabled) => enabled === true, within("reading the switch", ctx));
	});
});

it("keeps the value across a reload of the server facet", async () => {
	const ann = await k.person("Ann");
	const settings = await seeded();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await ref.set!({ enabled: false }, ctx);
		await until(ref.enabled!, (enabled) => enabled === false, within("titles off", ctx));
	});
	await k.reload();
	await k.holding(ann, k.pi, settings, async (ref, ctx) => {
		await until(ref.enabled!, (enabled) => enabled === false, within("the switch after the reload", ctx));
	});
});
