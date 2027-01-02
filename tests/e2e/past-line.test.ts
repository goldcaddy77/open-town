// The invented town opened as a streamed area that ends at its town line, looking east along a road that crosses the line
// and runs on into the land around the town, in light and dark. Needs a database and a browser (the pull request's check
// has both).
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
import { CROSSING, EAST_LINE, writePastLinePack, writeTownLineAreaPack } from "../support/past-line-pack";
import { isRoadGrey, type Pinhole, pictureTest, project, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let camera: string;
let cameraPinhole: Pinhole;
const pastLinePoints: { e: number; n: number; u: number }[] = [];

beforeAll(async () => {
  db = await freshDatabase("past-line");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-past-line-site-"));
  work = mkdtempSync(join(tmpdir(), "opentown-past-line-pack-"));
  writePastLinePack(join(work, "zz-past"));
  // Near streets are built only for squares of the standard 200 m, so the area asks for that size and outweighs the town's.
  writeTownLineAreaPack(join(work, "zz-whole"), "zz-qq-testville", {
    settings: { "publish.chunk_size_m": 200 },
    precedence: 200,
  });
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-past"), join(work, "zz-whole")] });
  // Standing on the road 10 m before the town line, a person's height above it, looking east along it and over the line.
  const [town] = await db.sql`SELECT origin_lon, origin_lat FROM towns LIMIT 1`;
  const originLon = Number(town!.origin_lon);
  const originLat = Number(town!.origin_lat);
  const perDegree = 111_320 * Math.cos((originLat * Math.PI) / 180);
  const local = (lon: number, lat: number) => ({
    e: (lon - originLon) * perDegree,
    n: (lat - originLat) * 111_200,
  });
  // The road's own line at the town line, between its second and third points.
  const [a, b] = [CROSSING[1]!, CROSSING[2]!];
  const lineLat = a[1]! + ((b[1]! - a[1]!) * (EAST_LINE - a[0]!)) / (b[0]! - a[0]!);
  const line = local(EAST_LINE, lineLat);
  const stand = {
    e: line.e - 10,
    n: line.n - (10 * (b[1]! - a[1]!) * 111_200) / ((b[0]! - a[0]!) * perDegree),
    u: 1.6,
  };
  cameraPinhole = { at: stand, yaw_deg: 90, pitch_deg: 0, vfov_deg: 60, width: 1000, height: 560 };
  // Points on the road's line from 15 m to 90 m past the town line (the road runs on to about 200 m).
  for (let m = 15; m <= 90; m += 5) {
    const lat = lineLat + (m / perDegree) * ((b[1]! - a[1]!) / (b[0]! - a[0]!));
    pastLinePoints.push({ e: line.e + m, n: (lat - originLat) * 111_200, u: 0 });
  }
  camera = JSON.stringify({
    position: cameraPinhole.at,
    yaw_deg: 90,
    pitch_deg: 0,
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

async function render(light: "light" | "dark", requests?: string[]): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // A near square whose street could not be built keeps its plain box: the rough strip would then show past the line.
  page.on("console", (m) => {
    if (m.text().includes("could not be built")) errors.push(m.text());
  });
  page.on("request", (r) => requests?.push(r.url()));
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
  const requests: string[] = [];
  const png = await render("light", requests);
  expect(png.width).toBeGreaterThan(0);
  // The road past the line is laid on the near street's ground, so the near squares are 200 m and their layer files are read.
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(read("testville/live.json").manifest.url));
  expect(manifest.chunk_size_m).toBe(200);
  const layerFiles = manifest.chunks.flatMap((c) => Object.values(c.layers).map((l) => l.url));
  expect(layerFiles.some((url) => requests.some((u) => u.endsWith(url)))).toBe(true);
}, 120_000);

// The road past the line must show in the picture itself: points along it, from the camera's view, are road grey.
pictureTest("past-line-road-light.png", async () => {
  const png = await render("light");
  const seen = new Set<string>();
  const wrong: unknown[] = [];
  for (const p of pastLinePoints) {
    const at = project(cameraPinhole, p);
    if (!at || at.x < 0 || at.y < 0 || at.x >= png.width || at.y >= png.height) continue;
    seen.add(`${at.x},${at.y}`);
    if (!isRoadGrey(png, at.x, at.y)) wrong.push({ e: p.e, ...at });
  }
  expect(wrong).toEqual([]);
  // Distinct pixels: the points really are spread along the road past the line, not one place.
  expect(seen.size).toBeGreaterThan(8);
  return png;
});
// A night view of a bare road and land: few distinct colours, so the scene check asks for more than 15, not 40 (not measured with the nearer camera).
pictureTest("past-line-road-dark.png", () => render("dark"), 120_000, undefined, 15);
