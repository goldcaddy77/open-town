// At night a street light glows and some of a house's windows show a lit room. One invented street light stands in
// front of the invented row of houses; the dark picture holds both, and a phone-size count shows the glow is one
// extra draw. Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
  join(ROOT, "tests/fixtures/extra-packs/zz-blocks"),
];
/** The middle of the invented cape house's outline; the row's fronts face south. */
const CAPE: [number, number] = [174.7798793, -41.2902955];
/** The street light stands this far south of the house and this far west of its middle, metres. */
const LAMP_SOUTH_M = 10;
const LAMP_WEST_M = 3;
/** The walker stands this far south of the house, in line with its middle, metres. */
const STANDOFF_M = 26;

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let house: [number, number] = [0, 0];

beforeAll(async () => {
  db = await freshDatabase("night_glow");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-night-"));
  work = mkdtempSync(join(tmpdir(), "opentown-night-pack-"));
  process.env.DATABASE_URL = db.url;
  // The release's frame is known once it is built; the pack needs the place in longitude and latitude, and the
  // house's own place is already in them: the lamp is put by offsets from it in degrees (1 m is about 9e-6 degrees).
  const pack = join(work, "zz-night");
  mkdirSync(join(pack, "data"), { recursive: true });
  const lamp: [number, number] = [CAPE[0] - LAMP_WEST_M * 1.2e-5, CAPE[1] - LAMP_SOUTH_M * 9e-6];
  writeFileSync(
    join(pack, "data/lamps.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { id: "L1", use: "Street Light" },
          geometry: { type: "Point", coordinates: lamp },
        },
      ],
    }),
  );
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-night",
      version: "1.0.0",
      kind: "layer",
      title: "A street light on an invented street",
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
          key: "lamps",
          connector: "geojson-file",
          path: "data/lamps.geojson",
          publisher: "Testville Works",
          license: "testville-open",
          attribution: "Testville Works",
        },
      ],
      attributes: [],
      layers: [
        {
          key: "lamps",
          title: "Street lights",
          entity_kind: "pole",
          geometry: "point",
          from: "lamps",
          id: "id",
          fields: { "pole.kind": { from: "use" } },
          method: "recorded",
          render: { recipe: "pole", model: "kit:pole", default_height_m: 6 },
          inspect: { title: "Street light", rows: [] },
        },
      ],
    }),
  );
  await buildSite({ out, packs: [...PACKS, pack] });
  const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
  const m = ReleaseManifest.parse(read(`data/${read("data/testville/live.json").manifest.url}`));
  house = projector(m.frame.origin).toLocal(CAPE[0], CAPE[1], 0).slice(0, 2) as [number, number];
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** From the road, looking north at the house with the street light ahead of it; `turn` swings the view east, in degrees. */
const view = (turn = 0) =>
  JSON.stringify({
    position: { e: house[0], n: house[1] - STANDOFF_M, u: 1.6 },
    yaw_deg: turn,
    pitch_deg: 6,
    roll_deg: 0,
    vfov_deg: 60,
  });

async function open(
  camera: string,
  size: { width: number; height: number },
  touch: boolean,
): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1, hasTouch: touch });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=dark&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  return { page, errors };
}

async function render(): Promise<PNG> {
  const { page } = await open(view(), { width: 1000, height: 560 }, false);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

/** Draws of points in one frame drawn at phone size: the halo batch is the only thing the scene draws as points. */
const pointDrawsAt = async (turn: number): Promise<number> => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 669 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __pointDraws: number };
    w.__pointDraws = 0;
    const POINTS = 0;
    for (const proto of [WebGL2RenderingContext.prototype, WebGLRenderingContext.prototype]) {
      for (const name of [
        "drawArrays",
        "drawElements",
        "drawArraysInstanced",
        "drawElementsInstanced",
      ] as const) {
        const table = proto as unknown as Record<string, (...a: number[]) => void>;
        const real = table[name]!;
        table[name] = function (this: unknown, ...a: number[]) {
          if (a[0] === POINTS) w.__pointDraws++;
          return real.apply(this, a);
        };
      }
    }
  });
  const q = `render=1&time=2026-01-15T00:00:00Z&light=dark&camera=${encodeURIComponent(view(turn))}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  // One more frame, counted alone (a still frame may draw twice while it measures, so the count is per frame drawn).
  const n = await page.evaluate(async () => {
    const w = window as unknown as { __pointDraws: number };
    w.__pointDraws = 0;
    const passes = window.__opentown!.drawPasses!();
    await window.__opentownLook!(1.6, 6);
    return w.__pointDraws / Math.max(1, window.__opentown!.drawPasses!() - passes);
  });
  await page.close();
  return n;
};

// The halo is one batch of points (one draw per frame) while a lamp is in the frame, none when the view turns away, and
// the ticket allows a rise of 2. This shows in a real browser that the glow draws at all.
test("at phone size the lit street light adds one draw, and none when it is out of the frame", async () => {
  expect(await pointDrawsAt(0)).toBe(1);
  expect(await pointDrawsAt(180)).toBe(0);
}, 180_000);

pictureTest("night-glow-dark.png", () => render());
