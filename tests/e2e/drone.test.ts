// The drone: `?go=drone` opens the town in it in a fresh page at phone size, in the air at the camera of the link or
// ready to take off at the usual start; the drone's code is fetched only then; landing puts the visitor on foot at that
// spot and takes `go` out of the address; flying high stays inside the phone limits. Runs on the invented town.
// Needs a database and a browser (the pull request's check has both). One site build and one browser serve the file.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** A line only the drone's code says: a page that holds it has fetched the drone. */
const DRONE_CODE = "Stick or W A S D to fly";
/** On the invented street in the gap between its houses: inside the area, and more than the wall distance from every house. */
const OPEN = { e: -8, n: 0 };
const cameraAt = (u: number, at = OPEN) =>
  encodeURIComponent(
    JSON.stringify({
      position: { e: at.e, n: at.n, u },
      yaw_deg: 90,
      pitch_deg: -20,
      roll_deg: 0,
      vfov_deg: 60,
    }),
  );

/** Each test opens a page that loads the whole town on a software renderer, so it needs more than the 5 s a test gets. */
const TEST_MS = 120_000;

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let base: string;

beforeAll(async () => {
  db = await freshDatabase("drone");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-drone-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  server = serve(out, 0);
  base = `http://localhost:${server.port}`;
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

/** A fresh page at phone size, opened at an address, with every script it fetched kept for a look. */
async function open(path: string): Promise<{ page: Page; scripts: string[] }> {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  const pending: Promise<string>[] = [];
  page.on("response", (r) => {
    if (r.request().resourceType() === "script") pending.push(r.text().catch(() => ""));
  });
  await page.goto(`${base}${path}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  return { page, scripts: await Promise.all(pending) };
}

const mode = (page: Page) => page.evaluate(() => window.__opentown!.mode!());
const height = (page: Page) => page.evaluate(() => window.__opentownCameraY!());
const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());
const buttons = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#controls button")].map((b) => (b as HTMLElement).dataset.control),
  );
const search = (page: Page) => page.evaluate(() => location.search);

test(
  "a page without ?go fetches none of the drone's code and offers a Drone button",
  async () => {
    const { page, scripts } = await open("/testville");
    expect(await mode(page)).toBe("walk");
    expect(scripts.some((s) => s.includes(DRONE_CODE))).toBe(false);
    expect(scripts.length).toBeGreaterThan(0);
    expect(await page.locator("#modes button").allInnerTexts()).toEqual(["Drone"]);
    await page.close();
  },
  TEST_MS,
);

test(
  "?go=drone with a camera opens in the air at that spot, and fetches the drone's code",
  async () => {
    const { page, scripts } = await open(`/testville?go=drone&camera=${cameraAt(40)}&exact=1`);
    expect(await mode(page)).toBe("drone");
    expect(scripts.some((s) => s.includes(DRONE_CODE))).toBe(true);
    const [e, n] = await where(page);
    expect(Math.hypot(e - OPEN.e, n - OPEN.n)).toBeLessThan(0.5);
    expect(await height(page)).toBeGreaterThan(39);
    expect(await buttons(page)).toEqual(["up", "down", "land"]);
    // The drone is what the page opened in: the button into it is not offered, and the address still says so.
    expect(await page.evaluate(() => document.getElementById("modes")!.hidden)).toBe(true);
    expect(await search(page)).toContain("go=drone");
    await page.close();
  },
  TEST_MS,
);

test(
  "a link spot that is too low is moved up to the limits, and not sideways",
  async () => {
    const { page } = await open(`/testville?go=drone&camera=${cameraAt(0.3)}&exact=1`);
    expect(await height(page)).toBeGreaterThanOrEqual(1.5);
    const [e, n] = await where(page);
    expect(Math.hypot(e - OPEN.e, n - OPEN.n)).toBeLessThan(0.5);
    await page.close();
  },
  TEST_MS,
);

test(
  "?go=drone with no camera waits at the usual start until Take off is pressed, then climbs",
  async () => {
    const { page } = await open("/testville?go=drone");
    expect(await mode(page)).toBe("drone");
    expect(await buttons(page)).toEqual(["takeoff", "walk"]);
    const start = await height(page);
    await page.locator('#controls [data-control="takeoff"]').click();
    await page.waitForFunction((y) => window.__opentownCameraY!() > y + 15, start, { timeout: 30_000 });
    // The buttons for flying come when the climb is done, a moment after it passes this height.
    await page.waitForSelector('#controls [data-control="land"]', { timeout: 30_000 });
    expect(await buttons(page)).toEqual(["up", "down", "land"]);
    await page.close();
  },
  TEST_MS,
);

test(
  "tapping Drone takes off from where the visitor stands",
  async () => {
    const { page, scripts } = await open(`/testville?camera=${cameraAt(1.6)}&exact=1`);
    expect(scripts.some((s) => s.includes(DRONE_CODE))).toBe(false);
    await page.locator('#modes [data-mode="drone"]').click();
    await page.waitForFunction(() => window.__opentown!.mode!() === "drone", null, { timeout: 30_000 });
    await page.waitForFunction(() => window.__opentownCameraY!() > 15, null, { timeout: 30_000 });
    const [e, n] = await where(page);
    expect(Math.hypot(e - OPEN.e, n - OPEN.n)).toBeLessThan(1);
    expect(await search(page)).toContain("go=drone");
    await page.close();
  },
  TEST_MS,
);

test(
  "landing puts the visitor on foot at that spot and takes go out of the address",
  async () => {
    const { page } = await open(`/testville?go=drone&camera=${cameraAt(30)}&exact=1`);
    await page.locator('#controls [data-control="land"]').click();
    await page.waitForFunction(() => window.__opentown!.mode!() === "walk", null, { timeout: 60_000 });
    const [e, n] = await where(page);
    expect(Math.hypot(e - OPEN.e, n - OPEN.n)).toBeLessThan(1);
    const ground = await page.evaluate(() => window.__opentownCameraY!());
    expect(ground).toBeLessThan(5);
    expect(await search(page)).not.toContain("go=");
    expect(await page.evaluate(() => document.getElementById("controls")!.hidden)).toBe(true);
    expect(await page.locator("#modes button").allInnerTexts()).toEqual(["Drone"]);
    await page.close();
  },
  TEST_MS,
);

test(
  "flying high over the town stays inside the phone's draw-call and triangle limits",
  async () => {
    const { page } = await open(`/testville?go=drone&camera=${cameraAt(90, { e: -150, n: 0 })}&exact=1`);
    await page.waitForFunction(
      () => {
        const rows = (window.__opentown!.stats as { budget?: { row: string; value: number | null }[] })
          ?.budget;
        return !!rows?.find((r) => r.row === "draw calls, phone")?.value;
      },
      null,
      { timeout: 30_000 },
    );
    const rows = await page.evaluate(
      () =>
        (window.__opentown!.stats as { budget: { row: string; ok: boolean | null; value: number | null }[] })
          .budget,
    );
    for (const name of ["draw calls, phone", "triangles, phone"]) {
      const row = rows.find((r) => r.row === name)!;
      expect(row.ok).toBe(true);
    }
    await page.close();
  },
  TEST_MS,
);
