// Rowing in a streamed town, on the invented town: the area is opened as a streamed one (`stream_over=0`: this area has one square with anything in it), the walker
// goes to the start point the pack lists, and picks Row in the switcher. The pond's whole outline is read on that tap, the boat crosses
// the edge between two squares of it, stops at the far shore, and Leave boat puts the walker on foot there. A pond that
// will not load leaves the walker on foot with a message. Needs a database and a browser (the pull request's check has
// both); the boat against shores and an island, in squares that were not loaded, is `features/row/test/streamed-pond.test.ts`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN, writeHillPack } from "../support/hill";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** The pond's sides in metres from the town's centre: it lies across the edge (n = 200) between two squares of 200 m. */
const POND = { e: [-50, 50], n: [150, 260] } as const;
/** The start point: 10 m south of the near shore, facing the water. */
const DOCK = { e: 0, n: POND.n[0] - 10 };
/** The walker opens 15 m from it, beyond the button's 12 m, and walks up to it. */
const CAMERA = JSON.stringify({
  position: { e: DOCK.e, n: DOCK.n - 15, u: 1.6 },
  yaw_deg: 0,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
});

const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const source = (key: string) => ({
  key,
  connector: "geojson-file",
  path: `data/${key}.geojson`,
  publisher: "Testville Parks",
  license: "testville-open",
  attribution: "Testville Parks",
});

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
/** The pond's own layer file, as the release names it. */
let pondFiles: string[];

/** A layer pack on the invented town: the pond, and where the boat starts. */
function writePondPack(dir: string) {
  mkdirSync(join(dir, "data"), { recursive: true });
  const [[e0, e1], [n0, n1]] = [POND.e, POND.n];
  const ring = [lonLat(e0, n0), lonLat(e1, n0), lonLat(e1, n1), lonLat(e0, n1), lonLat(e0, n0)];
  writeFileSync(
    join(dir, "data/ponds.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { pond_no: "P1", name: "The small pond" },
          geometry: { type: "Polygon", coordinates: [ring] },
        },
      ],
    }),
  );
  const dock = lonLat(DOCK.e, DOCK.n);
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-pond",
      version: "1.0.0",
      kind: "layer",
      title: "A small pond across two squares (invented)",
      applies_to: { towns: "*" },
      settings: { "row.start_points": [{ lon: dock[0], lat: dock[1], yaw_deg: 0 }] },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("ponds")],
      attributes: [{ key: "pond.name", type: "string", label: "Pond" }],
      layers: [
        {
          key: "ponds",
          title: "Ponds",
          entity_kind: "pond",
          geometry: "polygon",
          from: "ponds",
          id: "pond_no",
          fields: { "pond.name": { from: "name" } },
          method: "recorded",
          render: { recipe: "surface", level: true, look: "water", color: "#3d6f8f" },
        },
      ],
    }),
  );
  const areaPack = join(dir, "../zz-pond-area");
  mkdirSync(areaPack, { recursive: true });
  writeFileSync(
    join(areaPack, "pack.json"),
    JSON.stringify({
      name: "zz-pond-area",
      version: "1.0.0",
      kind: "area",
      title: "The small pond (invented)",
      town_id: "zz-qq-testville",
      areas: [
        { slug: "pond", title: "Pond", select: { layer: "ponds", where: {}, buffer_m: 30 }, published: true },
      ],
    }),
  );
}

beforeAll(async () => {
  db = await freshDatabase("row_streamed");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-row-streamed-"));
  work = mkdtempSync(join(tmpdir(), "opentown-row-streamed-pack-"));
  // Streets are built for squares of 200 m; the hill pack carries that size and outweighs the town's own.
  writeHillPack(join(work, "zz-hill"), undefined, {
    settings: { "publish.chunk_size_m": 200 },
    precedence: 200,
  });
  writePondPack(join(work, "zz-pond"));
  process.env.DATABASE_URL = db.url;
  await buildSite({
    out,
    packs: [...PACKS, join(work, "zz-hill"), join(work, "zz-pond"), join(work, "zz-pond-area")],
  });
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(read("testville/live.json").manifest.url));
  pondFiles = manifest.chunks.flatMap((c) => (c.layers.ponds ? [c.layers.ponds.url.split("/").pop()!] : []));
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** Opens the streamed pond area, at rest, with the buttons drawn (no `render=1`). */
async function open(requests: string[] = []): Promise<{ page: Page; errors: string[] }> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => requests.push(r.url()));
  const q = `stream_over=0&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(CAMERA)}`;
  await page.goto(`http://localhost:${server.port}/testville/pond?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  // Really streamed: the town's tile files (.bin) are read only then. Opened whole, none of the code under test would run.
  expect(requests.some((u) => new URL(u).pathname.endsWith(".bin"))).toBe(true);
  return { page, errors };
}

/** Walks forward (north) until Row is in the switcher, which it is only within reach of the start point (Bike is listed anywhere). */
async function walkToDock(page: Page) {
  await page.keyboard.down("w");
  try {
    await page.waitForFunction(
      () => document.querySelector("#mode-menu button[data-mode=row]") !== null,
      null,
      {
        timeout: 60_000,
      },
    );
  } finally {
    await page.keyboard.up("w");
  }
  // Walking fades out after the key is let go: wait until the walker has come to rest, so a later sample of the place is the resting place.
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __restAt?: number[]; __restFrames?: number };
      const now = window.__opentownWhere!();
      const same = w.__restAt && w.__restAt[0] === now[0] && w.__restAt[1] === now[1];
      w.__restFrames = same ? (w.__restFrames ?? 0) + 1 : 0;
      w.__restAt = [now[0], now[1]];
      return w.__restFrames >= 20;
    },
    null,
    { polling: "raf", timeout: 30_000 },
  );
}

/** Picks Row in the switcher. */
async function pickRow(page: Page) {
  await page.locator("#mode-open").click();
  await page.locator("#mode-menu button[data-mode=row]").click();
}

test("Row crosses two squares of one pond and Leave boat puts the walker on foot on the far shore, with the row code fetched only on the tap", async () => {
  const requests: string[] = [];
  const { page, errors } = await open(requests);
  await walkToDock(page);
  // Nothing of the row code is fetched before the tap: its script is a file of its own, asked for by the tap.
  const scripts = () => requests.filter((u) => new URL(u).pathname.endsWith(".js")).length;
  const before = scripts();
  await pickRow(page);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  expect(scripts()).toBeGreaterThan(before);
  const where = () => page.evaluate(() => window.__opentownWhere!());
  expect((await where())[1]).toBeLessThan(200);
  // Both oars: straight north, over the edge between the squares (n = 200), to the far shore.
  await page.keyboard.down("a");
  await page.keyboard.down("d");
  try {
    await page.waitForFunction(() => window.__opentownWhere!()[1] > 200, null, { timeout: 120_000 });
    await page.waitForFunction((far) => window.__opentownWhere!()[1] > far, POND.n[1] - 3, {
      timeout: 120_000,
    });
  } finally {
    await page.keyboard.up("a");
    await page.keyboard.up("d");
  }
  // The boat stops at the shore: it never goes past the water's edge.
  expect((await where())[1]).toBeLessThan(POND.n[1]);
  await page.locator("#action").click();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 60_000 });
  const [e, n] = await where();
  // On foot on the land past the far shore, and no Row in the switcher there (it is a long way from the dock).
  expect(n).toBeGreaterThan(POND.n[1]);
  expect(n).toBeLessThan(POND.n[1] + 5);
  expect(Math.abs(e)).toBeLessThan(POND.e[1]);
  expect(await page.locator("#mode-menu button[data-mode=row]").count()).toBe(0);
  await page.close();
  expect(errors).toEqual([]);
}, 400_000);

test("a pond that cannot load leaves the walker on foot with a message, and Row works again once it can", async () => {
  const { page, errors } = await open();
  await walkToDock(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Every square's pond file is held, so none comes from what the page already has. Matched on the path, so a query on the address or a request made by a worker is held too.
  const isPond = (u: URL) => pondFiles.some((file) => u.pathname.endsWith(`/${file}`));
  await page.context().route(isPond, async (route) => {
    await held;
    await route.fulfill({ status: 500, body: "no" });
  });
  const start = await page.evaluate(() => window.__opentownWhere!());
  await pickRow(page);
  // While it loads the button says so.
  await page.waitForFunction(() => document.getElementById("action")?.textContent === "Loading pond", null, {
    timeout: 30_000,
  });
  release();
  await page.waitForFunction(
    () => document.getElementById("hint")?.textContent === "Pond did not load. Try again.",
    null,
    {
      timeout: 30_000,
    },
  );
  // Still on foot: no oars, the walker where they were, the loading button gone, and Row still in the switcher.
  expect(await page.locator("#pads").isVisible()).toBe(false);
  expect(await page.evaluate(() => window.__opentownWhere!())).toEqual(start);
  expect(await page.locator("#action").isHidden()).toBe(true);
  expect(await page.locator("#mode-open").getAttribute("aria-label")).toBe("Way of getting around: Walk");
  // Tried again with the file back, it loads and the boat is on the water.
  await page.context().unroute(isPond);
  await pickRow(page);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  await page.close();
  expect(errors).toEqual([]);
}, 300_000);
