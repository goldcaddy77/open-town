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
  expect(rows.map((r) => r.tag)).toEqual(["0000_init", "0001_claims_append_only", "0002_claims_no_truncate"]);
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
  expect(sql`UPDATE claims SET value = '"y"' WHERE id = ${c!.id}`).rejects.toThrow(/append-only/);
  expect(sql`DELETE FROM claims WHERE id = ${c!.id}`).rejects.toThrow(/append-only/);
});

test("destructive helpers refuse non-test databases", () => {
  expect(() => assertTestDatabase("postgres://h/opentown")).toThrow(/not a _test/);
  expect(() => assertTestDatabase("postgres://h/opentown_x_test")).not.toThrow();
});
