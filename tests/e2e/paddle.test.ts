// Paddling on the invented town: the walker goes to the start point the pack lists and picks Paddle in the switcher, is in a canoe
// (or, after a tap on the picture, a kayak), paddles, turns, stops at the far shore and gets out on foot. The same by
// touch on a phone-sized screen, held on the pads. The switcher lists Paddle only near the start point. Needs a database and a
// browser (the pull request's check has both). The boats' movement, shore and swap are in `features/paddle/test`.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Browser, chromium, type Locator, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN, writeHillPack } from "../support/hill";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys")];
/** The invented town's own pack: its list of features gets `paddle` in a copy, so the town's files are not touched. */
const TOWN_PACK = join(ROOT, "tests/fixtures/packs/zz-testville");
/** The pond's sides in metres from the town's centre: a small one, so a boat crosses it in a short time, clear of every street and house. */
const POND = { e: [-90, -50], n: [60, 80] } as const;
/** The start point: 10 m south of the near shore, facing the water. */
const DOCK = { e: (POND.e[0] + POND.e[1]) / 2, n: POND.n[0] - 10 };
const camera = (n: number) =>
  JSON.stringify({
    position: { e: DOCK.e, n, u: 1.6 },
    yaw_deg: 0,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  });

const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
/** Every page opened by a test, closed after it even when it failed, so a slow failure never starves the next page. */
const opened: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const c of opened.splice(0)) await c.close().catch(() => {});
});

/** A layer pack on the invented town: the pond, and where a boat starts. */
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
      title: "A small pond (invented)",
      applies_to: { towns: "*" },
      settings: { "paddle.start_points": [{ lon: dock[0], lat: dock[1], yaw_deg: 0 }] },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [
        {
          key: "ponds",
          connector: "geojson-file",
          path: "data/ponds.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
      ],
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
  db = await freshDatabase("paddle");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-paddle-"));
  work = mkdtempSync(join(tmpdir(), "opentown-paddle-pack-"));
  writeHillPack(join(work, "zz-hill"), undefined, {
    settings: { "publish.chunk_size_m": 200 },
    precedence: 200,
  });
  writePondPack(join(work, "zz-pond"));
  const town = join(work, "zz-testville");
  cpSync(TOWN_PACK, town, { recursive: true });
  const pack = JSON.parse(readFileSync(join(town, "pack.json"), "utf8"));
  pack.town.features = [...pack.town.features, "paddle"];
  writeFileSync(join(town, "pack.json"), JSON.stringify(pack));
  process.env.DATABASE_URL = db.url;
  await buildSite({
    out,
    packs: [...PACKS, town, join(work, "zz-hill"), join(work, "zz-pond"), join(work, "zz-pond-area")],
  });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

async function open(viewport: { width: number; height: number }, n: number, touch = false) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: touch });
  opened.push(context);
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(camera(n))}`;
  await page.goto(`http://localhost:${server.port}/testville/pond?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  return { page, context, errors };
}

const hintText = (page: Page) => page.evaluate(() => document.getElementById("hint")?.textContent ?? "");
const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());

/** A click, or a tap on a touch screen. */
const press = (locator: Locator, touch: boolean) => (touch ? locator.tap() : locator.click());

/** Walks north until the switcher's list can hold Paddle (the walker is within reach of the start point). */
async function walkToDock(page: Page) {
  await page.keyboard.down("w");
  try {
    await page.waitForFunction((n) => window.__opentownWhere!()[1] > n, DOCK.n - 3, { timeout: 60_000 });
  } finally {
    await page.keyboard.up("w");
  }
}

/** Starts the mode through the switcher: the list follows where the walker stands, so the button is waited for. */
async function startPaddle(page: Page, touch = false) {
  await page.locator("#mode-open").waitFor({ state: "visible", timeout: 60_000 });
  await press(page.locator("#mode-open"), touch);
  const item = page.locator("#mode-menu button[data-mode=paddle]");
  await item.waitFor({ state: "visible", timeout: 60_000 });
  await press(item, touch);
}

test.each([
  ["canoe"],
  ["kayak"],
] as const)("%s: picked near the pond, it paddles, turns, stops at the far shore, and Leave boat puts the walker on foot", async (boat) => {
  const { page, context, errors } = await open({ width: 400, height: 500 }, DOCK.n - 15);
  await walkToDock(page);
  await startPaddle(page);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  expect(await hintText(page)).toContain("Canoe");
  if (boat === "kayak") {
    // A tap on the picture, clear of the Paddle button and the pads, swaps to the kayak where the boat lies. (A sideways phone is checked below.)
    await page.locator("#scene").click({ position: { x: 100, y: 150 } });
    await page.waitForFunction(
      () => document.getElementById("hint")?.textContent?.startsWith("Kayak"),
      null,
      {
        timeout: 30_000,
      },
    );
  }
  const [e0, n0] = await where(page);
  expect(n0).toBeGreaterThan(POND.n[0] - 2);
  expect(n0).toBeLessThan(POND.n[0] + 3);
  // Cross first, straight ahead, and turn after: a turn from rest swings the bow so far round that the boat never
  // reaches the far shore. Near that shore the right turn swings the bow east, so the boat gains ground to the east.
  await page.keyboard.down("Shift");
  await page.keyboard.down("w");
  try {
    await page.waitForFunction((far) => window.__opentownWhere!()[1] > far, POND.n[1] - 3, {
      timeout: 180_000,
    });
    await page.keyboard.down("d");
    await page.waitForFunction((e) => window.__opentownWhere!()[0] > e + 1, e0, { timeout: 120_000 });
  } finally {
    await page.keyboard.up("d");
    await page.keyboard.up("w");
    await page.keyboard.up("Shift");
  }
  // The boat stops at the shore: it never goes past the water's edge.
  const [e1, n1] = await where(page);
  expect(n1).toBeLessThan(POND.n[1]);
  expect(e1).toBeLessThan(POND.e[1]);
  await page.locator("#action").click();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 60_000 });
  const [, n2] = await where(page);
  // On foot on the land past the far shore, and no Paddle button there.
  expect(n2).toBeGreaterThan(POND.n[1]);
  expect(n2).toBeLessThan(POND.n[1] + 5);
  await context.close();
  expect(errors).toEqual([]);
}, 600_000);

test("by touch on a phone-sized screen the three pads fit, Paddle held by a thumb moves the boat, and Leave boat lands", async () => {
  const { page, context, errors } = await open({ width: 390, height: 669 }, DOCK.n, true);
  await startPaddle(page, true);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  const boxes = await Promise.all(
    ["left", "paddle", "right"].map((id) => page.locator(`[data-pad="${id}"]`).boundingBox()),
  );
  for (const b of boxes) {
    expect(b).not.toBeNull();
    expect(b!.x).toBeGreaterThanOrEqual(0);
    expect(b!.x + b!.width).toBeLessThanOrEqual(390);
    expect(b!.y + b!.height).toBeLessThanOrEqual(669);
  }
  // No two pads cover each other.
  expect(boxes[0]!.x + boxes[0]!.width).toBeLessThanOrEqual(boxes[1]!.x);
  expect(boxes[1]!.x + boxes[1]!.width).toBeLessThanOrEqual(boxes[2]!.x);
  // On a phone held sideways the button covers no pad and stays under the hint.
  for (const size of [
    { width: 800, height: 360 },
    { width: 812, height: 375 },
  ]) {
    await page.setViewportSize(size);
    const hint = await page.locator("#hint").boundingBox();
    const button = (await page.locator("#action").boundingBox())!;
    if (hint) expect(button.y).toBeGreaterThanOrEqual(hint.y + hint.height);
    for (const pad of await page.locator("#pads .pad").all()) {
      const p = (await pad.boundingBox())!;
      const apart =
        button.x + button.width <= p.x ||
        button.x >= p.x + p.width ||
        button.y + button.height <= p.y ||
        button.y >= p.y + p.height;
      expect(apart).toBe(true);
    }
  }
  await page.setViewportSize({ width: 390, height: 669 });
  const before = await where(page);
  const cdp = await context.newCDPSession(page);
  const paddle = boxes[1]!;
  const point = { x: paddle.x + paddle.width / 2, y: paddle.y + paddle.height / 2, id: 1 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  try {
    await page.waitForFunction((n) => window.__opentownWhere!()[1] > n + 2, before[1], { timeout: 120_000 });
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await page.locator("#action").tap();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 60_000 });
  await context.close();
  expect(errors).toEqual([]);
}, 300_000);

/** The boat as the paddler sees it at the start point, for the Factory to render. */
async function renderBoat(boat: "canoe" | "kayak") {
  const { page, context, errors } = await open({ width: 400, height: 500 }, DOCK.n);
  await startPaddle(page);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  if (boat === "kayak") {
    await page.locator("#scene").click({ position: { x: 100, y: 150 } });
    await page.waitForFunction(
      () => document.getElementById("hint")?.textContent?.startsWith("Kayak"),
      null,
      {
        timeout: 30_000,
      },
    );
  }
  // The water ripples with the page's clock, so two renders would differ. The clock is held at one fixed moment (far
  // ahead of the page's own, so no frame sees time go back), and a few frames are drawn at it before the picture.
  await page.evaluate(async () => {
    performance.now = () => 10_000_000;
    for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
  });
  const buf = await page.locator("#scene").screenshot();
  await context.close();
  expect(errors).toEqual([]);
  return PNG.sync.read(buf);
}

pictureTest("paddle-canoe.png", () => renderBoat("canoe"));
pictureTest("paddle-kayak.png", () => renderBoat("kayak"));
