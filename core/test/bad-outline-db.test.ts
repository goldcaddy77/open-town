// A bad outline in a data pack on Testville: repaired to its surfaces, or left out and counted. Needs a database
// (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { connectors } from "../src/connectors";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let dir: string;

// In the gap between two houses, inside the town's area. Two triangles meeting at a point (a bow tie) with a spur out from the first corner and back: repaired, it is
// surfaces plus a stretch of line, the collection that once took the ground away. And a flat outline.
const BOW_TIE = {
  type: "Polygon",
  coordinates: [
    [
      [174.77918, -41.29028],
      [174.77917, -41.29028],
      [174.77918, -41.29028],
      [174.7792, -41.2903],
      [174.7792, -41.29028],
      [174.77918, -41.2903],
      [174.77918, -41.29028],
    ],
  ],
};
const FLAT = {
  type: "Polygon",
  coordinates: [
    [
      [174.7795, -41.2899],
      [174.7796, -41.2899],
      [174.7797, -41.2899],
      [174.7795, -41.2899],
    ],
  ],
};

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("bad-outline");
  dir = mkdtempSync(join(tmpdir(), "opentown-outline-"));
  const real = connectors["geojson-file"].fetch;
  connectors["geojson-file"].fetch = async (s, o) => {
    const r = await real(s, o);
    if (s.key !== "structures") return r;
    const props = (ref: string) => ({
      ref,
      kind: "house",
      ground_m: 18.6,
      eaves_m: 25,
      peak_m: 28,
      addr: "",
      built: 1970,
      lot: "L-1",
    });
    return {
      ...r,
      records: [
        ...r.records,
        { props: props("TV-BOW"), geometry: BOW_TIE as never },
        { props: props("TV-FLAT"), geometry: FLAT as never },
      ],
    };
  };
  try {
    await syncPacks(db.sql, PACKS);
  } finally {
    connectors["geojson-file"].fetch = real;
  }
  // The town asks for its land to be cut from its building bases: a release then must have ground.
  await db.sql`UPDATE pack_versions SET manifest = jsonb_set(manifest, '{settings,publish.ground_from_bases}', 'true')
    WHERE id IN (SELECT v.id FROM pack_versions v JOIN packs p ON p.id = v.pack_id WHERE p.name = 'zz-testville')`;
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test.skipIf(!hasDb)(
  "a self-crossing outline is stored as surfaces only and published with the ground; a flat one is left out and counted",
  async () => {
    const rows = await db.sql`SELECT e.stable_key, GeometryType(gc.geom) AS type FROM geometry_claims gc
      JOIN entities e ON e.id = gc.entity_id WHERE e.town_id = ${TOWN} AND e.stable_key IN ('TV-BOW', 'TV-FLAT')`;
    expect(rows.map((r) => ({ ...r }))).toEqual([{ stable_key: "TV-BOW", type: "MULTIPOLYGON" }]);

    const [run] = await db.sql`SELECT counts FROM ingest_runs WHERE counts ? 'structures_no_surface' LIMIT 1`;
    expect(run?.counts.structures_no_surface).toBe(1);

    const out = await publishTown(db.sql, TOWN, localStore(join(dir, "live")), undefined, {
      copy: "private",
    });
    expect(out.files.some((f) => f.includes("NaN"))).toBe(false);
    // The release's own manifest says it has ground.
    const manifest = JSON.parse(readFileSync(join(dir, "live/data", out.manifestUrl), "utf8"));
    expect(manifest.ground).toBeDefined();
    // The outline is drawn in a chunk of its own place: a polygon with the bow tie's far corner among its points.
    const chunks = manifest.chunks as { id: string; layers: Record<string, { url: string }> }[];
    const holding: string[] = [];
    for (const c of chunks)
      for (const l of Object.values(c.layers)) {
        const file = JSON.parse(readFileSync(join(dir, "live/data", l.url), "utf8")) as {
          features: { geometry: { type: string; coordinates: unknown } }[];
        };
        for (const f of file.features)
          if (
            (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon") &&
            JSON.stringify(f.geometry.coordinates).includes("[174.7792,-41.2903]")
          )
            holding.push(c.id);
      }
    expect(holding.length).toBe(1);
    expect(holding[0]).not.toContain("NaN");
  },
  120_000,
);
