// The invented town opened as a streamed area that ends at its town line, looking east along a road that crosses the line
// and runs on into the land around the town, in light and dark. Needs a database and a browser (the pull request's check
// has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { CROSSING, writePastLinePack, writeTownLineAreaPack } from "../support/past-line-pack";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let camera: string;

beforeAll(async () => {
  db = await freshDatabase("past-line");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-past-line-site-"));
  work = mkdtempSync(join(tmpdir(), "opentown-past-line-pack-"));
  writePastLinePack(join(work, "zz-past"));
  writeTownLineAreaPack(join(work, "zz-whole"), "zz-qq-testville");
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-past"), join(work, "zz-whole")] });
  // Standing on the road 60 m in from its west end, a person's height above it, looking east along it.
  const [town] = await db.sql`SELECT origin_lon, origin_lat FROM towns LIMIT 1`;
  const perDegree = 111_320 * Math.cos((Number(town!.origin_lat) * Math.PI) / 180);
  camera = JSON.stringify({
    position: {
      e: (CROSSING[0]![0]! - Number(town!.origin_lon)) * perDegree + 60,
      n: (CROSSING[0]![1]! - Number(town!.origin_lat)) * 111_200,
      u: 1.6,
    },
    yaw_deg: 90,
    pitch_deg: 2,
    roll_deg: 0,
    vfov_deg: 60,
  });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

async function render(light: "light" | "dark"): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&stream_over=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${server.port}/testville/whole?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

// What a picture cannot say: the area reads a road kind past the town line without an error, and draws a scene.
test("the whole-town area opens with roads past the town line and no page error", async () => {
  const png = await render("light");
  expect(png.width).toBeGreaterThan(0);
}, 120_000);

pictureTest("past-line-road-light.png", () => render("light"));
// A night view of a bare road and land: about 25 distinct colours, so the scene check asks for more than 15, not 40.
pictureTest("past-line-road-dark.png", () => render("dark"), 120_000, undefined, 15);
