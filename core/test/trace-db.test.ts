// Where each current fact came from, in the invented town: every estimate names its inputs and its
// method, a second resolve writes nothing, `trace` counts and lists, and publish refuses an untraceable
// fact. Needs a database (the pull request's check has one). One database for the file: the last test
// changes it, so it stays last.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";
import { INPUTS_MARK, linkTrace, traceReport, untracedFacts } from "../src/trace";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
let db: TestDb;
let townId: string;
beforeAll(async () => {
  db = await freshDatabase("trace");
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
  const [town] = await db.sql<{ id: string }[]>`SELECT id FROM towns WHERE slug = ${TOWN} OR id = ${TOWN}`;
  townId = town!.id;
});
afterAll(async () => {
  await db?.drop();
});

test("every estimate names its inputs and method, and a second resolve writes no claim", async () => {
  const bad = await db.sql<{ key: string }[]>`
    SELECT c.key FROM claims c JOIN pack_versions v ON v.id = c.pack_version_id
    JOIN packs p ON p.id = v.pack_id AND p.name = 'core-estimates'
    WHERE c.value <> 'null'::jsonb AND (c.note IS NULL OR c.recipe_version IS NULL
      OR c.note NOT LIKE ${`%${INPUTS_MARK}%`} OR c.recipe_version NOT LIKE 'estimate:%')`;
  expect(bad.length).toBe(0);
  const [before] = await db.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM claims`;
  await resolveTown(db.sql, TOWN);
  const [after] = await db.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM claims`;
  expect(after!.n).toBe(before!.n);
});

test("an estimate's note counts the inputs it has in claim_derivations, and one with none says so", async () => {
  const rows = await db.sql<{ note: string; edges: number }[]>`
    SELECT c.note, (SELECT count(*)::int FROM claim_derivations d WHERE d.child_claim_id = c.id) AS edges
    FROM claims c JOIN pack_versions v ON v.id = c.pack_version_id
    JOIN packs p ON p.id = v.pack_id AND p.name = 'core-estimates'
    WHERE c.value <> 'null'::jsonb`;
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    const named = /; inputs: (\d+) facts? \(see claim_derivations\)/.exec(r.note);
    if (named) expect(r.edges).toBe(Number(named[1]));
    else expect(r.edges).toBe(0);
  }
  expect(rows.some((r) => r.note.includes("nothing about this building"))).toBe(true);
});

test("trace counts current facts by kind and lists none untraced, with links by pack", async () => {
  const r = await traceReport(db.sql, townId);
  expect(r.lines.length).toBeGreaterThan(0);
  for (const l of r.lines) {
    expect(l.with_true_date + l.with_unknown_date).toBe(l.facts);
    expect(l.untraced).toBe(0);
  }
  expect(r.untraced.length).toBe(0);
  const links = await linkTrace(db.sql, townId);
  expect(links.length).toBeGreaterThan(0);
  expect(links.some((l) => l.sources.length > 0)).toBe(true);
});

test("publish refuses a current fact with neither a source nor inputs, and goes ahead once it has one", async () => {
  const out = mkdtempSync(join(tmpdir(), "trace-"));
  try {
    // A fresh estimate claim with no source, no inputs and no note, made the current one for its key.
    const [one] = await db.sql<{ claim_id: string }[]>`
      SELECT r.claim_id FROM resolved r JOIN claims c ON c.id = r.claim_id
      JOIN pack_versions v ON v.id = c.pack_version_id JOIN packs p ON p.id = v.pack_id AND p.name = 'core-estimates'
      ORDER BY r.entity_id, r.key LIMIT 1`;
    const [bare] = await db.sql<{ id: string }[]>`
      INSERT INTO claims (id, entity_id, key, value, pack_version_id, method, confidence, note, source_id, as_of,
        value_hash, base_value_hash, recipe_version, asserted_seq, source_namespace, external_id)
      SELECT gen_random_uuid(), entity_id, key, value, pack_version_id, method, confidence, NULL, NULL, as_of,
        value_hash, base_value_hash, NULL, NULL, 'test:bare', external_id
      FROM claims WHERE id = ${one!.claim_id} RETURNING id`;
    await db.sql`UPDATE resolved SET claim_id = ${bare!.id} WHERE claim_id = ${one!.claim_id}`;
    expect((await untracedFacts(db.sql, townId, 5)).total).toBe(1);
    await expect(publishTown(db.sql, townId, localStore(out))).rejects.toThrow(/neither a source nor/);
    // Naming an input for it makes it traceable.
    await db.sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id) VALUES (${one!.claim_id}, ${bare!.id})`;
    expect((await untracedFacts(db.sql, townId, 5)).total).toBe(0);
    await publishTown(db.sql, townId, localStore(out));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
