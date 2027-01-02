// The privacy firewall, retract and erase, the redaction list, the canary scan and the number floor.
// The first half needs no database; the second runs Testville through ingest, resolve and publish.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { allocateSeq, envHighWaterSeq } from "../src/db/intervals";
import {
  addressVariants,
  applyPrivacyFirewall,
  CanaryLeakError,
  canon,
  claimsReadAs,
  type EmittedBlob,
  EraseRefusedError,
  eraseTarget,
  hideHome,
  loadPrivacyPolicy,
  loadRedactor,
  normalizeAddress,
  propagateLineage,
  purgeManifest,
  RedactionKeyMissing,
  Redactor,
  redactionHmac,
  retractClaims,
  runCanaryScan,
  showHome,
} from "../src/privacy";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const TV = join(ROOT, "tests/fixtures/packs");
const TOWN = "zz-qq-testville";
const KEY = "test-redaction-key-not-a-secret";
const dbs: TestDb[] = [];
const dirs: string[] = [];
beforeEach(() => {
  process.env.OPENTOWN_REDACTION_KEY = KEY;
});
afterEach(async () => {
  delete process.env.OPENTOWN_REDACTION_KEY;
  delete process.env.OPENTOWN_HIGH_WATER_SEQ;
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const fresh = async (label: string) => {
  const d = await freshDatabase(label);
  dbs.push(d);
  return d;
};
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-privacy-"));
  dirs.push(d);
  return d;
};

// ---------------------------------------------------------------------------------------------
// No database
// ---------------------------------------------------------------------------------------------

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";

const feature = (id: string, props: Record<string, unknown> = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [0, 0] },
  properties: {
    _id: id,
    _kind: "building",
    _p: {
      "height.top_elevation_m": ["measured", "high", "s"],
      "built.year": ["recorded", "high", "s"],
      "roof.form": ["estimated", "low", null],
      _geometry: ["measured", "high", "s"],
    },
    "height.top_elevation_m": 9,
    "built.year": 1963,
    "roof.form": "gable",
    ...props,
  },
});

test("an address written four ways is one address", () => {
  const want = normalizeAddress("123 Main St");
  expect(want).toBe("123 MAIN STREET");
  for (const v of ["123 MAIN STREET", "123 main st.", " 123  Main   Street ", "123 Main St,"])
    expect(normalizeAddress(v)).toBe(want);
  expect(normalizeAddress("12 N Elm Ave #4")).toBe(normalizeAddress("12 North Elm Avenue Unit 4"));
  expect(normalizeAddress("123 Main St")).not.toBe(normalizeAddress("124 Main St"));
});

test("a restriction follows replaced_by, split_into and merged_into to every successor, and the strictest wins", () => {
  const edges = [
    { from: A, to: B },
    { from: B, to: C },
    { from: B, to: D },
    { from: D, to: A },
  ];
  const all = propagateLineage([{ id: A, level: "detail_cap", propagate: true }], edges);
  expect([...all.keys()].sort()).toEqual([A, B, C, D].sort());
  expect([...new Set(all.values())]).toEqual(["detail_cap"]);
  // A hidden seed upstream outranks a cap on a later link.
  const mixed = propagateLineage(
    [
      { id: B, level: "detail_cap", propagate: true },
      { id: A, level: "hidden", propagate: true },
    ],
    edges,
  );
  expect(mixed.get(B)).toBe("hidden");
  expect(mixed.get(C)).toBe("hidden");
  // propagate_lineage false keeps the restriction on the entity itself.
  const alone = propagateLineage([{ id: A, level: "hidden", propagate: false }], edges);
  expect([...alone.keys()]).toEqual([A]);
});

test("the firewall drops what is hidden and cuts what is capped, in any artifact shape", () => {
  const policy = { hidden: new Set([A]), capped: new Set([B]) };
  const chunk = { type: "FeatureCollection", layer: "l", features: [feature(A), feature(B), feature(C)] };
  const out = applyPrivacyFirewall(policy, chunk) as typeof chunk;
  expect(out.features.map((f) => f.properties._id)).toEqual([B, C]);
  const capped = out.features[0]!.properties as Record<string, unknown>;
  expect(capped["height.top_elevation_m"]).toBe(9);
  expect(capped["built.year"]).toBeUndefined();
  expect(capped["roof.form"]).toBeUndefined();
  expect((capped._f as Record<string, unknown>).detail_cap).toBe(true);
  expect(out.features[1]!.properties).toEqual(chunk.features[2]!.properties);
  // Idempotent: a second pass changes nothing.
  expect(applyPrivacyFirewall(policy, out)).toEqual(out);
  // Other shapes: a list of entries, and a table keyed by entity id.
  const shaped = applyPrivacyFirewall(policy, {
    timeline: [
      { seq: 1, entity_id: A },
      { seq: 2, entity_id: C },
    ],
    past: { [A]: [1], [C]: [2] },
    inspect: { rows: [{ _id: A }, { properties: { _id: A } }, { _id: D }] },
  });
  expect(shaped as unknown).toEqual({
    timeline: [{ seq: 2, entity_id: C }],
    past: { [C]: [2] },
    inspect: { rows: [{ _id: D }] },
  });
  // No restriction: the artifact passes untouched.
  const same = { a: 1 };
  expect(applyPrivacyFirewall({ hidden: new Set(), capped: new Set() }, same)).toBe(same);
});

test("redactions are hashes of the normalized value, keyed, and a re-import in other words is blocked", () => {
  const rows = [
    {
      scope_rule: "address_key" as const,
      value_hmac: redactionHmac(KEY, "address_key", canon.address_key("123 Main St")),
    },
    { scope_rule: "alias" as const, value_hmac: redactionHmac(KEY, "alias", canon.alias("src", "ID-7")) },
    {
      scope_rule: "claim_key" as const,
      value_hmac: redactionHmac(KEY, "claim_key", canon.claim_key("owner.note", "Jo Q")),
    },
  ];
  for (const r of rows) expect(r.value_hmac).toMatch(/^[0-9a-f]{64}$/);
  // The key matters: another key makes another hash.
  expect(redactionHmac("other", "address_key", canon.address_key("123 Main St"))).not.toBe(
    rows[0]!.value_hmac,
  );
  const r = new Redactor(rows, KEY, ["src"]);
  expect(r.addressBlocked("123 MAIN STREET")).toBe(true);
  expect(r.addressBlocked("123 main st.")).toBe(true);
  expect(r.addressBlocked("125 Main St")).toBe(false);
  expect(r.claimBlocked("address.label", "123 Main Street")).toBe(true);
  expect(r.aliasBlocked(" SRC ", "id-7")).toBe(true);
  expect(r.claimBlocked("owner.note", " jo   q ")).toBe(true);
  expect(r.claimBlocked("owner.note", "someone else")).toBe(false);
});

test("a single-claim erase is scoped to its entity, and a JSON-valued claim is still scanned", () => {
  const E1 = "11111111-1111-4111-8111-111111111111";
  const E2 = "22222222-2222-4222-8222-222222222222";
  const rows = [
    {
      scope_rule: "claim_key" as const,
      value_hmac: redactionHmac(KEY, "claim_key", canon.claim_at(E1, "built.year", 1962)),
    },
    {
      scope_rule: "claim_key" as const,
      value_hmac: redactionHmac(KEY, "claim_key", canon.claim_key("owner.tags", ["B", "a"])),
    },
  ];
  const r = new Redactor(rows, KEY);
  expect(r.claimBlockedAt(E1, "built.year", 1962)).toBe(true);
  expect(r.claimBlockedAt(E2, "built.year", 1962)).toBe(false);
  expect(r.claimBlocked("built.year", 1962)).toBe(false);
  // Another building holding the same value is no leak; the erased one is.
  expect(r.scan({ properties: { _id: E2, "built.year": 1962 } })).toEqual([]);
  expect(r.scan({ properties: { _id: E1, "built.year": 1962 } })).toEqual(["claim_key"]);
  // An object or list value is hashed whole.
  expect(r.scan({ props: { "owner.tags": ["b", "A"] } })).toEqual(["claim_key"]);
  expect(r.scan({ props: { "owner.tags": ["c"] } })).toEqual([]);
});

test("a hidden id left in a plain list is dropped by the firewall", () => {
  const out = applyPrivacyFirewall({ hidden: new Set([A]), capped: new Set() }, { ids: [A, C] });
  expect(out).toEqual({ ids: [C] });
});

test("an empty OPENTOWN_HIGH_WATER_SEQ is no floor, and a bad one is refused", () => {
  const was = process.env.OPENTOWN_HIGH_WATER_SEQ;
  try {
    process.env.OPENTOWN_HIGH_WATER_SEQ = "";
    expect(envHighWaterSeq()).toBeNull();
    process.env.OPENTOWN_HIGH_WATER_SEQ = " 42 ";
    expect(envHighWaterSeq()).toBe("42");
    process.env.OPENTOWN_HIGH_WATER_SEQ = "4x";
    expect(() => envHighWaterSeq()).toThrow(/whole number/);
  } finally {
    if (was === undefined) delete process.env.OPENTOWN_HIGH_WATER_SEQ;
    else process.env.OPENTOWN_HIGH_WATER_SEQ = was;
  }
});

test("a town with redactions and no key stops with a message; one without needs no key", () => {
  const row = { scope_rule: "alias" as const, value_hmac: "a".repeat(64) };
  expect(() => new Redactor([row], undefined)).toThrow(RedactionKeyMissing);
  expect(() => new Redactor([row], undefined)).toThrow(/OPENTOWN_REDACTION_KEY/);
  expect(new Redactor([], undefined).size).toBe(0);
});

const blob = (kind: EmittedBlob["kind"], body: unknown, hash = kind): EmittedBlob => ({
  kind,
  hash,
  text: JSON.stringify(body),
});

test("the canary scan passes clean files and refuses a leaked entity id or redacted token in any kind of file", () => {
  const redactor = new Redactor(
    [
      {
        scope_rule: "address_key",
        value_hmac: redactionHmac(KEY, "address_key", canon.address_key("9 Elm Rd")),
      },
      {
        scope_rule: "claim_key",
        value_hmac: redactionHmac(KEY, "claim_key", canon.claim_key("owner.note", "secret-note")),
      },
    ],
    KEY,
  );
  const opts = { hiddenIds: [A], redactor };
  const kinds = ["live", "history", "past", "overview", "inspect", "timeline", "manifest", "mesh"] as const;
  const clean = kinds.map((k) => blob(k, { rows: [{ _id: C, label: "fine" }] }));
  expect(() => runCanaryScan(clean, opts)).not.toThrow();
  for (const kind of kinds) {
    const others = clean.filter((b) => b.kind !== kind);
    // A hidden entity id, even upper-cased or deep inside a string.
    expect(() =>
      runCanaryScan([...others, blob(kind, { x: { y: [`see ${A.toUpperCase()}`] } })], opts),
    ).toThrow(CanaryLeakError);
    // A redacted address written another way.
    expect(() => runCanaryScan([...others, blob(kind, { label: "9 ELM ROAD" })], opts)).toThrow(
      CanaryLeakError,
    );
    // A redacted key and value pair.
    expect(() =>
      runCanaryScan([...others, blob(kind, { props: { "owner.note": "Secret-Note" } })], opts),
    ).toThrow(/redacted_value/);
  }
  try {
    runCanaryScan([blob("past", { a: A })], opts);
  } catch (e) {
    expect((e as CanaryLeakError).hits[0]).toMatchObject({ kind: "past", what: "hidden_entity", detail: A });
  }
});

test("the purge manifest is sorted, without repeats, and holds only hashes", () => {
  const h1 = "b".repeat(64);
  const h2 = "a".repeat(64);
  expect(JSON.parse(purgeManifest([h1, h2, h1]))).toEqual({ hashes: [h2, h1] });
  expect(JSON.parse(purgeManifest([]))).toEqual({ hashes: [] });
});

// ---------------------------------------------------------------------------------------------
// On a database: Testville
// ---------------------------------------------------------------------------------------------

/** A copy of the Testville pack at a new version, with a hook to edit its data. */
function bumped(version: string, edit: (dir: string) => void = () => {}): string {
  const root = scratch();
  const dir = join(root, "zz-testville");
  cpSync(join(TV, "zz-testville"), dir, { recursive: true });
  const f = join(dir, "pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  m.version = version;
  writeFileSync(f, JSON.stringify(m));
  edit(dir);
  return root;
}

async function ready(label: string) {
  const db = await fresh(label);
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  return db;
}

async function publish(db: TestDb) {
  const out = scratch();
  const r = await publishTown(db.sql, TOWN, localStore(out));
  return { out, r };
}

/** Every blob a publish wrote, as one text per file. */
function blobsOf(out: string): Record<string, string> {
  const dir = join(out, "data/blobs");
  return Object.fromEntries(
    readdirSync(dir).map((f) => [f.replace(/\.(json|bin)$/, ""), readFileSync(join(dir, f), "utf8")]),
  );
}
const allText = (out: string) => Object.values(blobsOf(out)).join("\n");

const entityId = async (db: TestDb, key: string) =>
  (
    await db.sql<{ id: string }[]>`SELECT id FROM entities WHERE town_id = ${TOWN} AND stable_key = ${key}`
  )[0]!.id;

test("a hidden lot stays hidden when a pack mints a new entity inside its fence", async () => {
  const db = await ready("pv_fence");
  const house = await entityId(db, "TV-100");
  await db.sql`INSERT INTO entity_restrictions (town_id, kind, source, spatial_fence)
    SELECT ${TOWN}, 'hidden', 'test', ST_Buffer(rg.geom::geography, 2)::geometry
    FROM resolved_geometry rg WHERE rg.entity_id = ${house}`;
  // A new pack version adds a building on the same ground, under a name the restriction never heard of.
  const next = bumped("1.0.1", (dir) => {
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    const old = gj.features.find((x: { properties: { ref: string } }) => x.properties.ref === "TV-100");
    gj.features.push({ ...old, properties: { ...old.properties, ref: "TV-NEW" } });
    writeFileSync(f, JSON.stringify(gj));
  });
  await syncPacks(db.sql, [CORE, next]);
  await resolveTown(db.sql, TOWN);
  const fresher = await entityId(db, "TV-NEW");
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  expect(policy.hidden.has(house)).toBe(true);
  expect(policy.hidden.has(fresher)).toBe(true);
  const { out } = await publish(db);
  const text = allText(out);
  expect(text).not.toContain(house);
  expect(text).not.toContain(fresher);
  // The rest of the town is still there.
  expect(text).toContain(await entityId(db, "TV-101"));
});

test("where buildings stand is published for the open ones only: a hidden building is in no spot file, so its link reads as an unknown id", async () => {
  const db = await ready("pv_spots");
  const hidden = await entityId(db, "TV-100");
  const shown = await entityId(db, "TV-101");
  await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${hidden}, 'hidden', 'test')`;
  const { out } = await publish(db);
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const live = read("testville/live.json");
  const pyramid = read(read(live.manifest.url).pyramid.url);
  const { chars, shards } = pyramid.spots;
  const spots: Record<string, [number, number]> = {};
  for (const ref of Object.values(shards) as { url: string }[]) Object.assign(spots, read(ref.url));
  expect(spots[shown]).toHaveLength(2);
  expect(spots[hidden]).toBeUndefined();
  expect(Object.keys(shards)).toContain(shown.slice(0, chars));
  for (const ref of Object.values(shards) as { url: string; bytes: number }[])
    expect(ref.bytes).toBeLessThan(100_000);
});

test("a capped lot stays capped for a new entity in its fence, and its successors by replaced_by and split_into", async () => {
  const db = await ready("pv_cap");
  const house = await entityId(db, "TV-100");
  await db.sql`INSERT INTO entity_restrictions (town_id, kind, source, spatial_fence)
    SELECT ${TOWN}, 'detail_cap', 'test', ST_Buffer(rg.geom::geography, 2)::geometry
    FROM resolved_geometry rg WHERE rg.entity_id = ${house}`;
  const mint = async (key: string) =>
    (
      await db.sql<
        { id: string }[]
      >`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
        SELECT ${TOWN}, 'building', ${key}, created_by_pack_version_id FROM entities WHERE id = ${house} RETURNING id`
    )[0]!.id;
  const replaced = await mint("TV-R");
  const splitA = await mint("TV-S1");
  const splitB = await mint("TV-S2");
  const chained = await mint("TV-R2");
  await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${house}, 'detail_cap', 'test')`;
  await db.sql`INSERT INTO entity_lineage (from_entity_id, to_entity_id, kind) VALUES
    (${house}, ${replaced}, 'replaced_by'), (${replaced}, ${chained}, 'replaced_by'),
    (${house}, ${splitA}, 'split_into'), (${house}, ${splitB}, 'split_into')`;
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  for (const id of [house, replaced, chained, splitA, splitB]) expect(policy.capped.has(id)).toBe(true);
  expect(policy.hidden.size).toBe(0);
  // Hidden on top of capped: the strictest applies to the successors too.
  await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${replaced}, 'hidden', 'test')`;
  const stricter = await loadPrivacyPolicy(db.sql, TOWN);
  expect(stricter.hidden.has(replaced)).toBe(true);
  expect(stricter.hidden.has(chained)).toBe(true);
  expect(stricter.capped.has(house)).toBe(true);
  await db.sql`UPDATE entity_restrictions SET active = false WHERE kind = 'hidden'`;
  // The published chunk carries the cap, and no detail beyond massing, for the house in the fence.
  const { out } = await publish(db);
  const feat = Object.values(blobsOf(out))
    .filter((t) => t.startsWith("{"))
    .flatMap((t) => (JSON.parse(t).features ?? []) as { properties?: Record<string, unknown> }[])
    .find((f) => f.properties?._id === house)!;
  expect((feat.properties!._f as Record<string, unknown>).detail_cap).toBe(true);
  expect(feat.properties?.["built.year"]).toBeUndefined();
});

test("a restriction at an address reaches the building that holds it, however the address is written", async () => {
  const db = await ready("pv_address");
  await db.sql`INSERT INTO entity_restrictions (town_id, kind, source, address_key)
    VALUES (${TOWN}, 'hidden', 'test', ${normalizeAddress("1 orchard way.")})`;
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  expect(policy.hidden.has(await entityId(db, "TV-100"))).toBe(true);
  expect(policy.hidden.has(await entityId(db, "TV-101"))).toBe(false);
});

test("retract keeps every earlier state of the town; erase removes the claim and what came from it", async () => {
  const db = await ready("pv_erase");
  const sql = db.sql;
  const house = await entityId(db, "TV-100");
  const [parent] = await sql<{ id: string; seq: string }[]>`SELECT id, asserted_seq::text AS seq FROM claims
    WHERE entity_id = ${house} AND key = 'built.year'`;
  const replay = async (at: string) =>
    (
      await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM claims c WHERE c.id = ${parent!.id} AND c.asserted_seq <= ${at}::bigint
        AND NOT EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id AND r.retracted_seq <= ${at}::bigint)`
    )[0]!.n;

  // retract: the claim is closed at a new beat and still stands before it.
  const r = await retractClaims(sql, { townId: TOWN, claimIds: [parent!.id], reason: "pack dropped it" });
  expect(r.retracted).toBe(1);
  expect(await replay(parent!.seq)).toBe(1);
  expect(await replay((BigInt(r.seq) - 1n).toString())).toBe(1);
  expect(await replay(r.seq)).toBe(0);
  expect((await sql`SELECT 1 FROM claims WHERE id = ${parent!.id}`).length).toBe(1);
  await sql`DELETE FROM claim_retractions WHERE claim_id = ${parent!.id}`;

  // The resolve already derived claims from this one (estimates): they go too, so count them first.
  const [derivedAlready] = await sql<{ n: number }[]>`WITH RECURSIVE walk(claim_id) AS (
      SELECT child_claim_id FROM claim_derivations WHERE parent_claim_id = ${parent!.id}
      UNION
      SELECT d.child_claim_id FROM claim_derivations d JOIN walk w ON d.parent_claim_id = w.claim_id
    ) SELECT count(*)::int AS n FROM walk WHERE claim_id <> ${parent!.id}`;

  // Two generations of derived claims, and a loop back to the parent.
  const derive = async (from: string) =>
    (
      await sql<
        { id: string }[]
      >`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, value_hash, asserted_seq, source_namespace)
        SELECT entity_id, key, value, pack_version_id, 'derived', confidence, value_hash, asserted_seq, 'derived:' || gen_random_uuid() FROM claims WHERE id = ${from}
        RETURNING id`
    )[0]!.id;
  const child = await derive(parent!.id);
  const grandchild = await derive(child);
  await sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id) VALUES
    (${parent!.id}, ${child}), (${child}, ${grandchild}), (${grandchild}, ${parent!.id})`;
  const before = await publish(db);

  // Without the key, erase stops.
  await expect(
    eraseTarget(sql, { townId: TOWN, target: { kind: "claim", claimId: parent!.id }, reason: "r", key: "" }),
  ).rejects.toThrow(RedactionKeyMissing);
  delete process.env.OPENTOWN_REDACTION_KEY;
  await expect(
    eraseTarget(sql, { townId: TOWN, target: { kind: "claim", claimId: parent!.id }, reason: "r" }),
  ).rejects.toThrow(/OPENTOWN_REDACTION_KEY/);
  process.env.OPENTOWN_REDACTION_KEY = KEY;

  const erased = await eraseTarget(sql, {
    townId: TOWN,
    target: { kind: "claim", claimId: parent!.id },
    reason: "privacy request",
  });
  expect(erased.claims).toBe(3 + derivedAlready!.n);
  expect((await sql`SELECT 1 FROM claims WHERE id IN (${parent!.id}, ${child}, ${grandchild})`).length).toBe(
    0,
  );
  expect(
    (
      await sql`SELECT 1 FROM claim_derivations WHERE parent_claim_id IN (${parent!.id}, ${child}, ${grandchild})`
    ).length,
  ).toBe(0);
  // Gone from every replay, early or late.
  expect(await replay(parent!.seq)).toBe(0);

  // Only a keyed hash is kept: no value, no key name, no entity in the row.
  const [red] = await sql`SELECT * FROM claim_redactions WHERE town_id = ${TOWN}`;
  expect(red!.scope_rule).toBe("claim_key");
  expect(red!.value_hmac).toBe(redactionHmac(KEY, "claim_key", canon.claim_at(house, "built.year", 1963)));
  const dump = JSON.stringify(red);
  expect(dump).not.toContain("1963");
  expect(dump).not.toContain("built");
  expect(dump).not.toContain(house);

  // The purge list is exactly the blobs that held the entity, sorted, without repeats.
  // A binary file holds no entity id as text, so the index of which blob is about which entity names it.
  const indexed = new Set(
    (
      await sql<{ blob_hash: string }[]>`SELECT blob_hash FROM artifact_entities WHERE entity_id = ${house}`
    ).map((r) => r.blob_hash),
  );
  const held = Object.entries(blobsOf(before.out))
    .filter(([h, t]) => t.includes(house) || indexed.has(h))
    .map(([h]) => h)
    .sort();
  expect(held.length).toBeGreaterThan(0);
  expect(erased.hashes).toEqual(held);
  expect(JSON.parse(purgeManifest(erased.hashes))).toEqual({ hashes: held });

  // The next resolve and publish carry nothing of it, and the re-imported fact does not come back.
  await syncPacks(sql, [CORE, bumped("1.0.2")]);
  expect((await sql`SELECT 1 FROM claims WHERE entity_id = ${house} AND key = 'built.year'`).length).toBe(0);
  await resolveTown(sql, TOWN);
  const after = await publish(db);
  expect(allText(after.out)).not.toContain('"built.year":1963');
});

test("an erased address stays erased when re-imported as 1 Orchard Way, 1 ORCHARD WAY. or 1 orchard way", async () => {
  const db = await ready("pv_address_erase");
  const sql = db.sql;
  const before = (await sql`SELECT 1 FROM claims WHERE value = '"1 ORCHARD WAY"'::jsonb`).length;
  expect(before).toBeGreaterThan(0);
  const r = await eraseTarget(sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 Orchard Way" },
    includingHomes: true,
    reason: "privacy request",
  });
  expect(r.claims).toBeGreaterThanOrEqual(before);
  expect((await sql`SELECT 1 FROM claims WHERE value = '"1 ORCHARD WAY"'::jsonb`).length).toBe(0);
  const [red] = await sql`SELECT * FROM claim_redactions`;
  expect(red!.scope_rule).toBe("address_key");
  expect(red!.value_hmac).toBe(redactionHmac(KEY, "address_key", canon.address_key("1 ORCHARD WAY.")));
  expect(JSON.stringify(red).toLowerCase()).not.toContain("orchard");

  // The same address written differently in a new pack version: nothing of it comes back.
  const spelled = bumped("1.0.3", (dir) => {
    for (const [file, key, text] of [
      ["addresses.geojson", "full", "1 Orchard Way."],
      ["structures.geojson", "addr", "1 orchard way"],
    ] as const) {
      const f = join(dir, "data", file);
      const gj = JSON.parse(readFileSync(f, "utf8"));
      for (const ft of gj.features) if (/^1 ORCHARD WAY$/.test(ft.properties[key])) ft.properties[key] = text;
      writeFileSync(f, JSON.stringify(gj));
    }
  });
  await syncPacks(sql, [CORE, spelled]);
  const back = await sql<
    { value: string }[]
  >`SELECT value #>> '{}' AS value FROM claims WHERE key = 'address.label'`;
  expect(back.some((c) => normalizeAddress(c.value) === "1 ORCHARD WAY")).toBe(false);
  expect(back.length).toBeGreaterThan(0);
});

test("an erased address on a building with an address point leaves no trace in its homes, and publish still goes", async () => {
  const db = await ready("pv_address_homes");
  const sql = db.sql;
  for (const a of ["9 Orchard Way", "11 Orchard Way"]) {
    await eraseTarget(sql, {
      townId: TOWN,
      target: { kind: "address", address: a },
      includingHomes: true,
      reason: "privacy request",
    });
  }
  await resolveTown(sql, TOWN);
  const after = await publish(db);
  const text = allText(after.out).toUpperCase();
  expect(text).not.toContain("9 ORCHARD WAY");
  expect(text).not.toContain("11 ORCHARD WAY");
  const homes =
    await sql`SELECT 1 FROM claims WHERE key = 'homes' AND value::text ~* '\\m(9|11) ORCHARD WAY'`;
  expect(homes.length).toBe(0);
});

test("a range address point reads as each of its numbers with the street", () => {
  const r = new Redactor(
    [
      {
        scope_rule: "address_key",
        value_hmac: redactionHmac(KEY, "address_key", canon.address_key("13 Orchard Way")),
      },
    ],
    KEY,
  );
  expect(r.addressPointBlocked("11-13 ORCHARD WAY", "11-13", "ORCHARD WAY")).toBe(true);
  expect(r.addressPointBlocked("11 ORCHARD WAY", "11", "ORCHARD WAY")).toBe(false);
  // A bare house number is not mistaken for an erased source id.
  expect(r.scan({ homes: [{ number: "13" }] })).toEqual([]);
  expect(r.claimBlocked("homes", { homes: [{ label: "13 Orchard Way." }] })).toBe(true);
});

test("only erase can delete a claim: any other delete or update stays refused", async () => {
  const db = await ready("pv_append");
  const sql = db.sql;
  await expect(sql`DELETE FROM claims`).rejects.toThrow(/append-only/);
  await expect(sql`DELETE FROM geometry_claims`).rejects.toThrow(/append-only/);
  await expect(sql`DELETE FROM entity_links`).rejects.toThrow(/append-only/);
  await expect(sql`UPDATE claims SET note = 'x'`).rejects.toThrow(/append-only/);
  await expect(sql`TRUNCATE claims CASCADE`).rejects.toThrow(/append-only/);
  // The door opens inside erase's own transaction and no further: a later delete is refused again.
  await eraseTarget(sql, {
    townId: TOWN,
    target: { kind: "claim_key", key: "built.year", value: 1963 },
    reason: "t",
  });
  await expect(sql`DELETE FROM claims`).rejects.toThrow(/append-only/);
  await expect(
    sql.begin(async (tx) => {
      await tx`SELECT set_config('opentown.erasing', 'on', true)`;
      await tx`UPDATE claims SET note = 'x'`;
    }),
  ).rejects.toThrow(/append-only/);
});

test("a publish carrying a redacted value stops before anything is written or flipped", async () => {
  const db = await ready("pv_canary");
  // The redaction list names a value that is still in the town's data: a leak the earlier stages missed.
  await db.sql`INSERT INTO claim_redactions (town_id, value_hmac, scope_rule, reason)
    VALUES (${TOWN}, ${redactionHmac(KEY, "claim_key", canon.claim_key("built.year", 1963))}, 'claim_key', 'test')`;
  const out = scratch();
  await expect(publishTown(db.sql, TOWN, localStore(out))).rejects.toThrow(CanaryLeakError);
  expect(existsSync(join(out, "data/testville/live.json"))).toBe(false);
  expect(existsSync(join(out, "data/blobs"))).toBe(false);
  expect((await db.sql`SELECT 1 FROM releases`).length).toBe(0);
  // The scan needs the key to read the list.
  delete process.env.OPENTOWN_REDACTION_KEY;
  await expect(publishTown(db.sql, TOWN, localStore(scratch()))).rejects.toThrow(/OPENTOWN_REDACTION_KEY/);
});

test("a publish with no redactions needs no key, records which blob holds which entity, and states its high-water mark", async () => {
  const db = await ready("pv_index");
  delete process.env.OPENTOWN_REDACTION_KEY;
  const { out, r } = await publish(db);
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const [top] = await db.sql`SELECT max(seq)::text AS s FROM world_events WHERE town_id = ${TOWN}`;
  expect(live.high_water_seq).toBe(Number(top!.s));
  expect(r.seq).toBe(live.seq);
  const blobs = blobsOf(out);
  const rows = await db.sql<
    { blob_hash: string; artifact_kind: string; min_seq: string }[]
  >`SELECT blob_hash, artifact_kind, min_seq::text FROM artifact_entities WHERE entity_id = ${await entityId(db, "TV-100")}`;
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    // A binary file holds no entity ids as text: only the files that are text can show the id.
    if (existsSync(join(out, "data/blobs", `${row.blob_hash}.json`)))
      expect(blobs[row.blob_hash]).toContain(await entityId(db, "TV-100"));
    expect(["live", "overview", "inspect", "past"]).toContain(row.artifact_kind);
    expect(row.min_seq).toBe(top!.s);
  }
});

test("world event numbers stay above what was published, even after a restore rewinds the counter", async () => {
  const db = await ready("pv_seq");
  const { out } = await publish(db);
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  // A backup restore: the counter is back to the start.
  await db.sql`SELECT setval('world_events_seq', 1, false)`;
  expect(BigInt(await allocateSeq(db.sql))).toBeGreaterThan(BigInt(live.high_water_seq));
  // A floor from the environment, when the database no longer remembers the release.
  process.env.OPENTOWN_HIGH_WATER_SEQ = "5000";
  expect(BigInt(await allocateSeq(db.sql))).toBeGreaterThan(5000n);
  expect(BigInt(await allocateSeq(db.sql, "9000"))).toBeGreaterThan(9000n);
  process.env.OPENTOWN_HIGH_WATER_SEQ = "not a number";
  await expect(allocateSeq(db.sql)).rejects.toThrow(/OPENTOWN_HIGH_WATER_SEQ/);
});

test("loadRedactor reads only hashes from the database", async () => {
  const db = await ready("pv_load");
  await db.sql`INSERT INTO claim_redactions (town_id, value_hmac, scope_rule, reason)
    VALUES (${TOWN}, ${redactionHmac(KEY, "address_key", canon.address_key("5 Oak Ln"))}, 'address_key', 'test')`;
  const red = await loadRedactor(db.sql, TOWN);
  expect(red.addressBlocked("5 OAK LANE")).toBe(true);
  expect(red.addressBlocked("6 Oak Lane")).toBe(false);
  delete process.env.OPENTOWN_REDACTION_KEY;
  await expect(loadRedactor(db.sql, TOWN)).rejects.toThrow(RedactionKeyMissing);
});

const lastInputs = async (db: TestDb) =>
  (
    await db.sql<
      { f: string }[]
    >`SELECT inputs_fingerprint AS f FROM resolve_runs WHERE town_id = ${TOWN} ORDER BY started_at DESC, id DESC LIMIT 1`
  )[0]!.f;

test("a retract, then resolve and publish with no pack bump, re-derives from what is left", async () => {
  const db = await ready("pv_retract_resolve");
  const sql = db.sql;
  const house = await entityId(db, "TV-100");
  const before = await lastInputs(db);
  const [c] = await sql<{ id: string }[]>`SELECT id FROM claims
    WHERE entity_id = ${house} AND key = 'built.year' AND asserted_seq IS NOT NULL LIMIT 1`;
  await retractClaims(sql, { townId: TOWN, claimIds: [c!.id], reason: "pack dropped it" });
  await resolveTown(sql, TOWN);
  expect(await lastInputs(db)).not.toBe(before);
  const [won] = await sql`SELECT 1 FROM resolved WHERE entity_id = ${house} AND key = 'built.year'`;
  expect(won).toBeUndefined();
  await publish(db);
});

test("an erase of one claim, then resolve and publish with no pack bump, keeps the estimates and never re-derives it", async () => {
  const db = await ready("pv_erase_resolve");
  const sql = db.sql;
  const house = await entityId(db, "TV-100");
  const estimates = async () =>
    (
      await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM resolved
        WHERE entity_id = ${house} AND method = 'estimated'`
    )[0]!.n;
  const wonBefore = await estimates();
  const [won] = await sql<{ claim_id: string }[]>`SELECT claim_id FROM resolved
    WHERE entity_id = ${house} AND key = 'address.label'`;
  expect(won).toBeDefined();
  await eraseTarget(sql, {
    townId: TOWN,
    target: { kind: "claim", claimId: won!.claim_id },
    reason: "privacy request",
  });
  // The raw and the derived claim of this value on this building are both gone.
  expect(
    (
      await sql`SELECT 1 FROM claims WHERE entity_id = ${house} AND key = 'address.label' AND value = '"1 ORCHARD WAY"'::jsonb`
    ).length,
  ).toBe(0);
  await resolveTown(sql, TOWN);
  expect(
    (
      await sql`SELECT 1 FROM claims WHERE entity_id = ${house} AND key = 'address.label' AND value = '"1 ORCHARD WAY"'::jsonb`
    ).length,
  ).toBe(0);
  // What was estimated for the building is estimated again.
  expect(await estimates()).toBe(wonBefore);
  const after = await publish(db);
  // "11 ORCHARD WAY" is another home and contains this text, so match the whole quoted label.
  expect(allText(after.out)).not.toContain('"1 ORCHARD WAY"');
});

test("a joined range label is blocked by any one erased number, and a point with no label reads as its number and street", () => {
  expect(addressVariants("11-13 ORCHARD WAY")).toEqual([
    "11-13 ORCHARD WAY",
    "11 ORCHARD WAY",
    "13 ORCHARD WAY",
  ]);
  expect(addressVariants("1 Orchard Way")).toEqual(["1 Orchard Way"]);
  const r = new Redactor(
    [
      {
        scope_rule: "address_key",
        value_hmac: redactionHmac(KEY, "address_key", canon.address_key("11 Orchard Way")),
      },
    ],
    KEY,
  );
  for (const key of ["address.label", "address.number_label", "address.street"])
    expect(r.claimBlocked(key, key === "address.street" ? "x" : "11-13 ORCHARD WAY")).toBe(
      key !== "address.street",
    );
  expect(r.scan({ label: "11-13 ORCHARD WAY" })).toEqual(["address_key"]);
  const pointNoLabel = [
    { key: "address.number_label", value: "4" },
    { key: "address.street", value: "KILN ROAD" },
  ];
  expect(claimsReadAs(normalizeAddress("4 Kiln Rd"), pointNoLabel)).toBe(true);
  expect(
    claimsReadAs(normalizeAddress("13 Orchard Way"), [{ key: "address.label", value: "11-13 ORCHARD WAY" }]),
  ).toBe(true);
  expect(claimsReadAs(normalizeAddress("5 Kiln Rd"), pointNoLabel)).toBe(false);
});

test("an address restriction reaches a range-labelled point and a point with no label", async () => {
  const db = await ready("pv_address_range");
  for (const a of ["11 Orchard Way", "4 Kiln Rd"])
    await db.sql`INSERT INTO entity_restrictions (town_id, kind, source, address_key)
      VALUES (${TOWN}, 'hidden', 'test', ${a})`;
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  expect(policy.hidden.has(await entityId(db, "TV-105"))).toBe(true);
  expect(policy.hidden.has(await entityId(db, "A-K4"))).toBe(true);
});

// ---------------------------------------------------------------------------------------------
// hide and show: a home is kept and kept out of what is published; erase refuses it
// ---------------------------------------------------------------------------------------------

const counts = async (db: TestDb) =>
  (
    await db.sql<{ c: number; g: number; l: number; a: number }[]>`SELECT
      (SELECT count(*)::int FROM claims) AS c, (SELECT count(*)::int FROM geometry_claims) AS g,
      (SELECT count(*)::int FROM entity_links) AS l, (SELECT count(*)::int FROM entity_aliases) AS a`
  )[0]!;

test("hide keeps every claim, outline, link and alias, keeps the home out of every file, and leaves the next door home in", async () => {
  const db = await ready("pv_hide");
  const before = await counts(db);
  const house = await entityId(db, "TV-100");
  const next = await entityId(db, "TV-101");
  const wasIn = (await publish(db)).out;
  const held = Object.entries(blobsOf(wasIn))
    .filter(([, text]) => text.includes(house))
    .map(([h]) => h)
    .sort();
  expect(held.length).toBeGreaterThan(0);
  const r = await hideHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 orchard way." },
    reason: "privacy request",
  });
  expect(r.status).toBe("hidden");
  expect(await counts(db)).toEqual(before);
  const { out } = await publish(db);
  const text = allText(out);
  expect(text).not.toContain(house);
  expect(text).toContain(next);
  // The manifest lists the files that held it; the file is the one erase writes.
  expect(r.hashes).toEqual(expect.arrayContaining(held));
  expect(JSON.parse(purgeManifest(r.hashes))).toEqual({ hashes: r.hashes });
  // Twice changes nothing.
  const again = await hideHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 Orchard Way" },
    reason: "again",
  });
  expect(again.status).toBe("already_hidden");
  expect((await db.sql`SELECT 1 FROM entity_restrictions WHERE source = 'hide'`).length).toBe(
    (await db.sql`SELECT 1 FROM entity_restrictions WHERE source = 'hide' AND active`).length,
  );
});

test("a hidden home stays hidden when a newer building replaces it on the same ground, and the next door home stays published", async () => {
  const db = await ready("pv_hide_ground");
  const house = await entityId(db, "TV-100");
  await hideHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 Orchard Way" },
    reason: "privacy request",
  });
  const newer = bumped("1.0.1", (dir) => {
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    const old = gj.features.find((x: { properties: { ref: string } }) => x.properties.ref === "TV-100");
    gj.features.push({ ...old, properties: { ...old.properties, ref: "TV-NEW", addr: "no address" } });
    writeFileSync(f, JSON.stringify(gj));
  });
  await syncPacks(db.sql, [CORE, newer]);
  await resolveTown(db.sql, TOWN);
  const fresher = await entityId(db, "TV-NEW");
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  expect(policy.hidden.has(house)).toBe(true);
  expect(policy.hidden.has(fresher)).toBe(true);
  expect(policy.hidden.has(await entityId(db, "TV-101"))).toBe(false);
});

test("a hidden home stays hidden when a wider newer building covers all its ground, and the next door home stays published", async () => {
  const db = await ready("pv_hide_wider");
  const house = await entityId(db, "TV-100");
  await hideHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 Orchard Way" },
    reason: "privacy request",
  });
  const newer = bumped("1.0.1", (dir) => {
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    const old = gj.features.find((x: { properties: { ref: string } }) => x.properties.ref === "TV-100");
    const ring = old.geometry.coordinates[0].map(([x, y]: number[]) => [
      x === 174.7788858 ? 174.77902 : x,
      y,
    ]);
    gj.features.push({
      ...old,
      geometry: { ...old.geometry, coordinates: [ring] },
      properties: { ...old.properties, ref: "TV-NEW", addr: "no address" },
    });
    writeFileSync(f, JSON.stringify(gj));
  });
  await syncPacks(db.sql, [CORE, newer]);
  await resolveTown(db.sql, TOWN);
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  expect(policy.hidden.has(house)).toBe(true);
  expect(policy.hidden.has(await entityId(db, "TV-NEW"))).toBe(true);
  expect(policy.hidden.has(await entityId(db, "TV-101"))).toBe(false);
});

test("hide by address takes its homes from what is resolved: a house that once carried the address by mistake stays published", async () => {
  const db = await fresh("pv_hide_corrected");
  const edit = (version: string, addr: string) =>
    bumped(version, (dir) => {
      const f = join(dir, "data/structures.geojson");
      const gj = JSON.parse(readFileSync(f, "utf8"));
      gj.features.find(
        (x: { properties: { ref: string } }) => x.properties.ref === "TV-102",
      ).properties.addr = addr;
      writeFileSync(f, JSON.stringify(gj));
    });
  await syncPacks(db.sql, [CORE, edit("1.0.1", "7 ORCHARD WAY")]);
  await syncPacks(db.sql, [CORE, edit("1.0.2", "5 ORCHARD WAY")]);
  await resolveTown(db.sql, TOWN);
  const r = await hideHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "7 Orchard Way" },
    reason: "privacy request",
  });
  // The building and its address point read as the address now; the house that once carried it does not.
  expect(r.entityIds).toEqual([await entityId(db, "TV-103"), await entityId(db, "A-7")].sort());
  expect((await loadPrivacyPolicy(db.sql, TOWN)).hidden.has(await entityId(db, "TV-102"))).toBe(false);
});

test("hide by address stops for a building of two flats unless the whole building is asked for, and a flat can be named", async () => {
  const db = await ready("pv_hide_flats");
  const before = await counts(db);
  const asked = { townId: TOWN, reason: "privacy request" };
  const stopped = await hideHome(db.sql, { ...asked, target: { kind: "address", address: "8 Orchard Way" } });
  expect(stopped.status).toBe("others_in_building");
  if (stopped.status !== "others_in_building") throw new Error("unreachable");
  expect(stopped.others.length).toBe(2);
  const oneFlat = await hideHome(db.sql, {
    ...asked,
    target: { kind: "address", address: "8 Orchard Way Unit 1" },
  });
  expect(oneFlat.status).toBe("others_in_building");
  if (oneFlat.status !== "others_in_building") throw new Error("unreachable");
  expect(oneFlat.others.length).toBe(1);
  await expect(
    hideHome(db.sql, { ...asked, target: { kind: "address", address: "8 Orchard Way Unit 9" } }),
  ).rejects.toThrow(/nothing in town/);
  expect((await db.sql`SELECT 1 FROM entity_restrictions WHERE source = 'hide'`).length).toBe(0);
  const whole = await hideHome(db.sql, {
    ...asked,
    target: { kind: "address", address: "8 Orchard Way" },
    wholeBuilding: true,
  });
  expect(whole.status).toBe("hidden");
  expect(await counts(db)).toEqual(before);
});

/** The source id a flat of 8 Orchard Way carries: the alias a person would give to name that one home. */
const flatAlias = async (db: TestDb, unit: string) => {
  const [c] = await db.sql<
    { ns: string; ext: string }[]
  >`SELECT c.source_namespace AS ns, c.external_id AS ext
    FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${TOWN} AND e.kind = 'home'
    WHERE c.key = 'home.unit' AND c.value #>> '{}' = ${unit} AND c.external_id IS NOT NULL LIMIT 1`;
  return { kind: "alias", namespace: c!.ns, externalId: c!.ext } as const;
};

test("hide by source id stops when the building holds other homes, lists them, and --whole-building hides them all", async () => {
  const db = await ready("pv_hide_building");
  const before = await counts(db);
  const alias = await flatAlias(db, "1");
  const stopped = await hideHome(db.sql, { townId: TOWN, target: alias, reason: "privacy request" });
  expect(stopped.status).toBe("others_in_building");
  if (stopped.status !== "others_in_building") throw new Error("unreachable");
  expect(stopped.others.length).toBeGreaterThan(0);
  expect((await db.sql`SELECT 1 FROM entity_restrictions WHERE source = 'hide'`).length).toBe(0);
  const whole = await hideHome(db.sql, {
    townId: TOWN,
    target: alias,
    reason: "privacy request",
    wholeBuilding: true,
  });
  expect(whole.status).toBe("hidden");
  const policy = await loadPrivacyPolicy(db.sql, TOWN);
  for (const o of stopped.others) expect(policy.hidden.has(o.id)).toBe(true);
  expect(await counts(db)).toEqual(before);
});

test("show switches a hidden home back on with every fact, and leaves out a file that still holds another hidden home", async () => {
  const db = await ready("pv_show");
  const house = await entityId(db, "TV-100");
  const never = await showHome(db.sql, {
    townId: TOWN,
    target: { kind: "address", address: "1 Orchard Way" },
  });
  expect(never.status).toBe("not_hidden");
  const first = { kind: "address", address: "1 Orchard Way" } as const;
  const second = { kind: "address", address: "3 Orchard Way" } as const;
  const shownBefore = allText((await publish(db)).out);
  const blobsBefore = blobsOf((await publish(db)).out);
  await hideHome(db.sql, { townId: TOWN, target: first, reason: "privacy request" });
  await hideHome(db.sql, { townId: TOWN, target: second, reason: "privacy request" });
  const r = await showHome(db.sql, { townId: TOWN, target: first });
  expect(r.status).toBe("shown");
  const stillHidden = await entityId(db, "TV-101");
  // No file offered again holds the home that is still hidden.
  expect(r.hashes.length).toBeGreaterThan(0);
  for (const h of r.hashes) {
    expect(blobsBefore[h]).toBeDefined();
    expect(blobsBefore[h]).not.toContain(stillHidden);
  }
  expect((await showHome(db.sql, { townId: TOWN, target: first })).status).toBe("not_hidden");
  const text = allText((await publish(db)).out);
  expect(text).toContain(house);
  expect(text).not.toContain(stillHidden);
  expect(shownBefore).toContain(house);
});

test("erase refuses a home, a building and an address, deletes nothing, and names hide; a single claim still erases", async () => {
  const db = await ready("pv_erase_refused");
  const before = await counts(db);
  const reason = "privacy request";
  await expect(
    eraseTarget(db.sql, { townId: TOWN, target: { kind: "address", address: "1 Orchard Way" }, reason }),
  ).rejects.toThrow(/opentown hide/);
  // A home and a building, each named by the source id its own claims carry.
  const [building] = await db.sql<
    { ns: string; ext: string }[]
  >`SELECT c.source_namespace AS ns, c.external_id AS ext
    FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${TOWN} AND e.kind = 'building'
    WHERE c.external_id IS NOT NULL AND c.source_namespace IS NOT NULL LIMIT 1`;
  const named = [
    await flatAlias(db, "1"),
    { kind: "alias", namespace: building!.ns, externalId: building!.ext } as const,
  ];
  for (const target of named)
    await expect(eraseTarget(db.sql, { townId: TOWN, target, reason })).rejects.toBeInstanceOf(
      EraseRefusedError,
    );
  expect(await counts(db)).toEqual(before);
  const [c] = await db.sql<{ id: string }[]>`SELECT id FROM claims WHERE key = 'built.year' LIMIT 1`;
  const ok = await eraseTarget(db.sql, { townId: TOWN, target: { kind: "claim", claimId: c!.id }, reason });
  expect(ok.claims).toBeGreaterThan(0);
});
