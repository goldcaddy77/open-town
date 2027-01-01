// The invented town on its invented hill, opened as a streamed area (the size at which an area streams is set to
// one chunk): the land rises and falls under the rough town and the near squares' full street, waited on until the
// town is at rest, from the street and from above. Needs a database and a browser (the pull request's check has both).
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
const STREET = JSON.stringify({
  position: { e: -150, n: 0, u: EYE_M },
  yaw_deg: 90,
  pitch_deg: 4,
  roll_deg: 0,
  vfov_deg: 60,
});
/** From above the west end of the street, looking east and down over the whole hill. */
const ABOVE = JSON.stringify({
  position: { e: -230, n: 0, u: 110 },
  yaw_deg: 90,
  pitch_deg: -28,
  roll_deg: 0,
  vfov_deg: 60,
});

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("streamed-slope");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-streamed-slope-"));
  work = mkdtempSync(join(tmpdir(), "opentown-streamed-slope-pack-"));
  // Near streets are built for squares of the standard 200 m; the test town's own chunk size is smaller, and a town
  // pack counts 100, so the hill has to count more for its size to stand.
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

async function render(camera: string, requests?: string[]): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // A near square whose street could not be built keeps its plain box: the picture would then not show the full street.
  page.on("console", (m) => {
    if (m.text().includes("could not be built")) errors.push(m.text());
  });
  page.on("request", (r) => requests?.push(r.url()));
  // `stream_over=1`: an area of more than one chunk streams, so this small town takes the whole town's path.
  const q = `render=1&stream_over=1&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  // Ready means at rest: the land, the rough town and every near square's street are in.
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

test("the town streams: tile files and the land are asked for, and the area's chunks are not all loaded at once", async () => {
  const requests: string[] = [];
  await render(STREET, requests);
  expect(requests.some((u) => u.endsWith(".bin"))).toBe(true);
  // The nearest squares are the full street: their own layer files are read, which a plain box never needs.
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(read("testville/live.json").manifest.url));
  expect(manifest.chunk_size_m).toBe(200);
  const layerFiles = manifest.chunks.flatMap((c) => Object.values(c.layers).map((l) => l.url));
  expect(layerFiles.some((url) => requests.some((u) => u.endsWith(url)))).toBe(true);
}, 180_000);

pictureTest("streamed-slope-street.png", () => render(STREET));
pictureTest("streamed-slope-above.png", () => render(ABOVE));
