import { afterAll, beforeAll, expect, test } from "bun:test";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { assertTestDatabase, migrate } from "../src/db";

let db: TestDb;
beforeAll(async () => {
  db = await freshDatabase("db");
});
afterAll(() => db?.drop());

test("migrations apply once by content hash", async () => {
  expect(await migrate(db.sql)).toEqual([]);
  const rows = await db.sql`SELECT tag FROM opentown_migrations ORDER BY tag`;
  expect(rows.map((r) => r.tag)).toEqual([
    "0000_init",
    "0001_claims_append_only",
    "0002_claims_no_truncate",
    "0003_estimate_cleanup",
    "0004_rename_core_street",
    "0005_merge_entries",
    "0006_story_spine",
    "0007_identity_lineage",
    "0008_privacy_firewall",
    "0009_resolved_geometry_claim_index",
    "0010_suppressed_overlap",
    "0011_entity_links_arrival",
    "0012_resolved_geometry_geography_index",
  ]);
  const [pg] = await db.sql`SELECT postgis_version() AS v`;
  expect(pg!.v).toBeTruthy();
});

test("claims refuse update and delete", async () => {
  const sql = db.sql;
  const [p] = await sql`INSERT INTO packs (name, kind, title) VALUES ('p', 'core', 'P') RETURNING id`;
  const [v] =
    await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256)
    VALUES (${p!.id}, '1.0.0', '{}', 'x', 'x') RETURNING id`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-t', 't', 'T', 'R', 'ZZ', 32760, 'none')`;
  const [e] = await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
    VALUES ('zz-t', 'thing', 'a', ${v!.id}) RETURNING id`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id)
    VALUES ('name', 'string', 'Name', ${p!.id})`;
  const [c] = await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
    VALUES (${e!.id}, 'name', '"x"', ${v!.id}, 'recorded', 'high') RETURNING id`;
  await expect(sql`UPDATE claims SET value = '"y"' WHERE id = ${c!.id}`).rejects.toThrow(/append-only/);
  await expect(sql`DELETE FROM claims WHERE id = ${c!.id}`).rejects.toThrow(/append-only/);
});

test("destructive helpers refuse non-test databases", () => {
  expect(() => assertTestDatabase("postgres://h/opentown")).toThrow(/not a _test/);
  expect(() => assertTestDatabase("postgres://h/opentown_x_test")).not.toThrow();
});

test("cleanup deletes only superseded estimate claims and keeps pinned ones", async () => {
  const sql = db.sql;
  const { cleanEstimates } = await import("../src/estimate-cleanup");
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('core-estimates', 'core', 'Estimates') RETURNING id`;
  const [v] =
    await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256)
    VALUES (${p!.id}, '1.0.0', '{}', 'e', 'e') RETURNING id`;
  const [o] = await sql`SELECT id FROM packs WHERE name = 'p'`;
  const [ov] = await sql`SELECT id FROM pack_versions WHERE pack_id = ${o!.id}`;
  const [ent] = await sql`SELECT id FROM entities WHERE stable_key = 'a'`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id)
    VALUES ('est', 'string', 'Est', ${p!.id})`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-u', 'u', 'U', 'R', 'ZZ', 32760, 'none')`;
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence, enabled)
    VALUES ('zz-u', ${p!.id}, ${v!.id}, 1, true)`;
  const add = async (value: string) =>
    (
      await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
      VALUES (${ent!.id}, 'est', ${value}::jsonb, ${v!.id}, 'estimated', 'low') RETURNING id`
    )[0]!.id as string;
  const old = await add('"a"');
  const pinned = await add('"b"');
  const live = await add('"c"');
  await sql`INSERT INTO resolution_pins (entity_id, key, claim_id, reason) VALUES (${ent!.id}, 'est', ${pinned}, 'test')`;

  const dry = await cleanEstimates(sql, false);
  expect(dry.deleted).toBe(1);
  expect((await sql`SELECT id FROM claims WHERE id = ${old}`).length).toBe(1);

  const done = await cleanEstimates(sql, true);
  expect(done.deleted).toBe(1);
  const left = (await sql`SELECT id FROM claims WHERE pack_version_id = ${v!.id}`).map((r) => r.id);
  expect(left.sort()).toEqual([pinned, live].sort());

  // A claim of another pack is never deletable, even with the cleanup setting on.
  const [other] = await sql`SELECT id FROM claims WHERE pack_version_id = ${ov!.id}`;
  await expect(
    sql.begin(async (tx) => {
      await tx`SELECT set_config('opentown.estimate_cleanup', 'on', true)`;
      await tx`DELETE FROM claims WHERE id = ${other!.id}`;
    }),
  ).rejects.toThrow(/append-only/);
});

test("a database that synced core-street upgrades to street-keys in place", async () => {
  const sql = db.sql;
  await sql`DELETE FROM opentown_migrations WHERE tag = '0004_rename_core_street'`;
  await sql`INSERT INTO packs (name, kind, title) VALUES ('core-street', 'core', 'Street')`;
  expect(await migrate(sql)).toEqual(["0004_rename_core_street"]);
  const rows = await sql`SELECT name FROM packs WHERE name IN ('core-street', 'street-keys')`;
  expect(rows.map((r) => r.name)).toEqual(["street-keys"]);
});
