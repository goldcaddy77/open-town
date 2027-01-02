// The hard test town: the one block of the invented town that holds the cases that broke, and the place every change
// to how the town is drawn is checked. A pond of 150,000 square metres, a crowned road across the slope, a finished
// house with a sunken garage and drive, a bridge, trees on the slope and along the shore, and a bank and curb drops.
// The ground gives way to what is built on it, the water lies level, and drawing calls stay under 120 in every view.
// tests/guards/hard-test-town.test.ts holds the list of cases to this file. Needs a database and a browser (the pull
// request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN, hardHillAt, writeHillPack } from "../support/hill";
import { pictureTest, steadyIds } from "../support/picture";
import { tapHouse, writeSquaresPack } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
const HOUSES = join(ROOT, "tests/fixtures/houses");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/**
 * Where the house with the sunken drive's front door stands, its front facing east. The invented building's outline
 * (TV-115) is 8.8 m east to west and 12.9 m north to south; the house is 9 m deep and 15 m wide, so its door is put
 * at the middle of the outline's east side, 1.5 m south of the middle because the house's middle is 1.5 m north of
 * its door. The house then lies on its own outline, and the foundation drawn from that outline has no bare stretch.
 */
const HOUSE_AT: [number, number] = [174.7796166, -41.2907323];
const EYE_M = 1.6;
/** The pond's sides in metres from the town's centre: 560 by 270, 151,200 square metres. */
const POND = { e: [-280, 280], n: [130, 400] } as const;
/** Trees of the hard test town: [east, north] in metres from the town's centre, habit, height, crown spread. */
const TREES: [number, number, string, number, number][] = [
  [-262, 118, "round", 11, 8],
  [-250, 120, "oval", 13, 7],
  [-205, 60, "conifer", 15, 5],
  [-180, 30, "round", 10, 8],
  [-150, 75, "spreading", 9, 11],
  [-120, 45, "vase", 12, 8],
  [-110, 105, "conifer", 14, 5],
  [-20, 70, "oval", 12, 7],
];
const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
const views: Record<string, string> = {};
// Walk mode ignores a start height under render=1, so a view that stands higher is lifted after the page opens:
// [height above the ground in metres, pitch in degrees, down negative].
const lifts: Record<string, [number, number]> = {
  street: [5, -2],
  bank: [4, -8],
  threeQuarter: [28, -22],
  walkEye: [7, -2],
  drop: [3.2, -7],
  paving: [2.5, -14],
  pavingAbove: [45, -55],
  above: [250, -30],
};

const cameraAt = (e: number, n: number, yaw: number, pitch = 4) =>
  JSON.stringify({
    position: { e, n, u: EYE_M },
    yaw_deg: yaw,
    pitch_deg: pitch,
    roll_deg: 0,
    vfov_deg: 60,
  });

const geojson = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });

/** A layer pack on the invented town: the pond, a crowned road across the slope, and a bridge over the pond. */
function writeBlockPack(dir: string) {
  mkdirSync(join(dir, "data"), { recursive: true });
  const [[e0, e1], [n0, n1]] = [POND.e, POND.n];
  const dock = lonLat(0, n0 - 6);
  const ring = [lonLat(e0, n0), lonLat(e1, n0), lonLat(e1, n1), lonLat(e0, n1), lonLat(e0, n0)];
  writeFileSync(
    join(dir, "data/ponds.geojson"),
    geojson([
      {
        type: "Feature",
        properties: { pond_no: "P1", name: "The big pond" },
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    ]),
  );
  // Two drives close together across the crowned lane's north curb: each starts flush with the road's north edge
  // (which runs down the slope), so the curb drops twice and no paving lies out on the roadway.
  const south = (e: number) => -82.74 - 0.1 * e;
  const drive = (id: string, e0: number, e1: number, north = -70) => ({
    type: "Feature",
    properties: { drive_no: id },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          lonLat(e0, south(e0)),
          lonLat(e1, south(e1)),
          lonLat(e1, north),
          lonLat(e0, north),
          lonLat(e0, south(e0)),
        ],
      ],
    },
  });
  writeFileSync(
    join(dir, "data/drives.geojson"),
    // The second drive runs on to the south wall of the house on the lane's north side (its wall is at n = -30.3).
    geojson([drive("D1", -41.5, -38.5), drive("D2", -36, -33, -30)]),
  );
  // A walk that bends 3 m sideways on its way up the slope from the lane's north sidewalk, 1.2 m wide, beside the drives.
  const bend: [number, number][] = [];
  for (let k = 0; k <= 6; k++) bend.push([-30 + 3 * Math.sin((k / 6) * Math.PI), -76 + (k * 16) / 6]);
  // It then runs straight on to the same house's south wall, so it is whole from the sidewalk to the house.
  bend.push([-30, -45], [-30, -30]);
  // Like the drives, the walk's first points lie on the road's north edge, so it runs through the sidewalk
  // and meets the roadway with no strip of grass between.
  const side = (dir: 1 | -1) =>
    bend.map(([e, n], k): [number, number] => [e + dir * 0.6, k === 0 ? south(e + dir * 0.6) : n]);
  writeFileSync(
    join(dir, "data/walks.geojson"),
    geojson([
      {
        type: "Feature",
        properties: { walk_no: "W1" },
        geometry: {
          type: "Polygon",
          coordinates: [[...side(-1), ...side(1).reverse(), side(-1)[0]!].map(([e, n]) => lonLat(e, n))],
        },
      },
    ]),
  );
  writeFileSync(
    join(dir, "data/trees.geojson"),
    geojson(
      TREES.map(([e, n, habit, height, spread], i) => ({
        type: "Feature",
        properties: {
          tree_no: `T${i + 1}`,
          species: habit === "conifer" ? "Invented spruce" : "Invented oak",
          habit,
          height,
          spread,
          dbh: Math.round(height * 2.5) / 100,
        },
        geometry: { type: "Point", coordinates: lonLat(e, n).map((v) => Math.round(v * 1e7) / 1e7) },
      })),
    ),
  );
  const [bw, bs, be, bn] = [-300, -100, 300, 420];
  writeFileSync(
    join(dir, "data/block.geojson"),
    geojson([
      {
        type: "Feature",
        properties: { block_no: "B1" },
        geometry: {
          type: "Polygon",
          coordinates: [[lonLat(bw, bs), lonLat(be, bs), lonLat(be, bn), lonLat(bw, bn), lonLat(bw, bs)]],
        },
      },
    ]),
  );
  const way = (seg: string, pts: [number, number][], more: Record<string, unknown>) => ({
    type: "Feature",
    properties: { seg, label: "BLOCK LANE", width: 6.5, walk: 1.8, ...more },
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => lonLat(e, n)) },
  });
  writeFileSync(
    join(dir, "data/lanes.geojson"),
    geojson([
      // Across the slope, 15 cm higher in the middle. Well south of every house (their fronts face the street
      // at n 0, about 25 m from them; this lane is 40 m or more from each), so it is never the nearer road.
      way(
        "L1",
        [
          [-140, -84],
          [-60, -80],
          [20, -88],
          [100, -84],
        ],
        { crown: 0.15 },
      ),
      // Across the end of the crowned lane: it runs into this one, where the bank beside it has faded.
      way(
        "L3",
        [
          [100, -130],
          [100, -84],
          [100, -50],
        ],
        { crown: 0.06, label: "CROSS LANE" },
      ),
      // Over the pond, a straight line between its ends.
      way(
        "L2",
        [
          [150, 100],
          [150, 180],
          [150, 260],
        ],
        { crown: 0, bridge: true },
      ),
    ]),
  );
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-block",
      version: "1.0.0",
      kind: "layer",
      title: "An uneven block (invented): a pond, a crowned lane and a bridge",
      applies_to: { towns: "*" },
      // Where the boat starts: on the grass just south of the pond's near shore, facing north over the water.
      settings: { "row.start_points": [{ lon: dock[0], lat: dock[1], yaw_deg: 0 }] },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [
        {
          key: "ponds",
          connector: "geojson-file",
          path: "data/ponds.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
        {
          key: "trees",
          connector: "geojson-file",
          path: "data/trees.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
        {
          key: "block",
          connector: "geojson-file",
          path: "data/block.geojson",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
        },
        {
          key: "drives",
          connector: "geojson-file",
          path: "data/drives.geojson",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
        },
        {
          key: "walks",
          connector: "geojson-file",
          path: "data/walks.geojson",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
        },
        {
          key: "lanes",
          connector: "geojson-file",
          path: "data/lanes.geojson",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
        },
      ],
      attributes: [
        { key: "pond.name", type: "string", label: "Pond" },
        { key: "tree.species", type: "string", label: "Species" },
        { key: "tree.habit", type: "string", label: "Habit" },
        { key: "tree.height_m", type: "number", label: "Height" },
        { key: "tree.crown_spread_m", type: "number", label: "Crown spread" },
        { key: "tree.dbh_m", type: "number", label: "Trunk diameter" },
      ],
      layers: [
        {
          key: "ponds",
          title: "Ponds",
          entity_kind: "pond",
          geometry: "polygon",
          from: "ponds",
          id: "pond_no",
          fields: { "pond.name": { from: "name" } },
          method: "recorded",
          render: { recipe: "surface", level: true, look: "water", color: "#3d6f8f" },
        },
        {
          key: "drives",
          title: "Drives",
          entity_kind: "driveway",
          geometry: "polygon",
          from: "drives",
          id: "drive_no",
          fields: {},
          method: "recorded",
          render: { recipe: "surface", color: "#6b6a66" },
        },
        {
          key: "walks",
          title: "Walks",
          entity_kind: "walk",
          geometry: "polygon",
          from: "walks",
          id: "walk_no",
          fields: {},
          method: "recorded",
          render: { recipe: "surface", color: "#a39f96" },
        },
        {
          key: "lanes",
          title: "Lanes",
          entity_kind: "road",
          geometry: "line",
          from: "lanes",
          id: "seg",
          fields: {
            "road.name": { from: "label" },
            "road.surface_width_m": { from: "width" },
            "road.sidewalk_left_m": { from: "walk" },
            "road.sidewalk_right_m": { from: "walk" },
            "road.crown_m": { from: "crown", type: "number" },
            "road.bridge": { from: "bridge", type: "boolean" },
          },
          method: "recorded",
          // No `render`: the town's own streets layer draws every `road` entity once.
        },
        {
          key: "trees",
          title: "Trees",
          entity_kind: "tree",
          geometry: "point",
          from: "trees",
          id: "tree_no",
          fields: {
            "tree.species": { from: "species" },
            "tree.habit": { from: "habit" },
            "tree.height_m": { from: "height" },
            "tree.crown_spread_m": { from: "spread" },
            "tree.dbh_m": { from: "dbh" },
          },
          method: "recorded",
          render: { recipe: "tree" },
        },
        {
          key: "block",
          title: "Block",
          entity_kind: "block",
          geometry: "polygon",
          from: "block",
          id: "block_no",
          fields: {},
          method: "recorded",
        },
      ],
    }),
  );
  // The invented town publishes only what its areas cover: this one covers the pond, the lane and the bridge.
  const areaPack = join(dir, "../zz-block-area");
  mkdirSync(areaPack, { recursive: true });
  writeFileSync(
    join(areaPack, "pack.json"),
    JSON.stringify({
      name: "zz-block-area",
      version: "1.0.0",
      kind: "area",
      title: "The uneven block (invented)",
      town_id: "zz-qq-testville",
      areas: [
        {
          slug: "block",
          title: "Uneven block",
          select: { layer: "block", where: {}, buffer_m: 0 },
          published: true,
        },
      ],
    }),
  );
}

beforeAll(async () => {
  db = await freshDatabase("uneven_block");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-block-"));
  work = mkdtempSync(join(tmpdir(), "opentown-block-pack-"));
  writeHillPack(join(work, "zz-hill"), hardHillAt);
  writeBlockPack(join(work, "zz-block"));
  // The finished house with the sunken drive, as in the made-house picture.
  const houses = join(work, "zz-made");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), houses, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(houses, "pack.json"), "utf8"));
  const load = (f: string) => JSON.parse(readFileSync(join(HOUSES, f), "utf8"));
  const claim = (key: string, value: unknown) => ({
    entity: { kind: "building", stable_key: "TV-115" },
    key,
    value,
    method: "derived",
  });
  writeFileSync(
    join(houses, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-made",
      title: "A made house (invented)",
      entities: [],
      claims: [
        claim("house.plan", load("plan-duplex.json")),
        claim("house.description", {
          v: 1,
          at: HOUSE_AT,
          front_bearing_deg: 90,
          approved: true,
          // The sunken drive and the garage need no second siding, shutters, stone or paving: each finish pattern
          // is a mesh of its own, and this house keeps six of the made-house picture's eleven.
          description: {
            ...load("desc-duplex.json"),
            pattern: { wall: "clapboard", roof: "shingle", drive: "asphalt" },
          },
        }),
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({
    out,
    packs: [
      ...PACKS,
      join(work, "zz-hill"),
      join(work, "zz-block"),
      join(work, "zz-block-area"),
      houses,
      // Squares of 200 m: the invented town's own 120 m would open this small area whole, not streamed.
      writeSquaresPack(join(work, "zz-squares")),
    ],
  });
  const [he, hn] = frame.toLocal(HOUSE_AT[0], HOUSE_AT[1], 0);
  // The street, looking east up the slope from beside the road, lifted 5 m after load, so the road covers a small
  // part of the frame and the lane, both rows of houses and the ground that meets them are in view; the house from
  // its street; the pond and bridge.
  views.street = cameraAt(-150, -12, 90);
  views.house = cameraAt(he + 20.7, hn, 270, 3);
  views.pond = cameraAt(200, -20, 330);
  // The pond from its south-west shore, clear of every road, the lane on its bank from the low land south of it
  // looking at where it meets the cross lane, and two drives close together where the lane's curb drops, from the grass on the far side of the lane (about 9 m back from
  // its south edge) looking north across it, so the road is a narrow band and grass fills the near half of the frame.
  // The start point of the boat, on the grass 6 m south of the pond's near shore.
  views.dock = cameraAt(0, POND.n[0] - 6, 0, 0);
  // The shore view stands 12 m back from the shore so the grass, the water and the far bank are all in view.
  views.shore = cameraAt(-230, 118, 10, -8);
  views.bank = cameraAt(-40, -125, 73, -8);
  // The eye is lifted after load (see lifts): the bank there falls 1.4 m, so at walking height the south sidewalk and
  // the road crown would hide the far curb. About 1.2 m above the crown it sees over them.
  views.drop = cameraAt(-37, -94.5, 0, -7);
  // The two drives and the bent walk beside them, from the grass north of them looking down the slope at them.
  views.paving = cameraAt(-34, -52, 185, -10);
  // The second drive and the walk from 45 m up, 92 m south of the house's row, looking north and down: the frame runs
  // from the sidewalk by the lane to past the house, so the house, its drive and its walk are all in view, each whole
  // from the house to the sidewalk, with no lawn over it and none of it on the sidewalk.
  views.pavingAbove = cameraAt(-33, -92, 0, -10);
  // The whole pond from above: 150 m south of its near shore looking north, 250 m up (lifted after load), pitched
  // 30 degrees down. The near shore is about 42 degrees below the eye and the far one about 24, and at that range the
  // frame is wider than the pond's 560 m, so all four shores are in view with the land, lane and sky around them: a
  // frame of straight-down water alone is too even in the dark to pass the not-blank check.
  views.above = cameraAt(0, POND.n[0] - 280, 0);
  // The crowned lane meets the cross lane at (100, -84): from the grass across the street, 22 m off, looking at the mouth,
  // so the sidewalk and curb stop at it and the near road is a narrow band. Then the cross lane leaving the block
  // through its south edge (n = -100), from the grass beside it inside the block, so the strip of the far view past the
  // edge is seen with no grass on it.
  views.junction = cameraAt(112, -104, 312, -4);
  views.exit = cameraAt(126, -78, 220, -4);
  // The whole hard town in one frame, the way the scene book's three-quarter camera sees a scene: from the south-east,
  // 28 m up (lifted after load), looking north-west at the sunken garage's east-facing door and its drive, with the
  // slope, the trees and the pond behind the house. Then at walking height on the drive's side, looking at the door
  // with the pond's shore far up the slope. The pond in the second view is a best aim, not a checked sight line.
  views.threeQuarter = cameraAt(he + 50, hn - 70, 325, -22);
  views.walkEye = cameraAt(he + 30, hn - 22, 330, 0);
  // The round corner where the crowned lane's south curb meets the cross lane's west one (about (97, -87)): from the
  // grass 13 m off to the south-east, looking at it, so the curb's arc, its ramp and the sidewalk beside the lawn are in frame.
  views.corner = cameraAt(106, -97, 316, -6);
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** Opens a view. `picture` is the page the picture tests shoot: it draws no buttons, so a test that taps turns it off. */
async function open(
  view: string,
  light: "light" | "dark",
  picture = true,
): Promise<{ page: Page; errors: string[] }> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `${picture ? "render=1&" : ""}time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(views[view]!)}`;
  await page.goto(`http://localhost:${server.port}/testville/block?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 90_000,
  });
  const lift = lifts[view];
  // A page that failed to load has no look function: the test reports its error, not a missing function.
  if (lift && (await page.evaluate(() => window.__opentown?.ready === true)))
    await page.evaluate(([u, p]) => window.__opentownLook!(u!, p!), lift);
  return { page, errors };
}

async function render(light: "light" | "dark", view = "street"): Promise<PNG> {
  const { page, errors } = await open(view, light);
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

test("the release carries the pond whole, the crowned lane, the bridge and the finished house", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(out, "data", p), "utf8"));
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const m = ReleaseManifest.parse(read(live.manifest.url));
  expect(m.ground?.estimated).toBe(false);
  const features = m.chunks
    .flatMap((c) => Object.values(c.layers))
    .flatMap((l) => (read(l.url) as Chunk).features);
  expect(features.some((f) => f.properties["pond.name"] === "The big pond")).toBe(true);
  expect(features.some((f) => f.properties["road.crown_m"] === 0.15)).toBe(true);
  expect(features.some((f) => f.properties["road.bridge"] === true)).toBe(true);
  const made = features.filter((f) => f.properties["house.model"]);
  expect(made).toHaveLength(1);
  // The sunken garage: the house's mesh carries a drive that runs down by a real drop.
  const model = made[0]!.properties["house.model"] as { drive?: { drop_m: number } };
  expect(model.drive?.drop_m).toBeGreaterThanOrEqual(0.15);
  // Two drives across the curb, each with its own curb drop.
  const driveFeatures = m.chunks
    .flatMap((c) => Object.entries(c.layers))
    .filter(([key]) => key.endsWith("drives"))
    .flatMap(([, l]) => (read(l.url) as Chunk).features);
  expect(driveFeatures).toHaveLength(2);
  expect(features.filter((f) => f.properties["tree.habit"]).length).toBeGreaterThanOrEqual(8);
  expect(features.filter((f) => f.properties["tree.habit"])).toHaveLength(TREES.length);
  const [[e0, e1], [n0, n1]] = [POND.e, POND.n];
  expect((e1 - e0) * (n1 - n0)).toBeGreaterThanOrEqual(150_000);
}, 60_000);

for (const view of [
  "street",
  "house",
  "pond",
  "shore",
  "bank",
  "drop",
  "paving",
  "junction",
  "exit",
  "threeQuarter",
  "walkEye",
  "corner",
]) {
  // The new views' pictures are drawn in both lights below; their draw calls do not differ with the light.
  for (const light of ["junction", "exit", "threeQuarter", "walkEye", "corner"].includes(view)
    ? (["light"] as const)
    : (["light", "dark"] as const))
    test(`the town loads and draws under 120 calls: ${view}, ${light}`, async () => {
      const { page, errors } = await open(view, light);
      const state = (await page.evaluate(() => window.__opentown)) as {
        error?: string;
        stats?: { drawCalls: number };
      };
      await page.close();
      expect(state.error).toBeUndefined();
      expect(errors).toEqual([]);
      expect(state.stats?.drawCalls).toBeGreaterThan(0);
      expect(state.stats?.drawCalls).toBeLessThan(120);
    }, 120_000);
}

// The block is cut in squares of 200 m, so it opens streamed: the tile files (.bin) are asked for, and a tap on the
// finished house with the sunken garage opens that house's card (its own plan's card, not the nearest building's).
test("close to the finished house with the sunken garage, a tap opens its card on the streamed path", async () => {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => requests.push(r.url()));
  try {
    await page.goto(
      `http://localhost:${server.port}/testville/block?time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(views.house!)}`,
    );
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 90_000,
    });
    expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
    expect(requests.some((u) => new URL(u).pathname.endsWith(".bin"))).toBe(true);
    await tapHouse(page, { x: 500, y: 280 });
    const card = await page.locator("#inspect").innerText();
    expect(card).not.toBe("");
    expect(card).toContain("TV-115");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 120_000);

// The whole way: the town's data lists a start point, the switcher lists Row only there, picking it puts the oars on
// the screen, and the person in the switcher puts the walker back on the shore. Walking and rowing are the two modes
// of the invented town (the bike is listed anywhere); away from the dock Row is not in the switcher.
test("Row is in the switcher only at the start point; it shows the oars, and the person puts the walker back on the shore", async () => {
  const away = await open("street", "light", false);
  await away.page.waitForFunction(() => window.__opentown?.ready === true, null, { timeout: 30_000 });
  // Once the list is drawn (Bike is in it anywhere), Row is not.
  await away.page.waitForFunction(
    () => document.querySelector("#mode-menu button[data-mode=bike]") !== null,
    null,
    {
      timeout: 30_000,
    },
  );
  expect(await away.page.locator("#mode-menu button[data-mode=row]").count()).toBe(0);
  await away.page.close();
  const { page, errors } = await open("dock", "light", false);
  const action = page.locator("#action");
  const picker = page.locator("#mode-open");
  await picker.waitFor({ state: "visible", timeout: 30_000 });
  expect(await picker.getAttribute("aria-label")).toBe("Way of getting around: Walk");
  await picker.click();
  // The person first, then the others in the town's order.
  const names = await page
    .locator("#mode-menu button")
    .evaluateAll((b) => b.map((x) => x.getAttribute("aria-label")));
  expect(names[0]).toBe("Walk");
  expect([...names].sort()).toEqual(["Bike", "Row", "Walk"]);
  // On a 390 by 669 phone, open, it covers none of the controls beside it.
  await page.setViewportSize({ width: 390, height: 669 });
  const boxes = await page.evaluate(() => {
    const r = (q: string) => {
      const e = document.querySelector(q);
      if (!e || (e as HTMLElement).hidden) return null;
      const b = e.getBoundingClientRect();
      return { l: b.left, r: b.right, t: b.top, b: b.bottom };
    };
    const mine = [r("#mode-open")!, r("#mode-menu")!];
    const others = ["#place-open", "#credits-open", "#stick", "#round-map", "#view-switch", "#action"].map(r);
    return mine.flatMap((m) => others.map((o) => !!o && o.l < m.r && o.r > m.l && o.t < m.b && o.b > m.t));
  });
  expect(boxes.some(Boolean)).toBe(false);
  await page.locator("#mode-menu button[data-mode=row]").click();
  await page.locator("#pads").waitFor({ state: "visible", timeout: 30_000 });
  expect(await page.locator("#pads .pad").count()).toBe(2);
  expect(await picker.getAttribute("aria-label")).toBe("Way of getting around: Row");
  await action.waitFor({ state: "visible", timeout: 30_000 });
  expect(await action.textContent()).toBe("Leave boat");
  // On a phone held sideways the button must not cover the only words on how to row.
  for (const size of [
    { width: 800, height: 360 },
    { width: 812, height: 375 },
  ]) {
    await page.setViewportSize(size);
    const hint = await page.locator("#hint").boundingBox();
    const button = await action.boundingBox();
    expect(hint).not.toBeNull();
    expect(button!.y).toBeGreaterThanOrEqual(hint!.y + hint!.height);
    // Nor either pad: it sits in the gap between them.
    for (const pad of await page.locator("#pads .pad").all()) {
      const p = (await pad.boundingBox())!;
      expect(button!.x + button!.width <= p.x || button!.x >= p.x + p.width).toBe(true);
    }
  }
  // A held pad moves the boat: the two parts joined on the page.
  const where = () => page.evaluate(() => window.__opentownWhere!());
  const before = await where();
  const padBox = (await page.locator("#pads .pad").first().boundingBox())!;
  await page.mouse.move(padBox.x + padBox.width / 2, padBox.y + padBox.height / 2);
  await page.mouse.down();
  await page.waitForFunction(
    (from) => {
      const [x, y] = window.__opentownWhere!();
      return Math.hypot(x - from[0]!, y - from[1]!) > 0.05;
    },
    before,
    { timeout: 30_000 },
  );
  await page.mouse.up();
  // The boat's own button leaves; then the boat again, and this time the person in the switcher, by keys.
  await action.click();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 30_000 });
  expect(await picker.getAttribute("aria-label")).toBe("Way of getting around: Walk");
  await picker.click();
  await page.locator("#mode-menu button[data-mode=row]").click();
  await page.locator("#pads").waitFor({ state: "visible", timeout: 30_000 });
  await picker.focus();
  await page.keyboard.press("Enter");
  await page.locator("#mode-menu button[data-mode=walk]").focus();
  await page.keyboard.press("Enter");
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 30_000 });
  expect(await picker.getAttribute("aria-label")).toBe("Way of getting around: Walk");
  await page.close();
  expect(errors).toEqual([]);
}, 120_000);

pictureTest("uneven-block-light.png", () => render("light"));
pictureTest("uneven-block-dark.png", () => render("dark"));
// The street on real ground: the pond from its shore, the lane on its bank, and a curb with a drop.
for (const [name, view] of [
  ["pond-from-shore", "shore"],
  ["pond-from-above", "above"],
  ["road-on-bank", "bank"],
  ["curb-drop", "drop"],
  ["paving-on-slope", "paving"],
  ["paving-from-above", "pavingAbove"],
  ["street-junction", "junction"],
  ["street-leaves-area", "exit"],
  // The hard test town: the pond, the sunken garage, the slope and the trees in one frame.
  ["hard-test-town-three-quarter", "threeQuarter"],
  ["hard-test-town-walk-eye", "walkEye"],
  ["street-corner", "corner"],
  // The finished house's sunken garage and drive close up, on the streamed path.
  ["house-sunken-garage", "house"],
] as const)
  for (const light of ["light", "dark"] as const)
    pictureTest(`${name}-${light}.png`, () => render(light, view));
