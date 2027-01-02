// The view report on the invented town in a real browser: the camera comes back as it was put, the link
// opens the same view, and a snapshot is a real picture of the canvas. Needs a database and a browser
// (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraSpec, ViewReport } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { meanDiff, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const SPEC = CameraSpec.parse(JSON.parse(CAMERA));

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("view_report");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-view-"));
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

async function open(url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  await page.goto(url);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  return page;
}

const report = async (page: Page) =>
  ViewReport.parse(await page.evaluate(() => JSON.parse(JSON.stringify(window.__opentown!.report!()))));

function expectPlace(r: ViewReport) {
  expect(Math.abs(r.place.east_m - SPEC.position.e)).toBeLessThan(0.01);
  expect(Math.abs(r.place.north_m - SPEC.position.n)).toBeLessThan(0.01);
  expect(Math.abs(r.place.eye_above_ground_m - SPEC.position.u)).toBeLessThan(0.01);
  expect(Math.abs(r.place.heading_deg - SPEC.yaw_deg)).toBeLessThan(0.1);
  expect(Math.abs(r.place.pitch_deg - SPEC.pitch_deg)).toBeLessThan(0.1);
}

test("the report gives the camera back, and its link opens the same view", async () => {
  const page = await open(`http://localhost:${server.port}/testville?camera=${encodeURIComponent(CAMERA)}`);
  const r = await report(page);
  expectPlace(r);
  expect(r.lens.mode).toBe("street");
  expect(r.things.length).toBeGreaterThan(0);
  const again = await open(r.link);
  expectPlace(await report(again));
}, 180_000);

test("a snapshot is not blank and matches the canvas", async () => {
  const page = await open(`http://localhost:${server.port}/testville?camera=${encodeURIComponent(CAMERA)}`);
  const base64 = await page.evaluate(async () => {
    const blob = await window.__opentown!.snapshot!();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  });
  const snap = PNG.sync.read(Buffer.from(base64, "base64"));
  // The screenshot is the composited page: take the overlay chrome away so only the canvas is left.
  await page.addStyleTag({
    content: ".bar, #hint, #stick, #view-switch, #round-map { display: none !important; }",
  });
  const shot = PNG.sync.read(await page.locator("#scene").screenshot());
  // Not one flat colour.
  const seen = new Set<number>();
  for (let i = 0; i < snap.data.length; i += 4 * 97)
    seen.add((snap.data[i]! << 16) | (snap.data[i + 1]! << 8) | snap.data[i + 2]!);
  expect(seen.size).toBeGreaterThan(20);
  expect(meanDiff(snap, shot)).toBeLessThan(3);
}, 180_000);
