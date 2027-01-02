// The town scorecard in the invented town: each kind of miss is planted and counted, the list names it,
// a suppressed or ended thing is left out, the command writes nothing, and the JSON has the same keys on
// every run. Needs a database (the pull request's check has one). One database for the file; the
// tests run in order and the last one empties the town's misses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { linkOpen } from "../src/db/intervals";
import { flaggedReport, formatScorecard, type Scorecard, scorecard, scorecardKeys } from "../src/report";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
const BUILDING = "unjoined:building:on_parcel:parcel";
const ADDRESS = "unjoined:address:contains:building";
const HOME = "unjoined:home:has_record:building";
const LINK = "disputed_link:on_parcel";
let db: TestDb;
let townId: string;
let versionId: string;
let baseline: Scorecard;
let disputedValue = "";
let claimShape: { key: string; method: string; confidence: string };
const planted = { building: "ZZ-SC-BUILDING", address: "ZZ-SC-ADDRESS", home: "ZZ-SC-HOME" };

beforeAll(async () => {
  db = await freshDatabase("scorecard");
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
  townId = (await db.sql<{ id: string }[]>`SELECT id FROM towns WHERE slug = ${TOWN} OR id = ${TOWN}`)[0]!.id;
  // A version of a pack the town has on, that is not a seeder: what a planted thing's fact is asserted by.
  versionId = (
    await db.sql<{ id: string }[]>`
      SELECT tp.active_version_id AS id FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
      WHERE tp.town_id = ${townId} AND tp.enabled AND p.name NOT IN ('core-derived', 'core-estimates')
      AND tp.active_version_id IS NOT NULL ORDER BY p.name LIMIT 1`
  )[0]!.id;
  const [shape] = await db.sql<{ key: string; method: string; confidence: string }[]>`
    SELECT key, method, confidence FROM claims WHERE key NOT IN ('thing.present', 'building.standing')
    ORDER BY key LIMIT 1`;
  claimShape = shape!;
  baseline = await scorecard(db.sql, townId);
});
afterAll(async () => {
  await db?.drop();
});

const keysOf = async (name: string) => (await scorecardKeys(db.sql, townId, name, 1000))!.keys;
/** Links are append-only: the guard steps aside for one statement in its own transaction, then is back. */
const setLinkConfidence = (where: string, id: string | null, confidence: string) =>
  db.sql.begin(async (tx) => {
    await tx.unsafe("ALTER TABLE entity_links DISABLE TRIGGER entity_links_append_only");
    if (id) await tx`UPDATE entity_links SET confidence = ${confidence} WHERE id = ${id}`;
    else await tx`UPDATE entity_links SET confidence = ${confidence} WHERE confidence = ${where}`;
    await tx.unsafe("ALTER TABLE entity_links ENABLE TRIGGER entity_links_append_only");
  });
/** A thing that stands: a row, and one current claim of a pack the town has on (a thing with none is gone). */
const plant = async (kind: string, stableKey: string) => {
  const [e] = await db.sql<{ id: string }[]>`
    INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
    VALUES (${townId}, ${kind}, ${stableKey}, ${versionId}) RETURNING id`;
  await db.sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, asserted_seq)
    VALUES (${e!.id}, ${claimShape.key}, '"x"'::jsonb, ${versionId}, ${claimShape.method}, ${claimShape.confidence}, 1)`;
};
/** What ingest writes when a source drops a record: its claim is closed and nothing else. */
const dropRecord = (stableKey: string) => db.sql`
  INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
  SELECT c.id, 2, 'dropped', ${versionId} FROM claims c JOIN entities e ON e.id = c.entity_id
  WHERE e.town_id = ${townId} AND e.stable_key = ${stableKey}`;

test("a building with no parcel, an address in no building, a home with no building, a disputed link and a disputed value are each counted once and listed", async () => {
  await plant("building", planted.building);
  await plant("address", planted.address);
  await plant("home", planted.home);
  const [link] = await db.sql<{ id: string; from_key: string; to_key: string }[]>`
    SELECT l.id, f.stable_key AS from_key, t.stable_key AS to_key FROM entity_links l
    JOIN entities f ON f.id = l.from_entity_id AND f.town_id = ${townId} AND f.valid_to_window IS NULL AND f.suppressed_by IS NULL
    JOIN entities t ON t.id = l.to_entity_id AND t.valid_to_window IS NULL AND t.suppressed_by IS NULL
    WHERE l.rel = 'on_parcel' AND l.confidence <> 'disputed' AND l.asserted_seq IS NOT NULL AND ${linkOpen(db.sql, "l")}
    ORDER BY l.id LIMIT 1`;
  expect(link).toBeDefined();
  await setLinkConfidence("", link!.id, "disputed");
  const [value] = await db.sql<{ entity_id: string; key: string; stable_key: string }[]>`
    SELECT r.entity_id, r.key, e.stable_key FROM resolved r JOIN entities e ON e.id = r.entity_id
    AND e.town_id = ${townId} AND e.valid_to_window IS NULL AND e.suppressed_by IS NULL
    WHERE r.confidence <> 'disputed' ORDER BY e.stable_key, r.key LIMIT 1`;
  await db.sql`UPDATE resolved SET confidence = 'disputed' WHERE entity_id = ${value!.entity_id} AND key = ${value!.key}`;
  disputedValue = `disputed_value:${value!.key}`;

  const card = await scorecard(db.sql, townId);
  const added = (name: string) => card.counts[name]!.count - baseline.counts[name]!.count;
  expect([BUILDING, ADDRESS, HOME, LINK, disputedValue].map(added)).toEqual([1, 1, 1, 1, 1]);
  // Nothing else moved: every other count is what it was.
  for (const [name, line] of Object.entries(card.counts))
    if (![BUILDING, ADDRESS, HOME, LINK, disputedValue].includes(name))
      expect(line.count).toBe(baseline.counts[name]!.count);
  // Each count reads as a share: the total of its kind grew by the thing planted.
  expect(card.counts[BUILDING]!.of).toBe(baseline.counts[BUILDING]!.of + 1);
  expect(card.totals.home).toBe(baseline.totals.home! + 1);
  expect(await keysOf(BUILDING)).toContain(planted.building);
  expect(await keysOf(ADDRESS)).toContain(planted.address);
  expect(await keysOf(HOME)).toContain(planted.home);
  expect(await keysOf(disputedValue)).toContain(value!.stable_key);
  expect(await keysOf(LINK)).toEqual([`${link!.from_key} -> ${link!.to_key}`]);
});

test("a name the scorecard does not have is refused, and a list stops at its limit", async () => {
  expect(await scorecardKeys(db.sql, townId, "unjoined:nothing:on_parcel:here", 5)).toBeNull();
  const one = await scorecardKeys(db.sql, townId, BUILDING, 1);
  expect(one!.keys.length).toBe(1);
  expect(one!.count).toBeGreaterThanOrEqual(1);
});

test("the packs can name an attribute to split a kind by, and the parts add up to the count", async () => {
  await db.sql`UPDATE pack_versions SET manifest = jsonb_set(manifest, '{settings}',
    COALESCE(manifest->'settings', '{}'::jsonb) || '{"scorecard.split_by": {"address": "address.street"}}'::jsonb)
    WHERE id IN (SELECT tp.active_version_id FROM town_packs tp WHERE tp.town_id = ${townId}) AND manifest->>'kind' = 'town'`;
  const line = (await scorecard(db.sql, townId)).counts[ADDRESS]!;
  expect(line.by_kind).toBeDefined();
  expect(line.by_kind!.unknown).toBeGreaterThanOrEqual(1);
  // Every value the attribute has is a key, even where none miss, so two runs have the same keys.
  expect(Object.keys(line.by_kind!).length).toBeGreaterThan(1);
  expect(Object.values(line.by_kind!).reduce((a, b) => a + b, 0)).toBe(line.count);
  expect(formatScorecard(await scorecard(db.sql, townId))).toContain("unknown:");
});

/** Every row of every table, as one digest per table. */
async function snapshot(): Promise<Record<string, string>> {
  const tables = await db.sql<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name`;
  const out: Record<string, string> = {};
  for (const { table_name } of tables) {
    const [r] = await db.sql.unsafe(
      `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(x::text, ',' ORDER BY x::text)), '') AS d FROM "${table_name}" x`,
    );
    out[table_name] = r!.d;
  }
  return out;
}

test("the scorecard and every list write nothing to the database", async () => {
  const before = await snapshot();
  await scorecard(db.sql, townId);
  for (const name of Object.keys(baseline.counts)) await scorecardKeys(db.sql, townId, name, 10);
  expect(await snapshot()).toEqual(before);
});

test("the JSON has the same keys on every run, and the same whole when nothing changed", async () => {
  const a = JSON.stringify(await scorecard(db.sql, townId));
  const b = JSON.stringify(await scorecard(db.sql, townId));
  expect(b).toBe(a);
  // The keys come from what the packs declare, not from what the data holds: the same before and after planting.
  expect(Object.keys(JSON.parse(a).counts)).toEqual(Object.keys(baseline.counts));
  expect(Object.keys(JSON.parse(a).totals)).toEqual(Object.keys(baseline.totals));
  expect(Object.keys(JSON.parse(a))).toEqual(["town", "totals", "counts"]);
});

test("a suppressed thing and a record its source dropped are not counted", async () => {
  const before = await scorecard(db.sql, townId);
  const [other] = await db.sql<{ id: string }[]>`
    SELECT id FROM entities WHERE town_id = ${townId} AND kind = 'building' AND stable_key <> ${planted.building}
    ORDER BY stable_key LIMIT 1`;
  await db.sql`UPDATE entities SET suppressed_by = ${other!.id} WHERE town_id = ${townId} AND stable_key = ${planted.building}`;
  await dropRecord(planted.address);
  const after = await scorecard(db.sql, townId);
  expect(after.counts[BUILDING]!.count).toBe(before.counts[BUILDING]!.count - 1);
  expect(after.counts[ADDRESS]!.count).toBe(before.counts[ADDRESS]!.count - 1);
  expect(after.totals.building).toBe(before.totals.building! - 1);
  expect(after.totals.address).toBe(before.totals.address! - 1);
  expect(await keysOf(BUILDING)).not.toContain(planted.building);
  expect(await keysOf(ADDRESS)).not.toContain(planted.address);
});

test("a thing resolved as gone is left out of its total and its unjoined count", async () => {
  const before = await scorecard(db.sql, townId);
  await plant("building", "ZZ-SC-GONE");
  const standing = await scorecard(db.sql, townId);
  expect(standing.totals.building).toBe(before.totals.building! + 1);
  expect(standing.counts[BUILDING]!.count).toBe(before.counts[BUILDING]!.count + 1);
  // The resolved fact `building.standing = false`, reusing an existing claim and run.
  await db.sql`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, resolve_run_id)
    SELECT e.id, 'building.standing', r.claim_id, 'false'::jsonb, r.method, r.confidence, r.resolve_run_id
    FROM entities e, (SELECT * FROM resolved LIMIT 1) r WHERE e.town_id = ${townId} AND e.stable_key = 'ZZ-SC-GONE'`;
  const gone = await scorecard(db.sql, townId);
  expect(gone.totals.building).toBe(before.totals.building!);
  expect(gone.counts[BUILDING]!.count).toBe(before.counts[BUILDING]!.count);
  expect(await keysOf(BUILDING)).not.toContain("ZZ-SC-GONE");
  // The same for `thing.present = false`.
  await plant("building", "ZZ-SC-ABSENT");
  await db.sql`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, resolve_run_id)
    SELECT e.id, 'thing.present', r.claim_id, 'false'::jsonb, r.method, r.confidence, r.resolve_run_id
    FROM entities e, (SELECT * FROM resolved LIMIT 1) r WHERE e.town_id = ${townId} AND e.stable_key = 'ZZ-SC-ABSENT'`;
  expect((await scorecard(db.sql, townId)).totals.building).toBe(before.totals.building!);
});

test("a real record its source drops loses its claims and its outline, and leaves the total after a resolve", async () => {
  const before = await scorecard(db.sql, townId);
  const [record] = await db.sql<{ id: string; stable_key: string }[]>`
    SELECT e.id, e.stable_key FROM entities e JOIN resolved_geometry g ON g.entity_id = e.id
    WHERE e.town_id = ${townId} AND e.kind = 'address' AND e.stable_key NOT LIKE 'ZZ-SC-%'
      AND e.valid_to_window IS NULL AND e.suppressed_by IS NULL ORDER BY e.stable_key LIMIT 1`;
  expect(record).toBeDefined();
  await db.sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT c.id, 1000000, 'dropped', ${versionId} FROM claims c WHERE c.entity_id = ${record!.id}
    ON CONFLICT DO NOTHING`;
  await db.sql`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
    SELECT g.id, 1000000, 'dropped', ${versionId} FROM geometry_claims g WHERE g.entity_id = ${record!.id}
    ON CONFLICT DO NOTHING`;
  await resolveTown(db.sql, TOWN);
  const [left] = await db.sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM resolved_geometry WHERE entity_id = ${record!.id}`;
  expect(left!.n).toBe(0);
  expect((await scorecard(db.sql, townId)).totals.address).toBe(before.totals.address! - 1);
});

test("a hand-set top below the eave is listed by the flagged report", async () => {
  const [row] = await db.sql<{ entity_id: string; key: string; stable_key: string; value: number }[]>`
    SELECT r.entity_id, r.key, e.stable_key, (r.value #>> '{}')::float8 AS value FROM resolved r
    JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    WHERE r.key = 'height.top_elevation_m' ORDER BY e.stable_key LIMIT 1`;
  expect(row).toBeDefined();
  expect((await flaggedReport(db.sql, townId)).replaced_tops).toEqual([]);
  await db.sql`UPDATE resolved SET flags = '{"why": "below_eave", "set_value": 1.5}'::jsonb
    WHERE entity_id = ${row!.entity_id} AND key = ${row!.key}`;
  expect((await flaggedReport(db.sql, townId)).replaced_tops).toEqual([
    { stable_key: row!.stable_key, key: row!.key, set_value: 1.5, value: row!.value },
  ]);
});

test("a town with none of those misses scores zero on every count", async () => {
  // End every thing any count names, and again while that leaves new misses (an ended building orphans its addresses).
  const misses = async () =>
    Object.entries((await scorecard(db.sql, townId)).counts).filter(([, l]) => l.count > 0);
  for (let pass = 0; pass < 10 && (await misses()).length; pass++) {
    await setLinkConfidence("disputed", null, "high");
    for (const [name] of await misses())
      for (const key of (await scorecardKeys(db.sql, townId, name, 100000))!.keys)
        await db.sql`UPDATE entities SET valid_to_window = daterange('2020-01-01', '2020-01-01', '[]')
          WHERE town_id = ${townId} AND stable_key = ${key}`;
  }
  const card = await scorecard(db.sql, townId);
  expect(Object.keys(card.counts).length).toBeGreaterThan(0);
  for (const [name, line] of Object.entries(card.counts)) expect([name, line.count]).toEqual([name, 0]);
});
