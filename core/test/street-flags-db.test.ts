// What the street pass writes about a move is saved as JSON objects, and rows holding the old text form are
// put right by the next resolve. A finished house's driveway follows a moved road, and a tap says what was
// moved. Needs a database (the pull request's check has one).

import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, type ChunkFeature, HouseModel, ReleaseManifest } from "@opentown/contracts";
import { inspectFeature, MOVED_OFF_ROAD, ROAD_ESTIMATED } from "../../engine/src/inspect";
import { CARD } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { glbOf } from "../../tests/support/glb";
import { publishTown } from "../src/publish";
import { linesOf } from "../src/publish/street";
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
/** The recorded line of the first street runs due east at this latitude, from 174.7785899 to 174.7805. */
const ROAD_LAT = -41.2905;
const HALF_SURFACE_M = 7.5 / 2;
/** The pavement is drawn this far south of its recorded line: the land between the two strips below is centred there. */
const SHIFT_M = 0.75;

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
const point = (lon: number, northM: number) => ({ type: "Point", coordinates: [lon, lat(northM)] });

const glb = Buffer.from(
  glbOf([{ finish: "wall", pos: [-2, 0, 0, 2, 0, 0, 2, 3, 0], nor: [0, 0, 1] }]),
).toString("base64");

/** A corner of each finished house's outline, and the way its front faces (towards the street). */
/** `modelErrorM`: how much longer (or, below zero, shorter) the apron in its model is than the one that meets the recorded edge. */
const SOUTH_HOUSE = { at: [174.7795638, -41.2906608], bearing: 0, label: "8 ", modelErrorM: 0.3 };
const NORTH_HOUSE = { at: [174.7795527, -41.2903435], bearing: 180, label: "7 ", modelErrorM: -0.3 };
const DRIVE_END_Z = 8;

/** The apron that meets the recorded pavement's edge: from the drive's end to the street's near edge. */
const apronToRecordedEdge = (h: { at: number[] }) =>
  Math.abs((h.at[1]! - ROAD_LAT) * M_LAT) - DRIVE_END_Z - HALF_SURFACE_M;

function modelClaim(stableKey: string, h: typeof SOUTH_HOUSE) {
  const value = {
    v: 1,
    at: h.at,
    front_bearing_deg: h.bearing,
    finishes: { wall: { color: "#aabbcc", title: "Wall", method: "observed_photo" } },
    drive: {
      x: [-1, 1],
      z: [0, DRIVE_END_Z],
      drop_m: 0.5,
      apron_m: apronToRecordedEdge(h) + h.modelErrorM,
      finish: "wall",
    },
    glb,
  };
  return {
    entity: { kind: "building", stable_key: stableKey },
    key: "house.model",
    value,
    method: "observed_photo",
  };
}

/**
 * Two packs over the invented town: a street layer (two strips of land that centre the first street's
 * pavement south of its recorded line, a tree and a pole that the move puts on the sidewalk) and two
 * finished houses facing the street from opposite sides.
 */
function writePacks(root: string): string[] {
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
  // Clear of the pavement where the street was recorded, on the sidewalk where it is drawn.
  writeFileSync(
    join(streets, "data/trees.geojson"),
    collection([feature({ id: "T1" }, point(174.7795, -6))]),
  );
  writeFileSync(
    join(streets, "data/poles.geojson"),
    collection([feature({ id: "P1" }, point(174.779, -6.1))]),
  );
  const manifest = JSON.parse(readFileSync(join(streets, "pack.json"), "utf8"));
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    title: key,
    publisher: "Testville Parks",
    license: "testville-open",
    attribution: "Testville Parks",
    ...CARD,
  });
  writeFileSync(
    join(streets, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-street",
      title: "Strips, a tree and a pole (invented)",
      sources: [source("strips"), source("trees"), source("poles")],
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
        {
          key: "poles",
          title: "Poles",
          entity_kind: "pole",
          geometry: "point",
          from: "poles",
          id: "id",
          fields: {},
          method: "recorded",
          render: { recipe: "pole", model: "kit:pole", default_height_m: 9 },
          inspect: { title: "Pole", rows: [] },
        },
      ],
    }),
  );
  const models = join(root, "zz-models");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), models, { recursive: true });
  const houses = JSON.parse(readFileSync(join(models, "pack.json"), "utf8"));
  writeFileSync(
    join(models, "pack.json"),
    JSON.stringify({
      ...houses,
      name: "zz-models",
      title: "House models (invented)",
      entities: [],
      claims: [modelClaim("TV-115", SOUTH_HOUSE), modelClaim("TV-103", NORTH_HOUSE)],
    }),
  );
  return [streets, models];
}

type Moved = { kind: string; flags: unknown; t: string; from_t: string | null; n: number | null };
const rowsNow = (d: TestDb) =>
  d.sql<Moved[]>`
    SELECT e.kind, rg.flags, jsonb_typeof(rg.flags) AS t,
      jsonb_typeof(rg.flags -> 'moved_from') AS from_t, jsonb_array_length(rg.flags -> 'moved_from') AS n
    FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${TOWN}
    WHERE e.kind IN ('tree', 'pole') OR rg.flags ? 'road_place' OR rg.flags ->> '0' IS NOT NULL
    ORDER BY e.kind`;

/** The distance in metres from a point to the nearest of the lines (lon, lat). */
function distanceToLines(p: [number, number], lines: number[][][]): number {
  const xy = (c: number[]) => [(c[0]! - p[0]) * M_LON, (c[1]! - p[1]) * M_LAT] as const;
  let best = Number.POSITIVE_INFINITY;
  for (const l of lines)
    for (let i = 0; i + 1 < l.length; i++) {
      const [ax, ay] = xy(l[i]!);
      const [bx, by] = xy(l[i + 1]!);
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / len2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * (bx - ax), ay + t * (by - ay)));
    }
  return best;
}

async function resolveAndPublish(out: string) {
  await resolveTown(db!.sql, TOWN);
  const { manifestUrl } = await publishTown(db!.sql, TOWN, localStore(out));
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(manifestUrl));
  const all = (key: string) =>
    manifest.chunks.flatMap((c) => (c.layers[key] ? (read(c.layers[key]!.url) as Chunk).features : []));
  return { manifest, all, layer: (key: string) => manifest.layers.find((l) => l.key === key)! };
}

/** The apron of the finished house on that side, and how far its end lies from the drawn pavement's edge. */
function apronEnd(
  shown: Awaited<ReturnType<typeof resolveAndPublish>>,
  h: typeof SOUTH_HOUSE,
  roads: number[][][],
) {
  const f = shown.all("structures").find((x) => String(x.properties["address.label"]).startsWith(h.label));
  const apron = HouseModel.parse(f?.properties["house.model"]).drive!.apron_m;
  // The drive runs out of the front: due north for the south house, due south for the north house.
  const sign = h.bearing === 0 ? 1 : -1;
  const end: [number, number] = [h.at[0]!, h.at[1]! + (sign * (DRIVE_END_Z + apron)) / M_LAT];
  return { apron, edgeGap: distanceToLines(end, roads) - HALF_SURFACE_M };
}

async function setUp() {
  db = await freshDatabase("street_flags");
  dir = mkdtempSync(join(tmpdir(), "opentown-flags-"));
  await syncPacks(db.sql, [...PACKS, ...writePacks(dir)]);
}

function checkMoves(rows: Moved[]) {
  const roads = rows.filter((r) => r.kind === "road" && r.t === "object");
  const moved = rows.filter((r) => r.kind === "tree" || r.kind === "pole");
  expect(roads.length).toBeGreaterThan(0);
  for (const r of roads)
    expect(typeof (r.flags as { road_place: { recorded: unknown } }).road_place.recorded).toBe("object");
  expect(moved.map((r) => r.kind)).toEqual(["pole", "tree"]);
  for (const r of moved) {
    expect(r.t).toBe("object");
    expect(r.from_t).toBe("array");
    expect(r.n).toBe(2);
    const from = (r.flags as { moved_from: unknown[] }).moved_from;
    expect(from.every((x) => typeof x === "number" && Number.isFinite(x))).toBe(true);
  }
  // No row holds the old forms: a string, or an array with keys 0 and 1.
  expect(rows.every((r) => r.t === "object")).toBe(true);
}

test("moves are saved as objects, counted, and told by taps, also over rows holding the text form", async () => {
  await setUp();
  const first = await resolveAndPublish(join(dir!, "out1"));
  const rows = await rowsNow(db!);
  checkMoves(rows);
  const roadType = await db!.sql<{ r: string }[]>`
    SELECT jsonb_typeof(flags -> 'road_place') AS r FROM resolved_geometry WHERE flags ? 'road_place'`;
  expect(roadType.length).toBeGreaterThan(0);
  expect(roadType.every((x) => x.r === "object")).toBe(true);
  expect(first.manifest.quality?.street?.moved).toBe(2);
  expect(first.manifest.quality?.street?.left_out).toBe(0);

  // The old forms: the road's note a JSON string, a moved thing's flags an array holding the string.
  await db!
    .sql`UPDATE resolved_geometry SET flags = jsonb_build_object('road_place', to_jsonb((flags -> 'road_place')::text))
    WHERE flags ? 'road_place'`;
  await db!
    .sql`UPDATE resolved_geometry rg SET flags = jsonb_build_array('{}'::jsonb, to_jsonb(rg.flags::text))
    FROM entities e WHERE e.id = rg.entity_id AND e.kind IN ('tree', 'pole') AND rg.flags ? 'moved_from'`;
  const stale = await db!.sql<{ t: string; r: string | null }[]>`
    SELECT jsonb_typeof(flags) AS t, jsonb_typeof(flags -> 'road_place') AS r FROM resolved_geometry
    WHERE flags ? 'road_place' OR jsonb_typeof(flags) = 'array'`;
  expect(stale.some((x) => x.r === "string")).toBe(true);
  expect(stale.some((x) => x.t === "array")).toBe(true);

  const again = await resolveAndPublish(join(dir!, "out2"));
  checkMoves(await rowsNow(db!));
  expect(again.manifest.quality?.street?.moved).toBe(2);

  // A tap on the moved tree says it was moved; a tap on the placed road says its place is an estimate.
  const tree = again.all("trees")[0] as ChunkFeature;
  expect(tree.properties._f?.moved_from).toHaveLength(2);
  expect(inspectFeature(again.manifest, again.layer("trees"), tree).notes).toContain(MOVED_OFF_ROAD);
  const placed = again.all("streets").find((f) => f.properties._f?.road_place);
  expect(placed).toBeDefined();
  expect(inspectFeature(again.manifest, again.layer("streets"), placed!).notes).toContain(ROAD_ESTIMATED);
}, 180_000);

test("a finished house's driveway ends at the drawn pavement's edge, for a road moved toward it and away, whatever length its model held", async () => {
  await setUp();
  const shown = await resolveAndPublish(join(dir!, "out"));
  const roads = shown.all("streets").flatMap((f) => linesOf(f.geometry as Parameters<typeof linesOf>[0]));
  for (const [house, grows] of [
    [SOUTH_HOUSE, false],
    [NORTH_HOUSE, true],
  ] as const) {
    const { apron, edgeGap } = apronEnd(shown, house, roads);
    expect(Math.abs(edgeGap)).toBeLessThan(0.05);
    // The pavement moved south by SHIFT_M: toward the south house (shorter apron), away from the north one,
    // and the length its model held (0.3 m too long, 0.3 m too short) makes no difference.
    expect(apron - apronToRecordedEdge(house)).toBeCloseTo(grows ? SHIFT_M : -SHIFT_M, 1);
  }
}, 180_000);
