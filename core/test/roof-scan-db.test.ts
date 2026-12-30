// The roof-scan pack through the whole pipeline on Testville: a scan reading for one house makes its roof
// shape measured, and a house the scan does not read stays estimated. Needs a database (OPENTOWN_TEST_DATABASE_URL).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, ReleaseManifest } from "@opentown/contracts";
import { inspectFeature } from "../../engine/src/inspect";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const TOWN = "zz-qq-testville";

// A point inside each of two Testville houses (TV-100 and TV-101).
const point = (building: string, lonlat: [number, number], properties: Record<string, unknown>) => ({
  type: "Feature",
  properties: { building, ...properties },
  geometry: { type: "Point", coordinates: lonlat },
});
const READINGS = {
  type: "FeatureCollection",
  features: [
    // Clear gable: shape, ridge and heights.
    point("TV-100", [174.77883, -41.290295], {
      form: "gable",
      ridge_bearing_deg: 90,
      eave_elevation_m: 24.5,
      top_elevation_m: 28,
      base_elevation_m: 18.6,
    }),
    // Unclear roof (a hip, say): heights only, no shape.
    point("TV-101", [174.779095, -41.2903], {
      eave_elevation_m: 25,
      top_elevation_m: 28,
      base_elevation_m: 18.8,
    }),
  ],
};

let db: TestDb;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "opentown-roof-scan-db-"));
  const pack = join(dir, "packs/roof-scan");
  cpSync(join(ROOT, "packs/roof-scan"), pack, { recursive: true });
  mkdirSync(join(pack, "data"), { recursive: true });
  writeFileSync(join(pack, "data/roofs.geojson"), JSON.stringify(READINGS));
  db = await freshDatabase("roofscan");
});
afterAll(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const roots = () => [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
  join(dir, "packs"),
];

test("a roof the scan reads says measured, and one it does not read says estimated", async () => {
  await syncPacks(db.sql, roots());
  await resolveTown(db.sql, TOWN);
  const out = mkdtempSync(join(tmpdir(), "opentown-roof-scan-out-"));
  try {
    await publishTown(db.sql, TOWN, localStore(out));
    const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
    const live = read("data/testville/live.json");
    const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
    const layer = m.layers.find((l) => l.key === "structures")!;
    const features = m.chunks.flatMap((c) =>
      c.layers.structures ? (read(`data/${c.layers.structures.url}`) as Chunk).features : [],
    );
    const roofRow = async (ref: string) => {
      const [row] = await db.sql`SELECT stable_key, id::text AS id FROM entities
        WHERE town_id = ${TOWN} AND kind = 'building' AND stable_key = ${ref}`;
      const feature = features.find((f) => f.properties._id === row!.id);
      expect(feature).toBeDefined();
      return inspectFeature(m, layer, feature!).rows.find((r) => r.key === "roof.form")!;
    };
    const read100 = await roofRow("TV-100");
    expect(read100.estimated).toBe(false);
    expect(String(read100.value).toLowerCase()).toContain("gable");
    expect(read100.provenance).toStartWith("Measured");
    const read101 = await roofRow("TV-101");
    expect(read101.estimated).toBe(true);
    expect(read101.provenance).toStartWith("Estimated");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);
