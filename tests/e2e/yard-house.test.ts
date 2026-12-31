// An invented house nobody has photographed, given back its deck with stairs and a door, two dormers, a chimney
// inside the roof and two solar panels, behind a chain link fence: seen from behind in daylight and at night.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
  join(ROOT, "tests/fixtures/extra-packs/zz-yard-parts"),
  join(ROOT, "tests/fixtures/extra-packs/zz-yard-fence"),
];
/** The middle of the invented building TV-100's outline. Its front faces south, so its back faces north. */
const HOUSE: [number, number] = [174.77882865, -41.29028955];
/** How far north of the house the camera stands (the fence's back run is 14 m in front of it, inside the area's 30 m buffer so it is not clipped away), metres, and its eye height. */
const STANDOFF_M = 24;
const EYE_M = 1.6;

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let camera = "";

beforeAll(async () => {
  db = await freshDatabase("yard_house");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-yard-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
  const m = ReleaseManifest.parse(read(`data/${read("data/testville/live.json").manifest.url}`));
  const [e, n] = projector(m.frame.origin).toLocal(HOUSE[0], HOUSE[1], 0);
  camera = JSON.stringify({
    position: { e, n: n + STANDOFF_M, u: EYE_M },
    yaw_deg: 180,
    pitch_deg: 4,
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
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

async function render(light: "light" | "dark"): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(camera)}`;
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

test("the release keeps the house's estimated windows and carries its added parts", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(out, "data", p), "utf8"));
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const m = ReleaseManifest.parse(read(live.manifest.url));
  const features = m.chunks
    .flatMap((c) => Object.values(c.layers))
    .flatMap((l) => (read(l.url) as { features: { properties: Record<string, unknown> }[] }).features);
  const houses = features.map((f) => JSON.stringify(f.properties.house ?? null));
  // The one house that carries every added part still has its windows and the door onto its deck.
  const mine = houses.filter((h) => h.includes('"kind":"deck"') && h.includes('"kind":"solar"'));
  expect(mine).toHaveLength(1);
  for (const kind of ["deck", "dormer", "chimney", "solar", "window"])
    expect(mine[0]).toContain(`"kind":"${kind}"`);
  expect(mine[0]).toContain("deck1.door");
}, 60_000);

pictureTest("yard-house-light.png", () => render("light"));
pictureTest("yard-house-dark.png", () => render("dark"));
