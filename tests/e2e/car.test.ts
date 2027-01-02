// Driving the car through the invented town: the walker goes to the car's start point on a street, picks the car,
// drives along the street, turns at the corner onto the cross street, brakes to a stop and gets out beside the
// car. Then the same on a phone (390 x 669) by touch. The car's code is a file of its own, asked for by the
// pick. Needs a database and a browser (the pull request's check has both); the driving itself, the solids and the
// ground are in `features/car/test`.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import type { CDPSession, Page } from "playwright-core";
import { HILL_ORIGIN } from "../support/hill";
import { carOffered, pickCar } from "../support/pick-car";
import { startTown, type TestTown, waitForReady } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
/** The street runs east and west through the town's middle, the cross street north and south through it. */
const START = { e: -60, n: 0 };
const PHONE_SCREEN = { viewport: { width: 390, height: 669 }, deviceScaleFactor: 1, hasTouch: true };

let town: TestTown;
let work: string;

/** The invented town's pack with the car listed in its features and one start point on its street, facing east. */
function carPacks(dir: string): string[] {
  const packs = join(dir, "packs");
  cpSync(join(ROOT, "tests/fixtures/packs"), packs, { recursive: true });
  const file = join(packs, "zz-testville/pack.json");
  const pack = JSON.parse(readFileSync(file, "utf8"));
  const [lon, lat] = projector(HILL_ORIGIN).toLonLat(START.e, START.n, 0);
  pack.town.features = [...pack.town.features, "car"];
  // The area is wide enough to hold the cross street, so the car turns at the corner and is not stopped at the area's edge.
  for (const area of pack.areas) area.select.buffer_m = 150;
  pack.settings = { ...pack.settings, "car.start_points": [{ lon, lat, yaw_deg: 90, label: "Car" }] };
  writeFileSync(file, JSON.stringify(pack));
  return [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), packs];
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "opentown-car-"));
  town = await startTown("car", carPacks(work));
}, 300_000);

afterAll(async () => {
  await town?.close();
  if (work) rmSync(work, { recursive: true, force: true });
}, 60_000);

/** Opens the town with the walker `away` metres west of the start point, facing east. */
async function open(away: number, phone = false) {
  const page = await town.browser.newPage(phone ? PHONE_SCREEN : { viewport: { width: 1000, height: 560 } });
  const errors: string[] = [];
  const scripts: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith(".js")) scripts.push(r.url());
  });
  const camera = {
    position: { e: START.e - away, n: START.n, u: 1.6 },
    yaw_deg: 90,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  };
  await page.goto(
    `${town.url}/testville?time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(JSON.stringify(camera))}`,
  );
  await waitForReady(page, 120_000);
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  return { page, errors, scripts };
}

const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());

/** Waits until the button says `label` (the car's own is waited for through `carOffered`, on either side of the switcher). */
const button = (page: Page, label: string) =>
  page.waitForFunction((l) => document.getElementById("action")?.textContent === l, label, {
    timeout: 60_000,
  });

/** Waits until the view has gone `far` metres east of where it is now along the street. */
async function eastOf(page: Page, far: number) {
  const from = await where(page);
  await page.waitForFunction(
    ({ from, far }) => {
      const [e, n] = window.__opentownWhere!();
      return e - from[0] > far && Math.abs(n - from[1]) < 3;
    },
    { from, far },
    { timeout: 120_000, polling: "raf" },
  );
}

/**
 * Counts the page's own frames, so a wait never depends on how fast the box draws them: `still` is the frames in a
 * row in which the view moved a tenth of its fastest step or less, `flat` the frames in a row it did not move at all.
 */
async function watchFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __watch: { still: number; flat: number; heading: () => number } };
    const seen = { still: 0, flat: 0, peak: 0, prev: window.__opentownWhere!(), heading: () => 0 };
    // The direction of travel (degrees, 0 east, 90 north) over the last frames that moved the view half a metre.
    const trail: [number, number][] = [seen.prev];
    let heading = 0;
    seen.heading = () => heading;
    w.__watch = seen;
    const frame = () => {
      const now = window.__opentownWhere!();
      const step = Math.hypot(now[0] - seen.prev[0], now[1] - seen.prev[1]);
      seen.prev = now;
      trail.push(now);
      if (trail.length > 30) trail.shift();
      for (let i = trail.length - 2; i >= 0; i--) {
        const dx = now[0] - trail[i]![0];
        const dy = now[1] - trail[i]![1];
        if (Math.hypot(dx, dy) >= 0.5) {
          heading = (Math.atan2(dy, dx) * 180) / Math.PI;
          break;
        }
      }
      seen.peak = Math.max(seen.peak, step);
      seen.still = step < 0.1 * seen.peak ? seen.still + 1 : 0;
      seen.flat = step < 1e-3 ? seen.flat + 1 : 0;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

/** Waits for `count` drawn frames of the page. */
const frames = (page: Page, count: number) =>
  page.evaluate(
    (n) =>
      new Promise<void>((done) => {
        let left = n;
        const tick = () => (--left <= 0 ? done() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    count,
  );

/**
 * From a stand, gas and left until the direction of travel is within 10 degrees of north, the cross street; then
 * left is let go and gas kept. When the car is more than 10 degrees off, left or right is tapped (at most 8 times).
 * Every wait is on drawn frames, so a slow box takes the same turn with fewer frames a second.
 */
async function turnNorth(page: Page) {
  const off = () =>
    page.evaluate(() => {
      const h = (window as unknown as { __watch: { heading: () => number } }).__watch.heading();
      return ((((90 - h) % 360) + 540) % 360) - 180;
    });
  const north = () => page.evaluate(() => window.__opentownWhere!()[1] > 8);
  await page.keyboard.down("w");
  try {
    await page.keyboard.down("a");
    try {
      await page.waitForFunction(
        () => {
          const h = (window as unknown as { __watch: { heading: () => number } }).__watch.heading();
          const e = ((((90 - h) % 360) + 540) % 360) - 180;
          return Math.abs(e) <= 10 || window.__opentownWhere!()[1] > 8;
        },
        null,
        { timeout: 120_000, polling: "raf" },
      );
    } finally {
      await page.keyboard.up("a");
    }
    for (let n = 0; !(await north()); n++) {
      expect(n).toBeLessThanOrEqual(8);
      const e = await off();
      if (Math.abs(e) > 10) {
        const steer = e > 0 ? "a" : "d";
        await page.keyboard.down(steer);
        await frames(page, 6);
        await page.keyboard.up(steer);
      }
      await frames(page, 10);
    }
  } finally {
    await page.keyboard.up("w");
  }
}

/** Runs `brake` (hold the brake down, then let it go) so that the car is held until it all but stands, then waits until it is still. */
async function brakeToStop(page: Page, hold: () => Promise<void>, release: () => Promise<void>) {
  await page.evaluate(() => {
    (window as unknown as { __watch: { still: number } }).__watch.still = 0;
  });
  await hold();
  try {
    await page.waitForFunction(
      () => (window as unknown as { __watch: { still: number } }).__watch.still >= 2,
      null,
      { timeout: 60_000, polling: "raf" },
    );
  } finally {
    await release();
  }
  await page.waitForFunction(
    () => (window as unknown as { __watch: { flat: number } }).__watch.flat >= 6,
    null,
    { timeout: 60_000, polling: "raf" },
  );
  return where(page);
}

test("pick the car, drive along the street, turn at the corner, brake to a stop and get out beside it", async () => {
  const { page, errors, scripts } = await open(15);
  // Nothing of the car's code is fetched before the pick.
  await page.keyboard.down("w");
  try {
    await carOffered(page);
    // The switcher lists the car from afar; it is picked only within reach of the start point.
    await page.waitForFunction((e) => window.__opentownWhere!()[0] > e, START.e - 3, {
      timeout: 60_000,
      polling: "raf",
    });
  } finally {
    await page.keyboard.up("w");
  }
  const before = scripts.length;
  await pickCar(page);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  expect(scripts.length).toBeGreaterThan(before);
  await button(page, "Get out");
  await watchFrames(page);
  // Gas: along the street, east, and not off it, until the car, 19 m ahead of the view, is a few metres short of the corner.
  await page.keyboard.down("w");
  try {
    await eastOf(page, 42);
  } finally {
    await page.keyboard.up("w");
  }
  const key = (name: string) => ({
    hold: () => page.keyboard.down(name),
    release: () => page.keyboard.up(name),
  });
  await brakeToStop(page, key("s").hold, key("s").release);
  // Gas and left from a stand, steered by the direction the car travels: the turn at the corner.
  await turnNorth(page);
  const stopped = await brakeToStop(page, key("s").hold, key("s").release);
  expect(stopped[1]).toBeGreaterThan(6);
  expect(Math.abs(stopped[0])).toBeLessThan(45);
  // Getting out puts the walker beside the car: the view sits a fixed way behind the car, about 19 m.
  await page.locator("#action").click();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 60_000 });
  const [e, n] = await where(page);
  const away = Math.hypot(e - stopped[0], n - stopped[1]);
  expect(away).toBeGreaterThan(14);
  expect(away).toBeLessThan(24);
  // Back on foot: the Car button is not offered here, far from the start point.
  expect(await page.evaluate(() => document.getElementById("action")?.textContent ?? "")).not.toBe("Get out");
  await page.close();
  expect(errors).toEqual([]);
}, 400_000);

test("on a phone, 390 x 669, the four pads drive the car by touch: gas moves it, brake stops it, Get out leaves it", async () => {
  const { page, errors } = await open(0, true);
  await pickCar(page, true);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  const boxes = await page.locator("#pads .pad").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: (el as HTMLElement).dataset.pad,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      };
    }),
  );
  expect(boxes.map((b) => b.id)).toEqual(["left", "right", "gas", "brake"]);
  boxes.forEach((b, i) => {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(390);
    expect(b.bottom).toBeLessThanOrEqual(669);
    expect(b.right - b.left).toBeGreaterThanOrEqual(44);
    expect(b.bottom - b.top).toBeGreaterThanOrEqual(44);
    if (i) expect(b.left).toBeGreaterThanOrEqual(boxes[i - 1]!.right - 1);
  });
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const touch = async (type: "touchStart" | "touchEnd", id: string) => {
    const b = boxes.find((x) => x.id === id)!;
    const points =
      type === "touchEnd" ? [] : [{ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2, id: 1 }];
    await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  };
  await watchFrames(page);
  await touch("touchStart", "gas");
  try {
    await eastOf(page, 20);
  } finally {
    await touch("touchEnd", "gas");
  }
  await brakeToStop(
    page,
    () => touch("touchStart", "brake"),
    () => touch("touchEnd", "brake"),
  );
  await page.locator("#action").tap();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 60_000 });
  await page.close();
  expect(errors).toEqual([]);
}, 300_000);
