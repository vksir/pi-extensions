// The settings document's version 3 (`store.ts`): a store written by version 1's or version 2's declaration opens
// with the version 3 code. Versions 1 and 2 stored `{ enabled, hidden }` (`hidden` could hold glob patterns; version 1
// bounded each entry to 500 characters): version 3 hides by skill name alone, so `enabled: false` leaves nothing hidden
// and only plain names stay (an entry with a glob character was a pattern, dropped); long plain names stay. The kind's
// chain keeps versions 1 and 2 beside version 3 for their holders (`accepts`, `server.ts`).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	arr,
	bool,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	type Host,
	keyed,
	method,
	obj,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { SkillSettingsId, SkillSettingsKind, SkillSettingsValues } from "../contract.ts";
import { skillPlugin } from "../plugin.ts";
import { SettingsDoc } from "../store.ts";

/** Version 1's settings shape: `enabled`, `hidden` with each entry at most 500 characters, no bound on the list. */
const SettingsV1 = obj({ enabled: bool(), hidden: arr(str({ max: 500 })) });

/** Version 2's settings shape: `enabled`, `hidden` with entries of any length, at most 1000 of them. */
const SettingsV2 = obj({ enabled: bool(), hidden: arr(str(), { max: 1000 }) });

/** An old store of the test's own: `settings-store` (the document's owner) with one `put` writing the old document. */
function oldStore(version: 1 | 2, schema: typeof SettingsV1 | typeof SettingsV2) {
	const Doc = skillPlugin.document("settings", {
		schema,
		version,
		keyed: true,
		persist: true,
		initial: () => ({ enabled: true, hidden: [] }),
		checkpointWhen: () => true,
	});
	const Store = skillPlugin.local("settings-store", {
		version,
		params: {},
		members: { put: method(obj({ thing: SkillSettingsId, settings: schema })) },
	});
	const facet = defineFacet((host) => {
		host.serve(Store, (_params, self) => {
			const settings = self.document(Doc);
			return {
				put: ({ thing, settings: given }, ctx) =>
					self.tx(async (tx) => {
						const draft = await tx.draft(settings, thing);
						draft.enabled = given.enabled;
						draft.hidden = [...given.hidden];
						return null;
					}, ctx),
			};
		});
	});
	return { facet, Store };
}

/** Version 3's read: the same store's name (a document lives under its store's contract name), the version 3 document. */
const ReadStore = skillPlugin.local("settings-store", {
	version: 3,
	params: {},
	members: { settings: keyed(SkillSettingsValues) },
});
const readFacet = defineFacet((host) => {
	host.serve(ReadStore, (_params, self) => ({ settings: self.document(SettingsDoc) }));
});

it("keeps versions 1 and 2 beside version 3 in the kind's chain", () => {
	assert.equal(SkillSettingsKind.info.versions.length, 3);
	assert.equal(SkillSettingsKind.contract.version, 3);
});

it("migrates a version 1 document: plain names stay, glob entries and the switch go", async () => {
	const old = { enabled: true, hidden: ["herdr", "skills/group/*", "code-*", "wizard"] };
	assert.deepEqual(await migrateFrom(oldStore(1, SettingsV1), old), { hidden: ["herdr", "wizard"] });
});

it("migrates a version 1 document whose switch was off: nothing stays hidden", async () => {
	const old = { enabled: false, hidden: ["herdr", "wizard"] };
	assert.deepEqual(await migrateFrom(oldStore(1, SettingsV1), old), { hidden: [] });
});

it("migrates a version 2 document: long plain names stay, glob entries go", async () => {
	const long = "a".repeat(600);
	const old = { enabled: true, hidden: [long, "grilling", "skills/**", "{a,b}"] };
	assert.deepEqual(await migrateFrom(oldStore(2, SettingsV2), old), { hidden: [long, "grilling"] });
});

it("migrates a version 2 document whose switch was off: nothing stays hidden", async () => {
	const old = { enabled: false, hidden: ["grilling"] };
	assert.deepEqual(await migrateFrom(oldStore(2, SettingsV2), old), { hidden: [] });
});

/** Writes `old` with `oldStore`'s facet, closes the store, opens it with the version 3 read, and answers what it reads. */
async function migrateFrom(
	old: ReturnType<typeof oldStore>,
	value: { enabled: boolean; hidden: string[] },
): Promise<SkillSettingsValues> {
	const dir = await mkdtemp(join(tmpdir(), "pi-skill-store-"));
	try {
		const path = join(dir, "store.db");
		const thing = ids.thing("s1", SkillSettingsKind);
		await on(path, old.facet, async (host) => {
			await (await host.get(old.Store, {}, context)).put({ thing, settings: value }, context);
		});
		let read: SkillSettingsValues | undefined;
		await on(path, readFacet, async (host) => {
			read = await (await host.get(ReadStore, {}, context)).settings.get(thing, context);
		});
		assert.ok(read !== undefined, "the migrated document was read");
		return read;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** A host on the store file at `path` with `facet` loaded, for `work`; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: "pi-skill", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}
