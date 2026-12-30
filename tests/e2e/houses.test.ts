// Two invented houses of different shape, built from plans by the house compiler, stand on the invented town:
// each in its near and its far version, side by side, with the town's own houses (today's drawing) behind,
// in daylight and at night.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
// Standing 75 m west of the row, looking east at it, with the town's houses beyond.
const CAMERA = JSON.stringify({
  position: { e: -265, n: 30, u: 1.6 },
  yaw_deg: 90,
  pitch_deg: 3,
  roll_deg: 0,
  vfov_deg: 50,
});

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("houses");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-houses-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

async function open(light: "light" | "dark"): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 500 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  const warnings: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (
      (m.type() === "warning" || m.type() === "error") &&
      /^THREE\..*(deprecat|removed|renamed|no longer)/i.test(m.text())
    )
      warnings.push(m.text());
  });
  const q = `render=1&time=2026-01-15T00:00:00Z&showcase=1&light=${light}&camera=${encodeURIComponent(CAMERA)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  // No three.js deprecation or removal warning while the page loaded and drew.
  expect(warnings).toEqual([]);
  return page;
}

async function render(light: "light" | "dark"): Promise<PNG> {
  const page = await open(light);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

test("the built site carries both houses, four versions each", () => {
  const list = JSON.parse(readFileSync(join(out, "showcase/index.json"), "utf8")) as { houses: string[] };
  expect(list.houses).toEqual(["cottage", "ell"]);
  for (const h of list.houses) {
    const m = JSON.parse(readFileSync(join(out, `showcase/${h}.manifest.json`), "utf8"));
    expect(m.tiers.map((t: { tier: string }) => t.tier)).toEqual(["near", "middle", "far", "farthest"]);
    expect(m.tiers[0].triangles).toBeLessThan(20_000);
    expect(m.tiers[2].triangles).toBeLessThan(600);
  }
}, 60_000);

test("each house stands in its near and its far version, side by side", async () => {
  const page = await open("light");
  expect(await page.evaluate(() => window.__opentownShowcase!())).toEqual([0, 2, 0, 2]);
  await page.close();
}, 60_000);

pictureTest("houses-light.png", () => render("light"));
pictureTest("houses-dark.png", () => render("dark"));
