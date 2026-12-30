// The invented town on its invented hill: a pack with a height grid, published as ground, drawn as land that
// rises and falls with the street and the houses standing on it, in daylight and at night. Needs a database and a
// browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { writeHillPack } from "../support/hill";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** Eye height above the ground, and where the camera stands: at the west end of the street, looking east up the slope. */
const EYE_M = 1.6;
const CAMERA = JSON.stringify({
  position: { e: -150, n: 0, u: EYE_M },
  yaw_deg: 90,
  pitch_deg: 4,
  roll_deg: 0,
  vfov_deg: 60,
});

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("hill");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-hill-"));
  work = mkdtempSync(join(tmpdir(), "opentown-hill-pack-"));
  writeHillPack(join(work, "zz-hill"));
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

async function render(light: "light" | "dark"): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(CAMERA)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

test("the release carries the hill's ground, a small file beside each chunk", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(out, "data", p), "utf8"));
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const m = ReleaseManifest.parse(read(live.manifest.url));
  expect(m.ground).toEqual({ cell_m: 2, estimated: false, source: "hill-scan" });
  const withGround = m.chunks.filter((c) => c.ground);
  expect(withGround.length).toBeGreaterThanOrEqual(m.areas[0]!.chunks.length);
  for (const c of withGround) expect(c.ground!.bytes).toBeLessThan(40_000);
}, 60_000);

pictureTest("hill-light.png", () => render("light"));
pictureTest("hill-dark.png", () => render("dark"));
