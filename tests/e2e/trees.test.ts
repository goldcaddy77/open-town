// Trees close to the walker, at phone size: next to a round tree, next to a conifer, and a wood at 60 m and at 200 m.
// The trees are an invented layer on the invented town, written here so the test needs no committed data.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** The invented town's frame origin: positions below are metres east and north of it, in open ground. */
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });

const ROUND_AT: [number, number] = [120, -200];
const CONIFER_AT: [number, number] = [200, -200];
const WOOD_AT: [number, number] = [310, 0];
const WOOD_HALF_M = 30;
/** Where the walker stands for the street of trees: the town's limits lie 399 m east and west and 300 m north and south of its middle, and a tree past them is not in the town. */
const ROW_FROM: [number, number] = [-250, -290];
/** Level gaze down the street: the frame holds trees and ground, little flat night sky. */
const ROW_PITCH_DEG = 2;
/** Trees straight ahead of ROW_FROM at these distances (metres): near, middle, far and past 400 m, close enough together that a dark frame is full of tones. There are two trees at each distance, one on each side of the line, so none hides the next. */
const ROW_DISTANCES_M = [12, 22, 30, 45, 60, 90, 120, 180, 250, 330, 420, 520];
/** Close to a tree: the camera stands this far south of it, looking north: near enough for the near level (35 m), far enough that a 14 m tree fits the phone frame. */
const NEXT_TO_M = 18;

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

/** A small seeded generator, so the wood is the same on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function treeFeature(id: string, at: [number, number], habit: string, height: number, spread: number) {
  const [lon, lat] = P.toLonLat(at[0], at[1], 0);
  return {
    type: "Feature",
    properties: {
      tree_no: id,
      species: habit === "conifer" ? "Invented spruce" : "Invented oak",
      habit,
      height,
      spread,
      dbh: Math.round(height * 2.5) / 100,
    },
    geometry: { type: "Point", coordinates: [Math.round(lon * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7] },
  };
}

beforeAll(async () => {
  db = await freshDatabase("trees");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-trees-"));
  work = mkdtempSync(join(tmpdir(), "opentown-trees-pack-"));
  const pack = join(work, "zz-trees");
  mkdirSync(join(pack, "data"), { recursive: true });
  const rand = rng(20261230);
  const features = [
    treeFeature("T-round", ROUND_AT, "round", 11, 9),
    treeFeature("T-conifer", CONIFER_AT, "conifer", 14, 5.5),
  ];
  // Two trees at each distance, one each side, of every habit and several heights, so a dark frame is full of tones.
  const rowHabits = ["round", "oval", "conifer", "spreading", "vase"];
  for (const [i, d] of ROW_DISTANCES_M.entries())
    for (const [side, offset] of [-1, 1].entries()) {
      const habit = rowHabits[(i + side * 2) % rowHabits.length]!;
      const height = 9 + ((i * 5 + side * 3) % 8);
      features.push(
        treeFeature(
          `T-row-${d}-${side}`,
          [ROW_FROM[0] + offset * (i % 2 ? 13 : 6), ROW_FROM[1] + d + side * 7],
          habit,
          height,
          Math.round(height * (habit === "conifer" ? 0.4 : 0.7) * 10) / 10,
        ),
      );
    }
  const habits = ["round", "oval", "conifer", "spreading", "vase"];
  for (let i = 0; i < 150; i++) {
    const habit = habits[Math.floor(rand() * habits.length)]!;
    const height = 8 + rand() * 8;
    features.push(
      treeFeature(
        `T-wood-${i}`,
        [WOOD_AT[0] + (rand() * 2 - 1) * WOOD_HALF_M, WOOD_AT[1] + (rand() * 2 - 1) * WOOD_HALF_M],
        habit,
        Math.round(height * 10) / 10,
        Math.round(height * (habit === "conifer" ? 0.4 : 0.7) * 10) / 10,
      ),
    );
  }
  writeFileSync(
    join(pack, "data/trees.geojson"),
    JSON.stringify({ type: "FeatureCollection", features }, null, 1),
  );
  // The invented town publishes only what its areas cover: one more area covers the trees.
  const areaPack = join(work, "zz-trees-area");
  mkdirSync(areaPack, { recursive: true });
  writeFileSync(
    join(areaPack, "pack.json"),
    JSON.stringify({
      name: "zz-trees-area",
      version: "1.0.0",
      kind: "area",
      title: "Trees area (invented)",
      town_id: "zz-qq-testville",
      areas: [
        {
          slug: "trees",
          title: "Trees",
          select: { layer: "trees", where: {}, buffer_m: 40 },
          published: true,
        },
      ],
    }),
  );
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-trees",
      version: "1.0.0",
      kind: "layer",
      title: "Trees (invented)",
      applies_to: { towns: "*" },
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
          key: "trees",
          connector: "geojson-file",
          path: "data/trees.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
      ],
      attributes: [
        { key: "tree.species", type: "string", label: "Species" },
        { key: "tree.habit", type: "string", label: "Habit" },
        { key: "tree.height_m", type: "number", label: "Height" },
        { key: "tree.crown_spread_m", type: "number", label: "Crown spread" },
        { key: "tree.dbh_m", type: "number", label: "Trunk diameter" },
      ],
      layers: [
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
          inspect: { title: "{tree.species}", rows: ["tree.height_m", "tree.dbh_m"] },
        },
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, pack, areaPack] });
  // Every tree planted here is in the town: one left out would leave its picture empty.
  const [{ n }] = (await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'tree'`) as unknown as [
    { n: number },
  ];
  expect(n).toBe(features.length);
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** A phone-size render with the walker at (e, n), eye height, looking north, or turned `yaw` degrees to the right. */
async function render(
  e: number,
  n: number,
  light: "light" | "dark" = "light",
  pitch = 10,
  yaw = 0,
): Promise<PNG> {
  const camera = JSON.stringify({
    position: { e, n, u: 1.6 },
    yaw_deg: yaw,
    pitch_deg: pitch,
    roll_deg: 0,
    vfov_deg: 60,
  });
  const page: Page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${server.port}/testville/trees?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

/** The mean green of the middle of the lone round tree's crown (sky seen through it left out), from `away` metres, looking along `yaw`. */
async function crownGreen(away: number, yaw: number, light: "light" | "dark"): Promise<number> {
  const a = (yaw * Math.PI) / 180;
  const png = await render(ROUND_AT[0] - Math.sin(a) * away, ROUND_AT[1] - Math.cos(a) * away, light, 0, yaw);
  // The tree is 11 m high and 9 m wide; level gaze from 1.6 m, 60 degrees over the picture's 640 rows.
  const perM = 320 / Math.tan(Math.PI / 6) / away;
  let sum = 0;
  let count = 0;
  for (let y = Math.round(320 - 7.7 * perM); y <= 320 - 3.4 * perM; y++)
    for (let x = Math.round(195 - 2.2 * perM); x <= 195 + 2.2 * perM; x++) {
      const o = (y * png.width + x) * 4;
      if (png.data[o + 1]! < png.data[o + 2]!) continue;
      sum += png.data[o + 1]!;
      count++;
    }
  expect(count).toBeGreaterThan(500);
  return sum / count;
}

// Lit, not only in leaf colour: 30 m is drawn with near leaves, 42 m with the crown picture. With the sun behind the walker
// and before them, by day and at night, the crown keeps its brightness where one hands over to the other.
test("a tree is as bright just past the near trees as just inside them, by day and at night, from both sides", async () => {
  for (const light of ["light", "dark"] as const)
    for (const yaw of [0, 180]) {
      const [near, far] = await Promise.all([crownGreen(30, yaw, light), crownGreen(42, yaw, light)]);
      // At night the greens are few: 6 of 255 is not seen, whatever share of the whole it is.
      const ok = Math.abs(far - near) <= Math.max(6, 0.25 * near);
      expect({ light, yaw, ok, near: ok || near, far: ok || far }).toEqual({
        light,
        yaw,
        ok: true,
        near: true,
        far: true,
      });
    }
}, 240_000);

pictureTest("trees-next-to-round.png", () => render(ROUND_AT[0], ROUND_AT[1] - NEXT_TO_M));
pictureTest("trees-next-to-conifer.png", () => render(CONIFER_AT[0], CONIFER_AT[1] - NEXT_TO_M));
pictureTest("trees-wood-60m.png", () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 60));
pictureTest("trees-wood-200m.png", () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 200));
// A street with trees at every distance, in light and in dark: each is leafy, none a blob, a cone or a lump.
pictureTest("trees-street-light.png", () => render(ROW_FROM[0], ROW_FROM[1], "light", ROW_PITCH_DEG));
pictureTest("trees-street-dark.png", () => render(ROW_FROM[0], ROW_FROM[1], "dark", ROW_PITCH_DEG));
