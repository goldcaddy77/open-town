// A lake over four 200 m squares with an island, in the invented town opened as a streamed area: from the shore, in a
// square that does not hold the lake's middle, the water runs from the walker's feet to the far shore and the island is
// land. Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN, writeHillPack } from "../support/hill";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** The lake's middle in metres from the town's centre: just inside the square that starts at 0 east and 200 north. */
const LAKE = { e: 5, n: 205, r: 60, islandR: 8 };
/** Where the walker stands: 3 m short of the west shore, in the square west of the lake's middle. */
const SHORE = { e: LAKE.e - LAKE.r - 3, n: LAKE.n };
/** Eye height above the ground after the page opens, metres, and the pitch, degrees: water from the feet to the far shore. */
const LIFT: [number, number] = [6, -4];

const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const round = (cx: number, cy: number, r: number) =>
  Array.from({ length: 33 }, (_, k) =>
    lonLat(
      cx + r * Math.cos((2 * Math.PI * (k % 32)) / 32),
      cy + r * Math.sin((2 * Math.PI * (k % 32)) / 32),
    ),
  );
const geojson = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

/** The lake with its island, and a patch of town round it that the area covers. */
function writeLakePack(dir: string) {
  mkdirSync(join(dir, "data"), { recursive: true });
  const feature = (props: object, coordinates: unknown) => ({
    type: "Feature",
    properties: props,
    geometry: { type: "Polygon", coordinates },
  });
  writeFileSync(
    join(dir, "data/lakes.geojson"),
    geojson([
      feature({ lake_no: "L1" }, [round(LAKE.e, LAKE.n, LAKE.r), round(LAKE.e, LAKE.n, LAKE.islandR)]),
    ]),
  );
  const box = (w: number, s: number, e: number, n: number) => [
    [lonLat(w, s), lonLat(e, s), lonLat(e, n), lonLat(w, n), lonLat(w, s)],
  ];
  writeFileSync(
    join(dir, "data/patch.geojson"),
    geojson([feature({ patch_no: "A1" }, box(-260, 100, 260, 320))]),
  );
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Parks",
    license: "testville-open",
    attribution: "Testville Parks",
  });
  const layer = (key: string, kind: string, id: string, render?: object) => ({
    key,
    title: key,
    entity_kind: kind,
    geometry: "polygon",
    from: key,
    id,
    fields: {},
    method: "recorded",
    ...(render ? { render } : {}),
  });
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-lake",
      version: "1.0.0",
      kind: "layer",
      title: "A lake with an island (invented)",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("lakes"), source("patch")],
      attributes: [],
      layers: [
        layer("lakes", "pond", "lake_no", {
          recipe: "surface",
          level: true,
          look: "water",
          color: "#3d6f8f",
        }),
        layer("patch", "patch", "patch_no"),
      ],
    }),
  );
  const area = join(dir, "../zz-lake-area");
  mkdirSync(area, { recursive: true });
  writeFileSync(
    join(area, "pack.json"),
    JSON.stringify({
      name: "zz-lake-area",
      version: "1.0.0",
      kind: "area",
      title: "The lake (invented)",
      town_id: "zz-qq-testville",
      areas: [
        { slug: "lake", title: "Lake", select: { layer: "patch", where: {}, buffer_m: 0 }, published: true },
      ],
    }),
  );
}

beforeAll(async () => {
  db = await freshDatabase("streamed-lake");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-streamed-lake-"));
  work = mkdtempSync(join(tmpdir(), "opentown-streamed-lake-pack-"));
  // Flat land, and squares of the standard 200 m (the town pack counts 100, so the hill pack's setting must count more).
  writeHillPack(join(work, "zz-hill"), () => 20, {
    settings: { "publish.chunk_size_m": 200 },
    precedence: 200,
  });
  writeLakePack(join(work, "zz-lake"));
  process.env.DATABASE_URL = db.url;
  await buildSite({
    out,
    packs: [...PACKS, join(work, "zz-hill"), join(work, "zz-lake"), join(work, "zz-lake-area")],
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

const read = (p: string) => JSON.parse(readFileSync(join(out, "data", p), "utf8"));

test("the release files the lake, whole and at one level, in each of the four squares it lies in", () => {
  const m = ReleaseManifest.parse(read(read("testville/live.json").manifest.url));
  expect(m.chunk_size_m).toBe(200);
  const filed = m.chunks.flatMap((c) => {
    const ref = c.layers.lakes;
    return ref ? [{ id: c.id, features: (read(ref.url) as Chunk).features }] : [];
  });
  // A square an earlier area already holds is named `cell@slug` for this area's own files.
  expect(filed.map((f) => f.id.split("@")[0]).sort()).toEqual(["-1_0", "-1_1", "0_0", "0_1"]);
  const levels = filed.map((f) => f.features[0]!.properties["water.level_m"]);
  expect(typeof levels[0]).toBe("number");
  expect(new Set(levels).size).toBe(1);
  for (const f of filed) expect(f.features).toHaveLength(1);
});

type Kind = "water" | "land" | "other";
/** What a pixel is: the lake's water is blue over green, the lawn green over blue. */
const kindOf = (png: PNG, x: number, y: number): Kind => {
  const i = (y * png.width + x) * 4;
  const [g, b] = [png.data[i + 1]!, png.data[i + 2]!];
  return b > g + 4 ? "water" : g > b + 4 ? "land" : "other";
};

test("from the shore in a square that does not hold the lake's middle the water runs to the far shore, and the island is land", async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.text().includes("could not be built")) errors.push(m.text());
  });
  const camera = JSON.stringify({
    position: { e: SHORE.e, n: SHORE.n, u: 1.6 },
    yaw_deg: 90,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  });
  await page.goto(
    `http://localhost:${server.port}/testville/lake?render=1&stream_over=1&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(camera)}`,
  );
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  await page.evaluate(([u, p]) => window.__opentownLook!(u!, p!), LIFT);
  const png = PNG.sync.read(await page.locator("#scene").screenshot());
  await page.close();
  expect(errors).toEqual([]);
  // The middle column, from the feet up: runs of one kind, short flecks of ripple glint dropped.
  const runs: { kind: Kind; rows: number }[] = [];
  for (let y = png.height - 1, x = Math.floor(png.width / 2); y >= 0; y--) {
    const kind = kindOf(png, x, y);
    const last = runs[runs.length - 1];
    if (last?.kind === kind) last.rows++;
    else runs.push({ kind, rows: 1 });
  }
  const solid = runs.filter((r) => r.rows >= 3);
  const [feet, island, between, far] = solid;
  // Water from the feet, then the island's land, then water again, then the far shore.
  expect(feet).toMatchObject({ kind: "water" });
  expect(feet!.rows).toBeGreaterThan(100);
  expect(island).toMatchObject({ kind: "land" });
  expect(between).toMatchObject({ kind: "water" });
  expect(far).toMatchObject({ kind: "land" });
}, 240_000);

/** Opens the lake on foot at the shore, facing `yawDeg`, walks forward for five seconds and says where the walker ended. */
async function walkAtShore(yawDeg: number): Promise<[number, number]> {
  const page = await browser.newPage({ viewport: { width: 600, height: 400 }, deviceScaleFactor: 1 });
  const camera = JSON.stringify({
    position: { e: SHORE.e, n: SHORE.n, u: 1.6 },
    yaw_deg: yawDeg,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  });
  await page.goto(
    `http://localhost:${server.port}/testville/lake?stream_over=0&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(camera)}`,
  );
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  await page.keyboard.down("w");
  await page.waitForTimeout(5000);
  await page.keyboard.up("w");
  const where = await page.evaluate(() => window.__opentownWhere!());
  await page.close();
  return where;
}

/** How far a point is beyond the lake's shore, metres (negative: on the water). */
const beyondShore = ([e, n]: [number, number]) => Math.hypot(e - LAKE.e, n - LAKE.n) - LAKE.r;

test("walking straight at the water for five seconds ends at the edge on land, and walking slantwise follows the shore", async () => {
  const head = await walkAtShore(90);
  expect(beyondShore(head)).toBeGreaterThan(-0.5);
  expect(beyondShore(head)).toBeLessThan(2);
  const slant = await walkAtShore(40);
  expect(beyondShore(slant)).toBeGreaterThan(-0.5);
  expect(beyondShore(slant)).toBeLessThan(2);
  // It slid north along the shore rather than standing where it met the water.
  expect(slant[1] - SHORE.n).toBeGreaterThan(2);
}, 240_000);
