// The bike on the invented town, in a browser: the town's data lists a start point on its main street, Bike is listed
// in the mode switcher, and picking it puts the handlebars and the Brake button on the screen. By the thumb stick on a phone
// (390 x 669) and by the keys on a computer: pedal along the street, turn, brake to a stop and get off where the
// bike stands. The bike's code is fetched only on the tap. The speed, lean and stopping distance against Open
// Cambridge's file, and the walls and the slope, are in features/bike/test; this is what only a browser shows.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN } from "../support/hill";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** On the town's main street, in local metres, facing east along it. */
const START = { e: -100, n: 0 };
const CAMERA = JSON.stringify({
  position: { e: START.e, n: START.n, u: 1.6 },
  yaw_deg: 90,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
});

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

/** A layer pack holding only the town's setting: where the bike starts. Nothing of a place is in code. */
function writeBikePack(dir: string) {
  mkdirSync(dir, { recursive: true });
  const at = projector(HILL_ORIGIN).toLonLat(START.e, START.n, 0);
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-bike",
      version: "1.0.0",
      kind: "layer",
      title: "Where the bike starts (invented)",
      applies_to: { towns: "*" },
      settings: { "bike.start_points": [{ lon: at[0], lat: at[1], yaw_deg: 90 }] },
    }),
  );
}

beforeAll(async () => {
  db = await freshDatabase("bike");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-bike-"));
  work = mkdtempSync(join(tmpdir(), "opentown-bike-pack-"));
  writeBikePack(join(work, "zz-bike"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-bike")] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

async function open(viewport: { width: number; height: number }, hasTouch: boolean) {
  const page: Page = await browser.newPage({ viewport, deviceScaleFactor: 1, hasTouch });
  const errors: string[] = [];
  const scripts: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith(".js")) scripts.push(r.url());
  });
  const q = `time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(CAMERA)}`;
  await page.goto(`http://localhost:${server.port}/testville/main?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  return { page, errors, scripts };
}

const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());

/**
 * Waits until the bike has not moved for 5 drawn frames: it has stopped. It counts frames and not time, since on a busy
 * machine one frame can take longer than any pause between two looks, and a rolling bike then seems to stand still.
 */
async function stopped(page: Page) {
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __last?: [number, number]; __still?: number };
      const [x, y] = window.__opentownWhere!();
      const moved = w.__last ? Math.hypot(x - w.__last[0], y - w.__last[1]) : 1;
      w.__still = moved < 0.001 ? (w.__still ?? 0) + 1 : 0;
      w.__last = [x, y];
      return w.__still >= 5;
    },
    null,
    { polling: "raf", timeout: 30_000 },
  );
}

/** Picks the bike in the mode switcher and returns how many scripts had been fetched just before the tap. */
async function pick(page: Page, scripts: string[]) {
  const action = page.locator("#action");
  const open = page.locator("#mode-open");
  await open.waitFor({ state: "visible", timeout: 30_000 });
  await open.click();
  const bike = page.locator("#mode-menu button[data-mode=bike]");
  await bike.waitFor({ state: "visible", timeout: 30_000 });
  expect(await bike.getAttribute("aria-label")).toBe("Bike");
  // Nothing of the bike is fetched before the tap: its script is a file of its own, asked for by the tap.
  const before = scripts.length;
  await bike.click();
  await page.locator(".bike-rig").waitFor({ state: "attached", timeout: 60_000 });
  expect(scripts.length).toBeGreaterThan(before);
  expect(await action.textContent()).toBe("Get off");
}

test("by keys: pick the bike, ride along the street, turn, brake to a stop and get off where it stands", async () => {
  const { page, errors, scripts } = await open({ width: 1000, height: 560 }, false);
  await pick(page, scripts);
  const start = await where(page);
  // Space brakes and must not press the switcher: the row stays closed.
  await page.keyboard.press("Space");
  expect(await page.locator("#mode-menu").isHidden()).toBe(true);
  await page.keyboard.down("w");
  await page.waitForFunction((x) => window.__opentownWhere!()[0] > x + 8, start[0], { timeout: 30_000 });
  // Turn right (south): the bike leaves the street's line and heads south.
  await page.keyboard.down("d");
  await page.waitForFunction((n) => window.__opentownWhere!()[1] < n - 0.3, start[1], { timeout: 30_000 });
  await page.keyboard.up("d");
  await page.keyboard.up("w");
  await page.keyboard.down("s");
  await stopped(page);
  await page.keyboard.up("s");
  const rest = await where(page);
  await page.locator("#action").click();
  await page.locator(".bike-rig").waitFor({ state: "detached", timeout: 30_000 });
  const off = await where(page);
  expect(Math.hypot(off[0] - rest[0], off[1] - rest[1])).toBeLessThan(0.5);
  expect(errors).toEqual([]);
  await page.close();
}, 120_000);

test("by touch at 390 x 669: the stick pedals and turns, the Brake button stops, the bell rings", async () => {
  const { page, errors, scripts } = await open({ width: 390, height: 669 }, true);
  await pick(page, scripts);
  const brake = page.locator(".bike-brake");
  await brake.waitFor({ state: "visible" });
  const stick = (await page.locator("#stick").boundingBox())!;
  const centre = { x: stick.x + stick.width / 2, y: stick.y + stick.height / 2 };
  // The Brake button and the bell are on the screen and clear of the stick.
  const b = (await brake.boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(390);
  expect(b.y >= stick.y + stick.height || b.x >= stick.x + stick.width).toBe(true);
  const bell = (await page.locator("#bikeBell").boundingBox())!;
  expect(bell.x).toBeGreaterThanOrEqual(0);
  expect(bell.x + bell.width).toBeLessThanOrEqual(390);
  const start = await where(page);
  // Straight up: pedal along the street. Then up and to the right: the bike turns right (south).
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x, centre.y - 55);
  await page.waitForFunction((x) => window.__opentownWhere!()[0] > x + 8, start[0], { timeout: 30_000 });
  await page.mouse.move(centre.x + 30, centre.y - 50);
  await page.waitForFunction((n) => window.__opentownWhere!()[1] < n - 0.3, start[1], { timeout: 30_000 });
  await page.mouse.up();
  // The bell rings on a tap (it sets `ringing` for a moment).
  await page.locator("#bikeBell").dispatchEvent("click");
  await page.waitForFunction(() => document.getElementById("bikeBell")?.classList.contains("ringing"), null, {
    timeout: 5_000,
  });
  // Hold Brake until it stops.
  const bb = (await brake.boundingBox())!;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  await stopped(page);
  await page.mouse.up();
  const rest = await where(page);
  await page.locator("#action").click();
  await page.locator(".bike-rig").waitFor({ state: "detached", timeout: 30_000 });
  const off = await where(page);
  expect(Math.hypot(off[0] - rest[0], off[1] - rest[1])).toBeLessThan(0.5);
  expect(errors).toEqual([]);
  await page.close();
}, 120_000);
