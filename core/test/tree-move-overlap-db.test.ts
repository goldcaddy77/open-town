// A tree moved off the road never lands within 1 m of another tree: the move keeps its distance, or the tree
// that ranks lower is left out and counted in the quality report. Needs a database (the pull request's check has one).
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, ReleaseManifest } from "@opentown/contracts";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
let db: TestDb | undefined;
let dir: string | undefined;
afterEach(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  db = dir = undefined;
}, 60_000);

// Metres per degree near the invented town.
const M_LAT = 111060;
const M_LON = 83763;
/** The recorded line of the first street runs due east at this latitude. */
const ROAD_LAT = -41.2905;
const LON_T1 = 174.7795;
const NORTH_T1 = -6;

const lat = (northM: number) => ROAD_LAT + northM / M_LAT;
const rect = (w: number, s: number, e: number, n: number) => ({
  type: "Polygon",
  coordinates: [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ],
});
const collection = (features: object[]) => JSON.stringify({ type: "FeatureCollection", features });
const feature = (properties: object, geometry: object) => ({ type: "Feature", properties, geometry });
const at = (lon: number, northM: number) => ({ type: "Point", coordinates: [lon, lat(northM)] });

/**
 * One pack over the invented town: two strips of land that centre the first street's pavement south of its
 * recorded line, and trees. T1 is clear where the street was recorded and stands on the sidewalk where it is drawn.
 */
function writePack(root: string, version: string, more: object[]) {
  const streets = join(root, "zz-street");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), streets, { recursive: true });
  const west = 174.7786;
  const east = 174.7804;
  writeFileSync(
    join(streets, "data/strips.geojson"),
    collection([
      feature({ id: "N", lot: "ZZ-N" }, rect(west, lat(4.5), east, lat(6))),
      feature({ id: "S", lot: "ZZ-S" }, rect(west, lat(-7.2), east, lat(-6))),
    ]),
  );
  writeFileSync(
    join(streets, "data/trees.geojson"),
    collection([feature({ id: "T1" }, at(LON_T1, NORTH_T1)), ...more]),
  );
  const manifest = JSON.parse(readFileSync(join(streets, "pack.json"), "utf8"));
  const source = (key: string) => ({
    key,
    title: key,
    ...CARD,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Parks",
    license: "testville-open",
    attribution: "Testville Parks",
  });
  writeFileSync(
    join(streets, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-street",
      version,
      title: "Strips and trees (invented)",
      sources: [source("strips"), source("trees")],
      attributes: [],
      layers: [
        {
          key: "strips",
          entity_kind: "parcel",
          geometry: "polygon",
          from: "strips",
          id: "id",
          fields: { "parcel.loc_id": { from: "lot" } },
          method: "recorded",
        },
        {
          key: "trees",
          title: "Trees",
          entity_kind: "tree",
          geometry: "point",
          from: "trees",
          id: "id",
          fields: {},
          method: "recorded",
          render: { recipe: "tree" },
          inspect: { title: "Tree", rows: [] },
        },
      ],
    }),
  );
  return streets;
}

async function resolveAndPublish(out: string) {
  await resolveTown(db!.sql, TOWN);
  const { manifestUrl } = await publishTown(db!.sql, TOWN, localStore(out));
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(manifestUrl));
  const trees = manifest.chunks.flatMap((c) =>
    c.layers.trees ? (read(c.layers.trees.url) as Chunk).features : [],
  );
  return { manifest, trees };
}

test("a tree moved off the road never lands within 1 m of another tree, and a second run gives the same release", async () => {
  db = await freshDatabase("tree_move_overlap");
  dir = mkdtempSync(join(tmpdir(), "opentown-treemove-"));
  const root = join(dir, "packs");
  const sync = (version: string, more: object[]) =>
    syncPacks(db!.sql, [...PACKS, writePack(root, version, more)]);

  // The town with one tree: the street's drawn place puts it on the sidewalk, so it is moved.
  await sync("1.0.0", []);
  await resolveTown(db!.sql, TOWN);
  const [from] = await db!.sql<{ x: number; y: number }[]>`
    SELECT ST_X(rg.geom) AS x, ST_Y(rg.geom) AS y FROM resolved_geometry rg
    JOIN entities e ON e.id = rg.entity_id AND e.kind = 'tree' WHERE rg.flags ? 'moved_from'`;
  expect(from).toBeDefined();
  const [dx, dy] = [(from!.x - LON_T1) * M_LON, from!.y * M_LAT - (ROAD_LAT * M_LAT + NORTH_T1)];
  const by = Math.hypot(dx, dy);
  expect(by).toBeGreaterThan(0.5);

  // A second tree 0.8 m past the spot the first was moved to: 1 m or more from where the first was recorded.
  const second = {
    type: "Point",
    coordinates: [from!.x + (0.8 * dx) / by / M_LON, from!.y + (0.8 * dy) / by / M_LAT],
  };
  await sync("1.0.1", [feature({ id: "T2" }, second)]);

  const first = await resolveAndPublish(join(dir, "out1"));
  const metres = first.trees.map((f) => {
    const [lon, la] = (f.geometry as { coordinates: number[] }).coordinates;
    return [lon! * M_LON, la! * M_LAT];
  });
  // Both trees were recorded more than 1 m apart; one is drawn, the other is left out and counted.
  expect(first.trees.length).toBe(1);
  expect(first.manifest.quality?.street?.left_out).toBe(1);
  for (let i = 0; i < metres.length; i++)
    for (let j = i + 1; j < metres.length; j++)
      expect(Math.hypot(metres[i]![0]! - metres[j]![0]!, metres[i]![1]! - metres[j]![1]!)).toBeGreaterThan(1);

  // Nothing new: the same release, byte for byte.
  const again = await resolveAndPublish(join(dir, "out2"));
  // (the release id, sequence, time and pyramid change on every publish; the content does not)
  expect(JSON.stringify(again.manifest.chunks)).toBe(JSON.stringify(first.manifest.chunks));
  expect(JSON.stringify(again.manifest.quality)).toBe(JSON.stringify(first.manifest.quality));
  expect(JSON.stringify(again.manifest.areas)).toBe(JSON.stringify(first.manifest.areas));
  expect(JSON.stringify(again.trees)).toBe(JSON.stringify(first.trees));
}, 180_000);

/** A pack that says one thing about the second tree. It is read after the layers, so the tree is there to name. */
function writeWord(
  root: string,
  name: string,
  precedence: number,
  redistribution: "allowed" | "forbidden",
  key: string,
  value: unknown,
): string {
  const pack = join(root, name);
  mkdirSync(pack, { recursive: true });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      kind: "corrections",
      title: `One word about a tree (invented, ${redistribution})`,
      precedence,
      applies_to: { towns: [TOWN] },
      licenses: [{ id: `${name}-licence`, name: `${name} (invented)`, url: TERMS_URL, redistribution }],
      sources: [
        {
          key: `${name}-src`,
          title: `${name} source`,
          ...CARD,
          connector: "observation",
          publisher: "Testville Parks",
          license: `${name}-licence`,
          attribution: "Testville Parks",
        },
      ],
      claims: [
        {
          entity: { kind: "tree", stable_key: "T2" },
          key,
          value,
          method: "recorded",
          confidence: "high",
          source: `${name}-src`,
        },
      ],
    }),
  );
  return pack;
}

/** T1 moved off the road with T2 standing 0.8 m past that spot, and `words` said about T2. */
async function withWords(name: string, words: (root: string) => string[]) {
  db = await freshDatabase(name);
  dir = mkdtempSync(join(tmpdir(), "opentown-treemove-"));
  const root = join(dir, "packs");
  await syncPacks(db.sql, [...PACKS, writePack(root, "1.0.0", [])]);
  await resolveTown(db.sql, TOWN);
  const [from] = await db.sql<{ x: number; y: number }[]>`
    SELECT ST_X(rg.geom) AS x, ST_Y(rg.geom) AS y FROM resolved_geometry rg
    JOIN entities e ON e.id = rg.entity_id AND e.kind = 'tree' WHERE rg.flags ? 'moved_from'`;
  const [dx, dy] = [(from!.x - LON_T1) * M_LON, from!.y * M_LAT - (ROAD_LAT * M_LAT + NORTH_T1)];
  const by = Math.hypot(dx, dy);
  const second = {
    type: "Point",
    coordinates: [from!.x + (0.8 * dx) / by / M_LON, from!.y + (0.8 * dy) / by / M_LAT],
  };
  await syncPacks(db.sql, [
    ...PACKS,
    writePack(root, "1.0.1", [feature({ id: "T2" }, second)]),
    ...words(root),
  ]);
  const run = await resolveAndPublish(join(dir, "out1"));
  return { trees: run.trees.length, left_out: run.manifest.quality?.street?.left_out };
}

test("an offset from a source that may not be redistributed does not unprotect a tree's drawn spot", async () => {
  const run = await withWords("tree_move_closed", (root) => [
    writeWord(root, "zz-closed", 90, "forbidden", "thing.offset_m", [0, 50]),
  ]);
  // T2 stays protected at its recorded spot, so T1 has no room and is left out.
  expect(run).toEqual({ trees: 1, left_out: 1 });
}, 180_000);

test("a public word that a closed source outranks is not heard in its place, as publish reads it", async () => {
  const run = await withWords("tree_move_outranked", (root) => [
    writeWord(root, "zz-open-word", 80, "allowed", "thing.present", false),
    writeWord(root, "zz-closed", 90, "forbidden", "thing.present", true),
  ]);
  // Publish ignores the closed winner and draws T2, so T1 may not land beside it.
  expect(run).toEqual({ trees: 1, left_out: 1 });
}, 180_000);
