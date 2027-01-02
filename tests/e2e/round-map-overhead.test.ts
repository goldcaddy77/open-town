// The round map from overhead on the invented town, opened as a streamed town (squares of 200 m): a picture of the
// map's own canvas, light and dark. The whole town is drawn from the rough files, so the picture does not wait for
// the squares near the walker. Needs a database and a browser (the pull request's check has both); the streets in
// every superchunk and the same picture before and after near squares load are in `features/minimap/test/feature.test.ts`.
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";
import { writeSquaresPack } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
/** A phone held upright: the map is its 120 px disc. */
const SIZE = { width: 390, height: 669 };

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let squares = "";

beforeAll(async () => {
  db = await freshDatabase("roundoverhead");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-roundoverhead-"));
  squares = mkdtempSync(join(tmpdir(), "opentown-roundoverhead-squares-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, writeSquaresPack(squares)] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, squares]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** The map's canvas as the page holds it now. */
const canvasNow = (page: Page) =>
  page.evaluate(() => (document.getElementById("round-map") as HTMLCanvasElement).toDataURL());

async function render(light: "light" | "dark"): Promise<PNG> {
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 1 });
  try {
    const q = `exact=1&time=2026-01-15T12:00:00Z&light=${light}&camera=${encodeURIComponent(CAMERA)}`;
    await page.goto(`http://localhost:${server.port}/testville?${q}`, {
      waitUntil: "commit",
      timeout: 60_000,
    });
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 60_000,
    });
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    await page.waitForFunction(() => !document.getElementById("round-map")!.hidden, null, {
      timeout: 30_000,
    });
    // Click until the overhead view opens: a click that lands while a slow software renderer draws is lost.
    const box = (await page.locator("#round-map").boundingBox())!;
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const opened = await page
        .waitForFunction(() => document.getElementById("view-switch")!.classList.contains("map"), null, {
          timeout: 5000,
        })
        .then(
          () => true,
          () => false,
        );
      if (opened) break;
    }
    expect(await page.evaluate(() => document.getElementById("view-switch")!.classList.contains("map"))).toBe(
      true,
    );
    // The picture is taken once the canvas stops changing: the view has settled and the rough files are in.
    let last = "";
    let same = 0;
    for (let i = 0; i < 120 && same < 4; i++) {
      await page.waitForTimeout(250);
      const now = await canvasNow(page);
      same = now === last ? same + 1 : 0;
      last = now;
    }
    expect(same).toBeGreaterThanOrEqual(4);
    return PNG.sync.read(await page.locator("#round-map").screenshot());
  } finally {
    await page.close();
  }
}

pictureTest("round-map-overhead-light.png", () => render("light"), 180_000, undefined, 4);
pictureTest("round-map-overhead-dark.png", () => render("dark"), 180_000, undefined, 4);
