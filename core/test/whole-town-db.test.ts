// A whole invented town published beside the first area, on Testville: counts that reconcile with reasons, files
// of the first area that do not move, and the front-walk step on a town of 18,000 buildings. Needs a database
// (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ReleaseArea, ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { addsUp } from "../src/publish/count-check";
import { roadsNearWalkEndsQuery } from "../src/publish/front-walk";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let out: string;

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("whole-town");
  out = mkdtempSync(join(tmpdir(), "opentown-whole-"));
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
});

const manifestOf = () => {
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  return ReleaseManifest.parse(JSON.parse(readFileSync(join(out, "data", live.manifest.url), "utf8")));
};
/** Every file the first area lists: its record, each chunk's layers and ground, its background. */
const filesOf = (m: ReturnType<typeof manifestOf>, slug: string) => {
  const a = m.areas.find((x) => x.slug === slug)!;
  return {
    area: a,
    chunks: a.chunks.map((id) => m.chunks.find((c) => c.id === id)),
  };
};
const WHOLE_CAMERA = {
  position: { e: 0, n: 0, u: 1.6 },
  yaw_deg: 0,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
};

test.skipIf(!hasDb)(
  "a whole invented town by its town line publishes beside the first area, unlisted and not the default, the first area's files do not move, and every count reconciles",
  async () => {
    const store = localStore(out);
    const first = await publishTown(db.sql, TOWN, store);
    const before = filesOf(manifestOf(), "main");
    expect(before.chunks.every(Boolean)).toBe(true);

    // The town line, with no start place from the pack: refused, never the longest street.
    const [main] =
      await db.sql`SELECT pack_version_id FROM coverage_areas WHERE town_id = ${TOWN} AND slug = 'main'`;
    const selector = { layer: "addresses", where: {}, buffer_m: 0, edge: "town_line", read_cards: false };
    await db.sql`INSERT INTO coverage_areas (town_id, slug, title, selector, published, listed, is_default, pack_version_id)
      VALUES (${TOWN}, 'whole', 'Whole town', ${db.sql.json(selector as never)}, true, false, false, ${main!.pack_version_id})`;
    await expect(publishTown(db.sql, TOWN, store)).rejects.toThrow(/start_camera/);

    await db.sql`UPDATE coverage_areas SET start_camera = ${db.sql.json(WHOLE_CAMERA as never)} WHERE town_id = ${TOWN} AND slug = 'whole'`;
    const log: string[] = [];
    const second = await publishTown(db.sql, TOWN, store, (m) => log.push(m));
    const m2 = manifestOf();
    const after = filesOf(m2, "main");

    // The first area publishes exactly the same files as before.
    expect(after.area).toEqual(before.area);
    expect(after.chunks).toEqual(before.chunks);
    // The new area stands beside it: unlisted, not the default, holding all of the first area's chunks and more.
    const whole = m2.areas.find((a) => a.slug === "whole") as ReleaseArea;
    expect(whole.listed).toBe(false);
    expect(whole.default).toBe(false);
    expect(m2.areas.find((a) => a.slug === "main")!.default).toBe(true);
    for (const id of before.area.chunks) expect(whole.chunks).toContain(id);
    expect(whole.chunks.length).toBeGreaterThan(before.area.chunks.length);
    expect(whole.start_camera.position).toEqual(WHOLE_CAMERA.position);

    // Counts: for every kind, source = published + each reason, nothing unexplained.
    expect(second.countCheck.length).toBeGreaterThan(0);
    for (const c of second.countCheck) {
      expect(addsUp(c), JSON.stringify(c)).toBe(true);
      expect(c.gaps.unexplained).toBe(0);
    }
    const buildings = second.countCheck.find((c) => c.layer === "structures")!;
    const [{ n } = { n: 0 }] = await db.sql`SELECT count(*)::int AS n FROM entities e
      JOIN coverage_areas ca ON ca.town_id = e.town_id AND ca.slug = 'whole'
      JOIN resolved_geometry rg ON rg.entity_id = e.id
      WHERE e.town_id = ${TOWN} AND e.kind = 'building' AND e.suppressed_by IS NULL
        AND ST_Within(ST_PointOnSurface(rg.geom), ca.area)`;
    expect(buildings.published).toBe(n);
    expect(buildings.published + buildings.gaps.past_edge).toBeLessThanOrEqual(buildings.source);
    expect(log.some((l) => l.startsWith("count check structures:"))).toBe(true);
    expect(log.some((l) => /^rough file: \d+ files, \d+ bytes, \d+ bytes compressed$/.test(l))).toBe(true);
    // The wider area added more than the first one published, never fewer.
    expect(second.areas.find((a) => a.slug === "whole")!.entities.structures).toBeGreaterThanOrEqual(
      first.areas.find((a) => a.slug === "main")!.entities.structures!,
    );
  },
  300_000,
);

test.skipIf(!hasDb)(
  "the front-walk step reads the geography index and finishes in under a minute on a town of 18,000 buildings",
  async () => {
    const run = "(SELECT id FROM resolve_runs ORDER BY finished_at DESC LIMIT 1)";
    const claim = "(SELECT geometry_claim_id FROM resolved_geometry LIMIT 1)";
    const pack = "(SELECT created_by_pack_version_id FROM entities WHERE town_id = $1 LIMIT 1)";
    // The shape of a whole town: 18,000 buildings, 3,000 road lines and 40,000 trees over about 8 km2.
    const kinds: [string, string, number, string][] = [
      [
        "building",
        "footprint",
        18000,
        "ST_Buffer(ST_SetSRID(ST_MakePoint(174.77 + random() * 0.03, -41.30 + random() * 0.03), 4326)::geography, 5)::geometry",
      ],
      [
        "road",
        "line",
        3000,
        "(SELECT ST_SetSRID(ST_MakeLine(ST_MakePoint(x, y), ST_MakePoint(x + (random() - 0.5) * 0.003, y + (random() - 0.5) * 0.003)), 4326) FROM (SELECT 174.77 + random() * 0.03 AS x, -41.30 + random() * 0.03 AS y WHERE e.id IS NOT NULL) p)",
      ],
      [
        "tree",
        "point",
        40000,
        "ST_SetSRID(ST_MakePoint(174.77 + random() * 0.03, -41.30 + random() * 0.03), 4326)",
      ],
    ];
    for (const [kind, role, count, geom] of kinds) {
      await db.sql.unsafe(
        `INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
         SELECT $1, '${kind}', 'big-${kind}-' || g, ${pack} FROM generate_series(1, ${count}) g`,
        [TOWN],
      );
      await db.sql`ANALYZE entities`;
      await db.sql.unsafe(
        `INSERT INTO resolved_geometry (entity_id, role, geometry_claim_id, geom, method, confidence, resolve_run_id)
         SELECT e.id, '${role}', ${claim}, ${geom}, 'recorded', 'high', ${run}
         FROM entities e WHERE e.town_id = $1 AND e.stable_key LIKE 'big-${kind}-%'`,
        [TOWN],
      );
    }
    await db.sql`ANALYZE resolved_geometry`;
    await db.sql`ANALYZE entities`;
    const ends = Array.from({ length: 18000 }, (): [number, number] => [
      174.77 + Math.random() * 0.03,
      -41.3 + Math.random() * 0.03,
    ]);
    const plan = await db.sql<{ "QUERY PLAN": string }[]>`
      EXPLAIN ${roadsNearWalkEndsQuery(db.sql, TOWN, "road", ends, 30)}`;
    expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain("resolved_geometry_geog");
    const started = performance.now();
    const found = await roadsNearWalkEndsQuery(db.sql, TOWN, "road", ends, 30);
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(found.length).toBeGreaterThan(0);
  },
  300_000,
);
