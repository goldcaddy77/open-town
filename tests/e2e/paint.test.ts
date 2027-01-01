// Paint on the invented street: a yellow center line, white lane dashes, a bike lane edge and a red bus lane, on the
// road as it crowns and climbs the invented hill, from walking height and from above. Needs a database and a browser
// (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { writeHillPack } from "../support/hill";
import { writePaintPack } from "../support/paint";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const camera = (e: number, n: number, u: number, pitch: number) =>
  JSON.stringify({ position: { e, n, u }, yaw_deg: 90, pitch_deg: pitch, roll_deg: 0, vfov_deg: 60 });
/** Walking height on the road's south side looking east, and from 60 m up looking down. */
const WALK = camera(-145, -1, 1.6, 2);
const ABOVE = camera(-80, 0, 1.6, -80);
const UP = { u: 60, pitch: -80 };

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

// buildSite plus the Chromium launch share 360 s: the site build now bundles the heavier streaming viewer (CAD-3395).
beforeAll(async () => {
  db = await freshDatabase("paint");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-paint-"));
  work = mkdtempSync(join(tmpdir(), "opentown-paint-pack-"));
  writeHillPack(join(work, "zz-hill"));
  writePaintPack(join(work, "zz-paint"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-hill"), join(work, "zz-paint")] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 360_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** Renders a camera; from above, the camera is lifted to `u` metres after the page is ready (walk mode keeps eye height). */
async function render(cam: string, lift?: { u: number; pitch: number }): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(cam)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  if (lift) await page.evaluate(([h, p]) => window.__opentownLook!(h!, p!), [lift.u, lift.pitch]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

pictureTest("paint-walking.png", () => render(WALK));
pictureTest("paint-above.png", () => render(ABOVE, UP));

// Paint lies 3 cm above the road and is pulled toward the camera in depth. Stepping the camera a hand's width
// along the road, the yellow centre line must stay yellow where it was, not turn to asphalt, in every step.
const isYellow = (png: PNG, x: number, y: number) => {
  const i = (png.width * y + x) * 4;
  return png.data[i]! > 170 && png.data[i + 1]! > 140 && png.data[i + 2]! < 110;
};
/** Rows of yellow below the horizon, each with the span of columns the yellow covers. */
function yellowRows(png: PNG): Map<number, [number, number]> {
  const rows = new Map<number, [number, number]>();
  for (let y = png.height / 2; y < png.height; y++)
    for (let x = 0; x < png.width; x++)
      if (isYellow(png, x, y)) {
        const r = rows.get(y);
        if (r) r[1] = x;
        else rows.set(y, [x, x]);
      }
  return rows;
}
/** How many of `rows` still hold a yellow pixel inside their own column span (a little wider), one count per row. */
function stillYellow(png: PNG, rows: Map<number, [number, number]>): number {
  let kept = 0;
  for (const [y, [lo, hi]] of rows)
    for (let x = Math.max(0, lo - 15); x <= Math.min(png.width - 1, hi + 15); x++)
      if (isYellow(png, x, y)) {
        kept++;
        break;
      }
  return kept;
}
test("paint does not flicker when the camera moves a little", async () => {
  const cameras = [WALK, ...[0.1, 0.2, 0.3].map((d) => camera(-145 + d, -1, 1.6, 2))];
  // Two software-GL pages at a time: four at once starve each other and a page can miss its 60 s ready wait.
  const frames = [
    ...(await Promise.all(cameras.slice(0, 2).map((c) => render(c)))),
    ...(await Promise.all(cameras.slice(2).map((c) => render(c)))),
  ];
  const [first, ...rest] = frames as [PNG, ...PNG[]];
  const rows = yellowRows(first);
  expect(rows.size).toBeGreaterThan(20);
  // The same frame with no paint in it keeps no yellow rows: the count really tells paint from road, kerb and wall.
  const blank = new PNG({ width: first.width, height: first.height });
  expect(stillYellow(blank, rows)).toBe(0);
  for (const f of rest) expect(stillYellow(f, rows)).toBeGreaterThan(rows.size * 0.8);
}, 360_000);
