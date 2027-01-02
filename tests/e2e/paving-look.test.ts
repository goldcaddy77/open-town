// The worn look of the invented town's street, close up at phone size, in light and in dark: stones, patches and
// cracks on the road, square slab joints on the sidewalk, and a stone curb between them. The look is shader only, so
// a program that fails to compile is a failure here too (the browser logs it, it does not throw). Needs a database
// and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** Eye height at the road's south edge looking east, down 30 degrees, at e -95: a patch and cracks fill the near road. */
const CAMERA = JSON.stringify({
  position: { e: -95, n: -2.5, u: 1.6 },
  yaw_deg: 90,
  pitch_deg: -30,
  roll_deg: 0,
  vfov_deg: 60,
});

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("paving");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-paving-"));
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

async function render(light: "light" | "dark"): Promise<PNG> {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || /WebGLProgram|shader error/i.test(m.text())) problems.push(m.text());
  });
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(CAMERA)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(problems).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

pictureTest("paving-close-light.png", () => render("light"));
pictureTest("paving-close-dark.png", () => render("dark"));
