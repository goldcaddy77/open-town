// The data half of the steel thread on Testville: sync, resolve and publish from an empty database.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { revokePackVersion, syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
let db: TestDb;
let out: string;

beforeAll(async () => {
  db = await freshDatabase("pipeline");
  out = mkdtempSync(join(tmpdir(), "opentown-"));
  made.push(out);
});
const made: string[] = [];
afterAll(async () => {
  await db?.drop();
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

test("sync installs packs, ingests the town clipped to its boundary, and is idempotent", async () => {
  const r = await syncPacks(db.sql, PACKS);
  expect(r.installed).toContain("zz-testville@1.0.0");
  const counts = r.ingested.find((i) => i.pack === "zz-testville")!.counts;
  // 29 structures in the file, one outside the boundary.
  expect(counts.structures).toBe(28);
  const again = await syncPacks(db.sql, PACKS);
  expect(again.installed).toEqual([]);
  expect(again.ingested).toEqual([]);
  // The planner sees fresh rows before linking (a fresh town took minutes without this).
  const [st] = await db.sql`SELECT last_analyze FROM pg_stat_user_tables WHERE relname = 'claims'`;
  expect(st!.last_analyze).not.toBeNull();
  const [src] = await db.sql`SELECT field_allowlist FROM sources WHERE key = 'structures'`;
  expect(src!.field_allowlist).toEqual(["addr", "built", "eaves_m", "ground_m", "kind", "peak_m", "ref"]);
});

test("resolve keeps measured heights and adds labelled estimates", async () => {
  const r = await resolveTown(db.sql, TOWN);
  expect(r.entities).toBeGreaterThan(50);
  const rows =
    await db.sql`SELECT r.key, r.method, r.confidence FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100'`;
  const by = Object.fromEntries(rows.map((x) => [x.key, x]));
  expect(by["height.top_elevation_m"]!.method).toBe("measured");
  expect(by["roof.form"]!.method).toBe("estimated");
  expect(by["roof.form"]!.confidence).toBe("low");
  expect(by["wall.material"]!.method).toBe("estimated");
  // A second resolve with nothing changed reuses the same estimates (no new claims).
  const [before] = await db.sql`SELECT count(*)::int AS n FROM claims`;
  await resolveTown(db.sql, TOWN);
  const [after] = await db.sql`SELECT count(*)::int AS n FROM claims`;
  expect(after!.n).toBe(before!.n);
});

test("the currency check flags outlines recorded before the building was built", async () => {
  const flagged =
    await db.sql`SELECT e.stable_key, rg.flags FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id
    JOIN resolved r ON r.entity_id = e.id AND r.key = 'built.year'
    WHERE rg.flags->>'currency' = 'possibly_outdated'`;
  const expected = await db.sql`SELECT e.stable_key FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE r.key = 'built.year' AND (r.value #>> '{}')::int >= 2001`;
  expect(flagged.map((f) => f.stable_key).sort()).toEqual(expected.map((x) => x.stable_key).sort());
  expect(expected.length).toBeGreaterThan(0);
});

test("publish writes a valid release of the area only, with provenance on every value", async () => {
  const r = await publishTown(db.sql, TOWN, localStore(out));
  expect(r.seq).toBe(1);
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  expect(m.areas[0]!.slug).toBe("main");
  const keys = m.chunks.flatMap((c) => Object.keys(c.layers));
  expect(new Set(keys)).toEqual(new Set(["structures", "streets"]));
  const features = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  );
  const ids = features.map((f: { properties: Record<string, unknown> }) => f.properties["address.label"]);
  expect(ids).not.toContain("90 KILN ROAD");
  expect(ids).toContain("1 ORCHARD WAY");
  for (const f of features) {
    for (const k of Object.keys(f.properties))
      if (!k.startsWith("_")) expect(f.properties._p[k]).toBeDefined();
    expect(f.properties["parcel.loc_id"]).toBeUndefined();
  }
  const start = m.areas[0]!.start_camera;
  expect(start.position.u).toBeCloseTo(1.6);
});

test("a detail cap clamps one building to its public-record massing", async () => {
  const [e] = await db.sql`SELECT id FROM entities WHERE stable_key = 'TV-102'`;
  await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${e!.id}, 'detail_cap', 'test')`;
  await publishTown(db.sql, TOWN, localStore(out));
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const all = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  );
  const capped = all.find((f: { properties: { _id: string } }) => f.properties._id === e!.id);
  const keys = Object.keys(capped.properties).filter((k) => !k.startsWith("_"));
  expect(keys.length).toBeGreaterThan(0);
  for (const k of keys) expect(k.startsWith("height.")).toBe(true);
  expect(capped.properties._f.detail_cap).toBe(true);
  await db.sql`UPDATE entity_restrictions SET active = false WHERE entity_id = ${e!.id}`;
});

test("revoking a pack version restores the prior resolved state exactly", async () => {
  const snapshot = async () =>
    (
      await db.sql`SELECT e.stable_key, r.key, r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
        ORDER BY e.stable_key, r.key`
    ).map((x) => `${x.stable_key}|${x.key}|${JSON.stringify(x.value)}`);
  const before = await snapshot();
  // A corrections pack claims an observed roof form for one house.
  const dir = mkdtempSync(join(tmpdir(), "opentown-fix-"));
  made.push(dir);
  await Bun.write(
    join(dir, "fix", "pack.json"),
    JSON.stringify({
      name: "zz-fix",
      version: "1.0.0",
      kind: "corrections",
      title: "A correction",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "roof.form",
          value: "hip",
          method: "observed_photo",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, dir]);
  await resolveTown(db.sql, TOWN);
  const during = await snapshot();
  expect(during).toContain('TV-100|roof.form|"hip"');
  await revokePackVersion(db.sql, "zz-fix", "1.0.0", "test");
  await resolveTown(db.sql, TOWN);
  expect(await snapshot()).toEqual(before);
});
