// No hairline lets the sky through the lawns at a phone's sharpness. The invented hill town is opened as a streamed
// area with a flat bright magenta sky, on a canvas as many pixels across as a phone's screen (3 to each point of a
// 390-point width), and every pixel below the horizon is looked at: the ground has no gap to show the sky through.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { writeHillPack } from "../support/hill";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** A phone's screen in pixels: 390 points wide at 3 pixels to a point. The page draws at one pixel to a pixel in a test. */
const PHONE_PX = { width: 1170, height: 1000 };
/** Eye height above the ground; the camera looks level, so the horizon is the middle row of the picture. */
const EYE_M = 1.6;
// The three ways look uphill (east, north and between): the land rises that way, so its far edge stands above the
// horizon. Looking downhill, the end of the land lies below the horizon and shows the sky, which is no crack.
const VIEWS = [90, 0, 45].map((yaw) =>
  JSON.stringify({
    position: { e: -120, n: 0, u: EYE_M },
    yaw_deg: yaw,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  }),
);
/** Rows below the horizon before the look starts: the horizon's own antialiased edge, and the far end of the invented land (one row, 4 below, looking north), are not the ground. */
const HORIZON_MARGIN_PX = 6;

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("ground-cracks");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-ground-cracks-"));
  work = mkdtempSync(join(tmpdir(), "opentown-ground-cracks-pack-"));
  writeHillPack(join(work, "zz-hill"), undefined, {
    settings: { "publish.chunk_size_m": 200 },
    precedence: 200,
  });
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-hill")] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** Whether a pixel is the sky's magenta: red and blue high, green low. */
const isMagenta = (png: PNG, x: number, y: number) => {
  const i = (y * png.width + x) * 4;
  return png.data[i]! > 180 && png.data[i + 2]! > 180 && png.data[i + 1]! < 90;
};

/** The share of the rows from `from` up to `to` that is magenta. */
function magentaShare(png: PNG, from: number, to: number): number {
  let n = 0;
  for (let y = from; y < to; y++) for (let x = 0; x < png.width; x++) if (isMagenta(png, x, y)) n++;
  return n / ((to - from) * png.width);
}

/** The pixels below the horizon that are the sky's magenta. */
function magentaBelowHorizon(png: PNG): { x: number; y: number }[] {
  const found: { x: number; y: number }[] = [];
  for (let y = Math.floor(png.height / 2) + HORIZON_MARGIN_PX; y < png.height; y++)
    for (let x = 0; x < png.width; x++) if (isMagenta(png, x, y)) found.push({ x, y });
  return found;
}

test("no magenta sky shows below the horizon on the lawns, at a phone's sharpness, from three ways round", async () => {
  const errors: string[] = [];
  const seen: { view: number; count: number; first: { x: number; y: number }[] }[] = [];
  for (const [view, camera] of VIEWS.entries()) {
    const page = await browser.newPage({ viewport: PHONE_PX, deviceScaleFactor: 1 });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.text().includes("could not be built")) errors.push(m.text());
    });
    const q = `render=1&stream_over=1&sky_color=ff00ff&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(camera)}`;
    await page.goto(`http://localhost:${server.port}/testville?${q}`);
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 120_000,
    });
    expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
    const png = PNG.sync.read(await page.locator("#scene").screenshot());
    // The sky really is magenta above the horizon: the look below it is of a picture that can show the sky. A house
    // or a tree can stand in any one pixel, so the top quarter of the picture is looked at as a whole.
    const share = magentaShare(png, 0, Math.floor(png.height / 4));
    expect({ view, skyIsMagenta: share > 0.3 }).toEqual({ view, skyIsMagenta: true });
    const bad = magentaBelowHorizon(png);
    seen.push({ view, count: bad.length, first: bad.slice(0, 5) });
    await page.close();
  }
  expect(errors).toEqual([]);
  expect(seen.filter((s) => s.count > 0)).toEqual([]);
}, 300_000);
