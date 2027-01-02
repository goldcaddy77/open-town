// The town past the area's edge, on the invented town: buildings, trees and a wood beyond the area, one
// background file in the release, and a picture down the street in light and dark. The far things are an
// invented layer written here, so the test needs no committed data. Needs a database and a browser.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKDROP_WOOD_CELL_M, Backdrop, type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";
import { backdropInput, buildBackdrop, WOOD_LAYER } from "../../core/src/publish/backdrop";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { FAR_ROAD_CAMERA, farRoadMiddlePixels } from "../support/far-road-line";
import { isRoadGrey, pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** The far road: the street's line carried on east from where the recorded street ends, in local metres. */
const FAR_ROAD_LINE: [number, number][] = [
  [170, 4],
  [400, 10],
];
const FAR_ROAD_WIDTH_M = 7.5;
/** A second road, wholly more than the near zone (300 m) from the area, across the big wood, north of the houses (the last row of them ends 118 m from the street's line). */
const OUTER_ROAD_LINE: [number, number][] = [
  [640, 180],
  [1000, 180],
];
const OUTER_ROAD_WIDTH_M = 9;
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const ll = (e: number, n: number): [number, number] => {
  const [lon, lat] = P.toLonLat(e, n, 0);
  return [Math.round(lon * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7];
};
const poly = (pts: [number, number][]) => ({
  type: "Polygon",
  coordinates: [[...pts, pts[0]!].map(([e, n]) => ll(e, n))],
});

beforeAll(async () => {
  db = await freshDatabase("backdrop");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-backdrop-"));
  work = mkdtempSync(join(tmpdir(), "opentown-backdrop-pack-"));
  const pack = join(work, "zz-far");
  mkdirSync(join(pack, "data"), { recursive: true });
  const r = rng(20261230);
  // Houses along the street's line and the rows behind it, east and west of the area, on land that rises east.
  const houses: unknown[] = [];
  for (const side of [1, -1])
    for (let row = 0; row < 3; row++)
      for (let e = 260; e < 1400; e += 34 + r() * 10) {
        for (const sign of [1, -1]) {
          const at: [number, number] = [sign * e, side * (24 + row * 40) + r() * 6];
          const w = 6 + r() * 3;
          const d = 5 + r() * 3;
          const ground = 20 + Math.max(0, sign * at[0] - 200) * 0.012 * (sign > 0 ? 1 : 0.3);
          const flat = r() < 0.2;
          const eave = ground + 5.5 + r();
          houses.push({
            type: "Feature",
            properties: {
              ref: `FAR-${houses.length}`,
              kind: r() < 0.08 ? "shed" : "house",
              ground_m: Math.round(ground * 10) / 10,
              eaves_m: Math.round(eave * 10) / 10,
              peak_m: Math.round((eave + (flat ? 0.2 : 2.8)) * 10) / 10,
            },
            geometry: poly([
              [at[0] - w, at[1] - d],
              [at[0] + w, at[1] - d],
              [at[0] + w, at[1] + d],
              [at[0] - w, at[1] + d],
            ]),
          });
        }
      }
  const trees: unknown[] = [];
  for (let i = 0; i < 160; i++) {
    const at: [number, number] = [-1300 + r() * 2600, (r() * 2 - 1) * 260];
    if (Math.abs(at[1]) < 14) continue;
    trees.push({
      type: "Feature",
      properties: {
        tree_no: `FT-${i}`,
        habit: r() < 0.3 ? "conifer" : "round",
        height: Math.round((8 + r() * 10) * 10) / 10,
        spread: Math.round((5 + r() * 5) * 10) / 10,
      },
      geometry: { type: "Point", coordinates: ll(at[0], at[1]) },
    });
  }
  // A row along each side of the street's last stretch past the area's edge (within 15 m of its line), close enough to be seen clearly.
  for (const side of [1, -1])
    for (let k = 0; k < 8; k++)
      trees.push({
        type: "Feature",
        properties: {
          tree_no: `FE-${side}-${k}`,
          habit: k % 3 === 0 ? "conifer" : "round",
          height: 7.5,
          spread: 6,
        },
        geometry: { type: "Point", coordinates: ll(25 + k * 18, (4 / 170) * (25 + k * 18) + side * 10) },
      });
  // A wood beyond the east end of the street.
  const wood = {
    type: "Feature",
    properties: { cover_no: "WOOD-1", mean_h: 15 },
    geometry: poly([
      [520, -240],
      [1100, -300],
      [1250, 80],
      [900, 300],
      [560, 220],
    ]),
  };
  // The street carries on east past the area as a road of its own (7.5 m wide, going 230 m on, beyond the near zone),
  // and a wood is laid over it where no house stands. The blocks keep off the road, so it stays open between them,
  // with blocks on both sides in view of the edge camera.
  const farRoad = {
    type: "Feature",
    properties: { seg: "FR-1", label: "ZZ FAR LANE", carriage_m: FAR_ROAD_WIDTH_M },
    geometry: { type: "LineString", coordinates: FAR_ROAD_LINE.map(([e, n]) => ll(e, n)) },
  };
  const roadWood = {
    type: "Feature",
    properties: { cover_no: "WOOD-2", mean_h: 37 },
    geometry: poly([
      [170, -100],
      [255, -100],
      [255, 100],
      [170, 100],
    ]),
  };
  const outerRoad = {
    type: "Feature",
    properties: { seg: "FR-2", label: "ZZ OUTER LANE", carriage_m: OUTER_ROAD_WIDTH_M },
    geometry: { type: "LineString", coordinates: OUTER_ROAD_LINE.map(([e, n]) => ll(e, n)) },
  };
  const fc = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });
  writeFileSync(join(pack, "data/houses.geojson"), fc(houses));
  writeFileSync(join(pack, "data/trees.geojson"), fc(trees));
  writeFileSync(join(pack, "data/cover.geojson"), fc([wood, roadWood]));
  writeFileSync(join(pack, "data/road.geojson"), fc([farRoad, outerRoad]));
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Council",
    license: "testville-open",
    attribution: "Testville Council",
  });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-far",
      version: "1.0.0",
      kind: "layer",
      title: "Far things (invented)",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("houses"), source("trees"), source("cover"), source("road")],
      attributes: [
        { key: "tree.habit", type: "string", label: "Habit" },
        { key: "tree.height_m", type: "number", label: "Height" },
        { key: "tree.crown_spread_m", type: "number", label: "Crown spread" },
        { key: "tree_cover.mean_height_m", type: "number", label: "Mean height" },
      ],
      layers: [
        {
          key: "far-houses",
          title: "Far houses",
          entity_kind: "building",
          geometry: "polygon",
          from: "houses",
          id: "ref",
          fields: {
            "structure.kind": { from: "kind", map: { house: "building", shed: "outbuilding" } },
            "height.base_elevation_m": { from: "ground_m" },
            "height.eave_elevation_m": { from: "eaves_m" },
            "height.top_elevation_m": { from: "peak_m" },
          },
          method: "measured",
          confidence: "high",
          geometry_as_of: "2001-06-30",
          clip_to_town: false,
        },
        {
          key: "far-trees",
          title: "Far trees",
          entity_kind: "tree",
          geometry: "point",
          from: "trees",
          id: "tree_no",
          render: { recipe: "tree" },
          fields: {
            "tree.habit": { from: "habit" },
            "tree.height_m": { from: "height" },
            "tree.crown_spread_m": { from: "spread" },
          },
          method: "recorded",
          clip_to_town: false,
        },
        {
          key: "far-road",
          title: "Far road",
          entity_kind: "road",
          geometry: "line",
          from: "road",
          id: "seg",
          fields: {
            "road.name": { from: "label" },
            "road.surface_width_m": { from: "carriage_m" },
          },
          method: "recorded",
          render: { recipe: "ribbon" },
          clip_to_town: false,
        },
        {
          key: WOOD_LAYER,
          title: "Tree cover",
          entity_kind: "tree_cover",
          geometry: "polygon",
          from: "cover",
          id: "cover_no",
          fields: { "tree_cover.mean_height_m": { from: "mean_h" } },
          method: "recorded",
          clip_to_town: false,
        },
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, pack] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

test("the release carries one background file for the area, with buildings, trees and a wood in it", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const ref = m.areas.find((a) => a.default)!.backdrop;
  expect(ref).toBeDefined();
  const file = Backdrop.parse(read(`data/${ref!.url}`));
  expect(file.sectors.some((s) => s.near.length)).toBe(true);
  expect(file.sectors.some((s) => s.far.length)).toBe(true);
  expect(file.sectors.some((s) => s.trees.length)).toBe(true);
  expect(file.sectors.some((s) => s.wood.length)).toBe(true);
  // No name, label or address is in it.
  expect(JSON.stringify(file)).not.toMatch(
    /FAR-|FT-|FE-|WOOD-1|WOOD-2|FR-1|FR-2|FAR LANE|OUTER LANE|ORCHARD|KILN|testville/i,
  );
});

test("the published streets layer keeps Orchard Way's whole recorded line, to its end", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const feats = m.chunks.flatMap((c) =>
    c.layers.streets ? (read(`data/${c.layers.streets.url}`) as Chunk).features : [],
  );
  const ends = feats
    .filter((f) => f.properties["road.name"] === "ORCHARD WAY")
    .flatMap((f) => {
      const g = f.geometry as { type: string; coordinates: number[][] | number[][][] };
      const lines = (g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) as number[][][];
      return lines.map((ln) => ln[ln.length - 1]!);
    });
  expect(ends).toContainEqual([174.7805, -41.2905]);
});

/** The wood blocks of a built file, as centres in local metres. */
function woodBlocks(input: Parameters<typeof buildBackdrop>[0]): [number, number][] {
  const { file } = buildBackdrop(input);
  const g = BACKDROP_WOOD_CELL_M;
  return file.sectors.flatMap((s) =>
    Array.from(
      { length: s.wood.length / 3 },
      (_, k) => [file.at[0] + s.wood[3 * k]! * g, file.at[1] + s.wood[3 * k + 1]! * g] as [number, number],
    ),
  );
}

test("a road past the near zone is read from the database and keeps a wood block off it, without a picture", async () => {
  const [town] = await db.sql<{ id: string; lon: number; lat: number }[]>`
    SELECT id, origin_lon AS lon, origin_lat AS lat FROM towns LIMIT 1`;
  const [area] = await db.sql<{ id: string }[]>`
    SELECT id::text AS id FROM coverage_areas WHERE town_id = ${town!.id} AND published ORDER BY is_default DESC, slug LIMIT 1`;
  const layers = await db.sql<{ key: string; entity_kind: string; render: { recipe?: string } | null }[]>`
    SELECT key, entity_kind, render FROM layers
    WHERE pack_version_id IN (SELECT active_version_id FROM town_packs WHERE town_id = ${town!.id} AND enabled)`;
  const input = await backdropInput(
    db.sql,
    town!.id,
    area!.id,
    projector({ lon: town!.lon, lat: town!.lat, h_m: 0 }),
    layers,
    new Set(),
    new Set(),
  );
  // The far road's end lies more than the near zone (300 m) from the area, yet it is read; so is the outer road,
  // which lies wholly past it.
  const nearEnd = input.roads.filter((r) => r.lines.some((ln) => ln.some((p) => p[0] > 395 && p[0] < 450)));
  const outer = input.roads.filter(
    (r) => r.lines.length > 0 && r.lines.every((ln) => ln.length > 0 && ln.every((p) => p[0] > 600)),
  );
  expect(nearEnd).toHaveLength(1);
  expect(nearEnd[0]!.width_m).toBe(FAR_ROAD_WIDTH_M);
  expect(outer).toHaveLength(1);
  expect(outer[0]!.width_m).toBe(OUTER_ROAD_WIDTH_M);

  const g = BACKDROP_WOOD_CELL_M / 2;
  /** The block's square against a road's line: its middle is nearer than half a block plus half the road. */
  const onRoad =
    (line: [number, number][], width: number) =>
    ([x, y]: [number, number]) => {
      const [a, b] = line as [[number, number], [number, number]];
      const t = Math.max(
        0,
        Math.min(
          1,
          ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) /
            ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2),
        ),
      );
      const [px, py] = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      return Math.abs(px - x) < g + width / 2 && Math.abs(py - y) < g + width / 2;
    };
  const onFar = onRoad(FAR_ROAD_LINE, FAR_ROAD_WIDTH_M);
  const onOuter = onRoad(OUTER_ROAD_LINE, OUTER_ROAD_WIDTH_M);
  const inWood = ([x, y]: [number, number]) => x > 170 && x < 255 && Math.abs(y) < 100;
  const inBigWood = ([x]: [number, number]) => x > 650 && x < 990;

  const withRoad = woodBlocks(input);
  expect(withRoad.filter(inWood).some(([, y]) => y > 20)).toBe(true);
  expect(withRoad.filter(inWood).some(([, y]) => y < -20)).toBe(true);
  expect(withRoad.filter(onFar)).toEqual([]);
  expect(withRoad.filter(onOuter)).toEqual([]);
  // Without a road, the block that stood on it comes back (the outer one proves the read reaches past the near zone).
  const without = (road: (typeof input.roads)[number]) =>
    woodBlocks({ ...input, roads: input.roads.filter((r) => r !== road) });
  expect(without(nearEnd[0]!).filter(inWood).filter(onFar).length).toBeGreaterThan(0);
  expect(without(outer[0]!).filter(inBigWood).filter(onOuter).length).toBeGreaterThan(0);
}, 120_000);

async function render(light: "light" | "dark", at = { e: -150, n: 0 }, pitch_deg = 4): Promise<PNG> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // From inside the area, down the street to the east and past its edge.
  const camera = JSON.stringify({
    position: { e: at.e, n: at.n, u: 1.6 },
    yaw_deg: 90,
    pitch_deg,
    roll_deg: 0,
    vfov_deg: 60,
  });
  await page.goto(
    `http://localhost:${server.port}/testville?render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(camera)}`,
  );
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

pictureTest("backdrop-street-light.png", () => render("light"));
pictureTest("backdrop-street-dark.png", () => render("dark"));
// Close to the edge, looking east along the street between rows of far trees: each stands on the ground, trunk and all.
// Pitched 12 degrees up so the near road, whose grain the machines draw differently, is a thin band at the bottom
// and the picture is mostly grass, trees and sky, while the trunks still meet the ground in view.
pictureTest("backdrop-edge-trees.png", () => render("light", { e: -10, n: 0 }, 12));
// Flat walls, far trees and a plain night sky hold about 40 colours, right at the usual limit, though the scene is all
// there: it asks for 30, well over the handful an empty sky has.
pictureTest(
  "backdrop-edge-trees-dark.png",
  () => render("dark", { e: -10, n: 0 }, 12),
  undefined,
  undefined,
  30,
);

// Along the middle line of the far road (the street running from the area's centre out to the far end), nothing but
// the road shows: the lawn never cuts through it at any distance. Points are projected from the street's own
// line, so they follow it as it drifts off the camera's axis.
test("the far road keeps its colour along its middle line, not the lawn's", async () => {
  const png = await render("light", { e: -10, n: 0 }, 12);
  const cam = { ...FAR_ROAD_CAMERA, width: png.width, height: png.height };
  const seen: string[] = [];
  const wrong: unknown[] = [];
  for (const { p, at } of farRoadMiddlePixels(cam)) {
    if (!at) continue;
    seen.push(`${at.x},${at.y}`);
    if (!isRoadGrey(png, at.x, at.y)) wrong.push({ e: p.e, ...at });
  }
  expect(wrong).toEqual([]);
  // Distinct pixels: the points really are spread along the road, not one place.
  expect(new Set(seen).size).toBeGreaterThan(15);
}, 120_000);
