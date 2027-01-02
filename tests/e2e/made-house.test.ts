// A house made from data (the invented two family house) published as a finished model on the invented town, and
// seen close up in daylight and at night: every part and finish of its plan on screen, drawn by the page's one way
// of drawing a real house. Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { writeHillPack } from "../support/hill";
import { pictureTest, steadyIds } from "../support/picture";
import { tapHouse, writeSquaresPack } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
const HOUSES = join(ROOT, "tests/fixtures/houses");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** A corner of an invented building's outline: the house stands here, its front facing east. */
const CORNER: [number, number] = [174.7795638, -41.2906608];
const FRONT_BEARING = 90;
/** How far in front of the house the camera stands, metres. The walk mode holds the camera at eye height, so the
 * drive is long and gentle enough to be seen down from there: the eye clears the drive's street end by more than the
 * drive's own slope (1.6 / (20.7 - 14.5) is steeper than 2.4 / 10). */
const STANDOFF_M = 20.7;
const EYE_M = 1.6;

let db: TestDb;
/**
 * The same town in squares of 200 m and with ground heights, as a real town has: it opens streamed, where the invented
 * town's own 120 m opens whole. Its ground is level, so the house looks the same in both.
 */
let squaresDb: TestDb;
let squaresOut: string;
let squaresServer: ReturnType<typeof serve>;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let camera = "";

beforeAll(async () => {
  db = await freshDatabase("made_house");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-made-"));
  work = mkdtempSync(join(tmpdir(), "opentown-made-pack-"));
  const pack = join(work, "zz-made");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), pack, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  const load = (f: string) => JSON.parse(readFileSync(join(HOUSES, f), "utf8"));
  const claim = (key: string, value: unknown) => ({
    entity: { kind: "building", stable_key: "TV-115" },
    key,
    value,
    method: "derived",
  });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-made",
      title: "A made house (invented)",
      entities: [],
      claims: [
        claim("house.plan", load("plan-duplex.json")),
        claim("house.description", {
          v: 1,
          at: CORNER,
          front_bearing_deg: FRONT_BEARING,
          approved: true,
          description: load("desc-duplex.json"),
        }),
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, pack] });
  squaresDb = await freshDatabase("made_house_squares");
  await steadyIds(squaresDb.sql);
  squaresOut = mkdtempSync(join(tmpdir(), "opentown-made-squares-"));
  process.env.DATABASE_URL = squaresDb.url;
  writeHillPack(join(work, "zz-hill"), () => 0);
  await buildSite({
    out: squaresOut,
    packs: [...PACKS, join(work, "zz-hill"), pack, writeSquaresPack(join(work, "zz-squares"))],
  });
  // Where the camera stands: STANDOFF_M in front of the house's origin, looking back at it.
  const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
  const m = ReleaseManifest.parse(read(`data/${read("data/testville/live.json").manifest.url}`));
  const P = projector(m.frame.origin);
  const [e, n] = P.toLocal(CORNER[0], CORNER[1], 0);
  const b = (FRONT_BEARING * Math.PI) / 180;
  camera = JSON.stringify({
    position: { e: e + Math.sin(b) * STANDOFF_M, n: n + Math.cos(b) * STANDOFF_M, u: EYE_M },
    yaw_deg: FRONT_BEARING + 180,
    pitch_deg: 3,
    roll_deg: 0,
    vfov_deg: 60,
  });
  server = serve(out, 0);
  squaresServer = serve(squaresOut, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  squaresServer?.stop(true);
  await db?.drop();
  await squaresDb?.drop();
  for (const d of [out, squaresOut, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

async function render(light: "light" | "dark", from = server): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(camera)}`;
  await page.goto(`http://localhost:${from.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

/** Every thing a built site publishes. */
function published(site: string): Chunk["features"] {
  const read = (p: string) => JSON.parse(readFileSync(join(site, "data", p), "utf8"));
  const m = ReleaseManifest.parse(read(read("testville/live.json").manifest.url));
  return m.chunks.flatMap((c) => Object.values(c.layers)).flatMap((l) => (read(l.url) as Chunk).features);
}

/** The one finished house a built site publishes: its id and its model file. */
function madeHouse(site: string): { id: string; mesh: string } {
  const p = published(site).find((f) => f.properties["house.model"])!.properties;
  return { id: p._id, mesh: (p["house.model"] as { mesh: { url: string } }).mesh.url };
}

test("the release carries the made house as a finished model, and neither its plan nor its description", () => {
  const features = published(out);
  const made = features.filter((f) => f.properties["house.model"]);
  expect(made).toHaveLength(1);
  expect(JSON.stringify(features)).not.toContain("house.plan");
  expect(JSON.stringify(features)).not.toContain("house.description");
  const patterns = Object.values(
    (made[0]!.properties["house.model"] as { finishes: Record<string, { pattern: string }> }).finishes,
  ).map((f) => f.pattern);
  for (const p of ["clapboard", "shake", "shingle", "louver", "fieldstone", "block", "paver", "asphalt"])
    expect(patterns).toContain(p);
}, 60_000);

test("in a streamed town the finished house with the sunken garage stands on the street, and a tap opens its card", async () => {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const [errors, asked]: [string[], string[]] = [[], []];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await page.goto(
    `http://localhost:${squaresServer.port}/testville?light=light&camera=${encodeURIComponent(camera)}`,
  );
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 90_000,
  });
  // Streamed: tile files are asked for, and the house's model file by the square that draws it.
  const mesh = madeHouse(squaresOut).mesh;
  for (let k = 0; k < 150 && !asked.some((p) => p.endsWith(mesh)); k++) await page.waitForTimeout(200);
  expect(asked.some((p) => p.endsWith(mesh))).toBe(true);
  expect(asked.some((p) => p.endsWith(".bin") && !p.endsWith(mesh))).toBe(true);
  await tapHouse(page, { x: 500, y: 250 });
  // The card is this house's, not a neighbour's, and gives its address.
  expect(new URL(page.url()).searchParams.get("thing")).toBe(madeHouse(squaresOut).id);
  expect(await page.locator("#inspect").innerText()).toContain("8 Orchard Way");
  expect(errors).toEqual([]);
  await page.close();
}, 150_000);

pictureTest("made-house-light.png", () => render("light"));
pictureTest("made-house-dark.png", () => render("dark"));
// The same house, garage and drive, drawn by a streamed town.
pictureTest("made-house-streamed-light.png", () => render("light", squaresServer));
pictureTest("made-house-streamed-dark.png", () => render("dark", squaresServer));
