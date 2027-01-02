// Version 2 of the cron tools kind and its switches value, and the store version 1 left (data.md, "The test every
// change needs"): version 1 declared three tool switches (create, list, delete) and stored a thing's switches off as a
// list of those names; version 2 keeps one tool switch (cron) and its stored value migrates: manage is kept as stored,
// the removed tools' names are dropped and the one cron tool starts on. The store is a real SQLite file written through
// version 1's own declaration (contract-v1.ts) and opened again with version 2's.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import {
	type Context,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	type FacetHost,
	type Host,
	openStore,
	type PiRoamPrincipal,
	Server,
	type StoreSelf,
	sqliteBackend,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { CronToolsKind } from "../contract.ts";
import { CronSwitchesV1, CronToolsKindV1 } from "../contract-v1.ts";
import { CronSwitches as CronSwitchesV2 } from "../server.ts";

/** A thing id the old store's rows name (the Cron tools thing the seed makes). */
const thing = (n: number): ThingId => `01a2cc00-0000-7000-8000-00000000000${n}` as ThingId;

/** Folders the cases made, removed after each. */
const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** What one value owner's store offers the test: writing a first value (the kind's making) and reading one. */
type ValueStore = {
	start: (args: { thing: ThingId; value: unknown }, ctx: Context) => Promise<unknown>;
	values: { get: (key: ThingId, ctx: Context) => Promise<{ value: unknown } | undefined> };
};

/**
 * Serves value owner `owner`'s store and document on a bare host as `serveThingValue` does (minus its writer registry,
 * the things plugin's): version 1's owner writes the old store's rows; version 2's owner reads them through its
 * `migrate`.
 */
function serveOwner(
	host: FacetHost<PiRoamPrincipal>,
	owner: { readonly Store: unknown; readonly Values: unknown },
): void {
	const factory = (_params: object, self: StoreSelf<PiRoamPrincipal>) => {
		const values = self.document(owner.Values as never) as never;
		return {
			values,
			start: ({ thing, value }: { thing: ThingId; value: unknown }, ctx: Context) =>
				self.tx(async (tx) => {
					const stored = (await tx.draft(values as never, thing)) as { value: unknown };
					stored.value = value;
					return null;
				}, ctx),
			retire: async ({ thing }: { thing: ThingId }, ctx: Context) => {
				await (values as unknown as { retire: (key: ThingId, ctx: Context) => Promise<void> }).retire(thing, ctx);
				return null;
			},
		};
	};
	(host.serve as unknown as (type: unknown, factory: unknown) => void)(owner.Store, factory);
}

/** A host on the store file at `path` with `facet` loaded, for `work`; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(`the host reported ${error.kind}`),
	});
	try {
		await host.load([{ name: "vksir-cron-migration-test", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("has two versions of the tools kind: version 1's three switches became the one cron tool's", () => {
	assert.equal(CronToolsKindV1.info.versions.length, 1);
	assert.equal(CronToolsKind.info.versions.length, 2);
});

it("migrates a version 1 switches value when version 2's owner reads it", async () => {
	const dir = await mkdtemp(join(tmpdir(), "vksir-cron-migration-"));
	dirs.push(dir);
	const path = join(dir, "store.db");
	const v1Owner = CronSwitchesV1["~owner"] as unknown as { readonly Store: unknown; readonly Values: unknown };
	const v2Owner = CronSwitchesV2["~owner"] as unknown as { readonly Store: unknown; readonly Values: unknown };
	// Version 1's owner writes the old rows: switches off among create, list, delete and manage (a thing whose switches
	// are all on stored nothing but its making's first value: [] is the empty value, so it is left out here).
	const old: Array<[ThingId, string[]]> = [
		[thing(1), ["manage"]],
		[thing(2), ["list"]],
		[thing(3), ["create", "list", "delete"]],
		[thing(4), ["delete", "manage"]],
	];
	await on(
		path,
		defineFacet((host) => serveOwner(host, v1Owner)),
		async (host) => {
			const store = (await host.get(v1Owner.Store as never, {}, context)) as unknown as ValueStore;
			for (const [id, value] of old) await store.start({ thing: id, value }, context);
			// As version 1 stored them: its own vocabulary, create/list/delete and manage.
			assert.deepEqual(await store.values.get(thing(4), context), { value: ["delete", "manage"] });
		},
	);

	// Version 2's owner reads them back through its migrate: manage kept as stored, the removed names dropped, the one
	// `cron` switch on (the default).
	await on(
		path,
		defineFacet((host) => serveOwner(host, v2Owner)),
		async (host) => {
			const store = (await host.get(v2Owner.Store as never, {}, context)) as unknown as ValueStore;
			assert.deepEqual(await store.values.get(thing(1), context), { value: ["manage"] });
			assert.deepEqual(await store.values.get(thing(2), context), { value: [] });
			assert.deepEqual(await store.values.get(thing(3), context), { value: [] });
			assert.deepEqual(await store.values.get(thing(4), context), { value: ["manage"] });
		},
	);
});
