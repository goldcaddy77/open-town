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
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** A phone-size render with the walker at (e, n), eye height, looking north (or, with `yaw_deg` 180, south). */
async function render(
  e: number,
  n: number,
  look: { yaw_deg?: number; light?: "light" | "dark"; holdSheetMs?: number } = {},
): Promise<PNG> {
  const camera = JSON.stringify({
    position: { e, n, u: 1.6 },
    yaw_deg: look.yaw_deg ?? 0,
    pitch_deg: 10,
    roll_deg: 0,
    vfov_deg: 60,
  });
  const page: Page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // The crown sheet is a file of its own: its answer is read, so a picture of the stand-in sprays never passes for the baked crown.
  const sheetStatus: number[] = [];
  page.on("response", (r) => {
    if (r.url().includes("summer-crowns")) sheetStatus.push(r.status());
  });
  if (look.holdSheetMs)
    await page.route("**/summer-crowns*", async (route) => {
      await new Promise((r) => setTimeout(r, look.holdSheetMs));
      await route.continue();
    });
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${look.light ?? "light"}&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${server.port}/testville/trees?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  expect(sheetStatus).toEqual([200]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

pictureTest("trees-next-to-round.png", () => render(ROUND_AT[0], ROUND_AT[1] - NEXT_TO_M));
pictureTest("trees-next-to-conifer.png", () => render(CONIFER_AT[0], CONIFER_AT[1] - NEXT_TO_M));
pictureTest("trees-wood-60m.png", () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 60));
pictureTest("trees-wood-200m.png", () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 200));
// The same trees at night hold few colours: the dark pictures ask for fewer than the light ones do.
const DARK_MIN_COLOURS = 15;
pictureTest(
  "trees-next-to-round-dark.png",
  () => render(ROUND_AT[0], ROUND_AT[1] - NEXT_TO_M, { light: "dark" }),
  120_000,
  undefined,
  DARK_MIN_COLOURS,
);
pictureTest(
  "trees-wood-60m-dark.png",
  () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 60, { light: "dark" }),
  120_000,
  undefined,
  DARK_MIN_COLOURS,
);
pictureTest(
  "trees-wood-200m-dark.png",
  () => render(WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 200, { light: "dark" }),
  120_000,
  undefined,
  DARK_MIN_COLOURS,
);

// A proof render waits for the crown sheet, as it waits for the sky and the water: a file that arrives late gives the
// same picture as one that arrives at once (never the stand-in sprays).
test("a proof render waits for a late crown sheet and draws the same picture", async () => {
  const at = [WOOD_AT[0], WOOD_AT[1] - WOOD_HALF_M - 60] as const;
  const [quick, late] = [
    await render(...at, { light: "dark" }),
    await render(...at, { light: "dark", holdSheetMs: 4000 }),
  ];
  expect(late.data.equals(quick.data)).toBe(true);
}, 120_000);

// A tree just inside the near level and the same tree just past it are as bright, by day and by night, seen from the
// side the light falls on and from the other. Two things once made the far tree wrong here: the whole crown lit as if
// it faced straight up, and the trunk tinted with the leaf colour.
const INSIDE_M = 30;
const PAST_M = 40;
const BRIGHTNESS_TOLERANCE = 0.2;
const EYE_M = 1.6;
const PITCH_DEG = 10;
const VFOV_DEG = 60;
/** The round tree's crown middle, above the ground: its crown base (3 tenths of 11 m) and half its crown. */
const CROWN_MIDDLE_M = 3.3 + (11 - 3.3) / 2;

/** The mean brightness (0 to 255) of a square of a picture around where the crown's middle is seen from `metres` away. */
function crownBrightness(picture: PNG, metres: number): number {
  const focal = picture.height / 2 / Math.tan((VFOV_DEG / 2) * (Math.PI / 180));
  const above = Math.atan((CROWN_MIDDLE_M - EYE_M) / metres) - PITCH_DEG * (Math.PI / 180);
  const cy = Math.round(picture.height / 2 - focal * Math.tan(above));
  const cx = Math.round(picture.width / 2);
  let sum = 0;
  let n = 0;
  for (let y = cy - 12; y <= cy + 12; y++)
    for (let x = cx - 12; x <= cx + 12; x++) {
      const i = (y * picture.width + x) * 4;
      sum += (picture.data[i]! + picture.data[i + 1]! + picture.data[i + 2]!) / 3;
      n++;
    }
  return sum / n;
}

for (const light of ["light", "dark"] as const)
  for (const side of [
    { name: "south", sign: -1, yaw_deg: 0 },
    { name: "north", sign: 1, yaw_deg: 180 },
  ])
    test(`a tree just past the near ones is as bright as just inside them (${light}, seen from the ${side.name})`, async () => {
      const at = (metres: number) =>
        render(ROUND_AT[0], ROUND_AT[1] + side.sign * metres, { yaw_deg: side.yaw_deg, light });
      const inside = crownBrightness(await at(INSIDE_M), INSIDE_M);
      const past = crownBrightness(await at(PAST_M), PAST_M);
      // Not a blank frame: the square holds a crown, so it is not the sky's or the ground's brightness alone.
      expect(inside).toBeGreaterThan(0);
      expect(Math.abs(past - inside)).toBeLessThanOrEqual(BRIGHTNESS_TOLERANCE * Math.max(inside, past, 20));
    }, 60_000);
