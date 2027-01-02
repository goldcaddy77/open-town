// The drone in the invented town: pick it where you stand, take off, fly over a roof and land on foot, by touch at phone
// size and by keys; its code is fetched only when it is picked; and in the streamed town the houses hold while the
// time-lapse plays and while it is scrubbed back, so the drone never passes through one then. The flight itself (speed,
// climb, landing, houses, crowns, ground) is `features/drone/test/flight.test.ts`. Needs a database and a browser (the
// pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CDPSession, Locator, Page } from "playwright-core";
import { DEFAULT_CLEARANCE } from "../../features/drone/src/flight";
import { startTown, type TestTown } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys")];
/** A street spot with a house straight ahead (north), the one the other browser tests tap. */
const STREET = { e: -140, n: 2 };
const camera = (yaw_deg = 0) =>
  encodeURIComponent(
    JSON.stringify({ position: { ...STREET, u: 1.6 }, yaw_deg, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 }),
  );
/** Eye height of a walker above the ground, metres. */
const EYE_M = 1.6;
/** How far from a house wall the drone stops when it flies low at it: the town sets none, so the default holds. */
const WALL_M = DEFAULT_CLEARANCE.wallM;

let town: TestTown;
let squares: string;
let work: string;

beforeAll(async () => {
  // Squares of 200 m, as a real town has: only those get their street when a town streams (`stream_over=1`).
  squares = mkdtempSync(join(tmpdir(), "opentown-drone-squares-"));
  writeFileSync(
    join(squares, "pack.json"),
    JSON.stringify({
      name: "zz-drone-squares",
      version: "1.0.0",
      kind: "layer",
      title: "Squares of 200 m (invented)",
      applies_to: { towns: "*" },
      precedence: 200,
      settings: { "publish.chunk_size_m": 200 },
    }),
  );
  // The invented town, with the drone added to its modes (the shared pack lists only walk, row and bike).
  work = mkdtempSync(join(tmpdir(), "opentown-drone-packs-"));
  const testville = join(work, "zz-testville");
  cpSync(join(ROOT, "tests/fixtures/packs/zz-testville"), testville, { recursive: true });
  const pack = JSON.parse(readFileSync(join(testville, "pack.json"), "utf8"));
  pack.town.features = ["walk", "row", "bike", "drone", "minimap"];
  writeFileSync(join(testville, "pack.json"), JSON.stringify(pack));
  town = await startTown("drone", [...PACKS, testville, squares]);
}, 300_000);

afterAll(async () => {
  await town?.close();
  for (const d of [squares, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

interface Opened {
  page: Page;
  errors: string[];
  scripts: string[];
}

async function open(query: string, size = { width: 390, height: 669 }, touch = true): Promise<Opened> {
  const page = await town.browser.newPage({ viewport: size, deviceScaleFactor: 1, hasTouch: touch });
  const errors: string[] = [];
  const scripts: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => new URL(r.url()).pathname.endsWith(".js") && scripts.push(r.url()));
  await page.goto(`${town.url}/testville?${query}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  return { page, errors, scripts };
}

const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());
const height = (page: Page) => page.evaluate(() => window.__opentownCameraY!());
const aimEast = (page: Page) => page.evaluate(() => window.__opentownAim!()[0]);

/** Holds a pad with a finger until the returned function lets go: a real touch, so the page's pointer capture works. */
async function hold(page: Page, pad: string): Promise<() => Promise<void>> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const box = (await page.locator(`.pad[data-pad="${pad}"]`).boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  };
}

/** The ground height under the walker who stands at the street spot: the camera's own height less the eye. */
const groundAt = async (page: Page) => (await height(page)) - EYE_M;

/** The north edge of the first footprint ahead of the street spot, found on the page's own walls. */
async function houseAhead(page: Page): Promise<{ south: number; north: number }> {
  // A streamed town brings its houses in after the page is ready: wait until the first one is in.
  await page.waitForFunction(
    ([e, n0]) => {
      for (let n = n0!; n < n0! + 80; n += 0.5) if (window.__opentownInside!(e!, n)) return true;
      return false;
    },
    [STREET.e, STREET.n],
    { timeout: 120_000 },
  );
  return page.evaluate(
    ([e, n0]) => {
      let south = Number.NaN;
      let north = Number.NaN;
      for (let n = n0!; n < n0! + 80; n += 0.5) {
        const inside = window.__opentownInside!(e!, n);
        if (inside && Number.isNaN(south)) south = n;
        if (inside) north = n;
      }
      return { south, north };
    },
    [STREET.e, STREET.n],
  );
}

/** Starts the mode through the switcher: open it, wait for the drone's button (the list follows where the walker stands), pick it. By touch it taps. */
const pickDrone = async (page: Page, touch: boolean) => {
  const press = (target: Locator) => (touch ? target.tap() : target.click());
  const open = page.locator("#mode-open");
  await open.waitFor({ state: "visible", timeout: 60_000 });
  await press(open);
  const choice = page.locator("#mode-menu button[data-mode=drone]");
  await choice.waitFor({ state: "visible", timeout: 60_000 });
  await press(choice);
};

const startFlight = async (page: Page, touch = true) => {
  await pickDrone(page, touch);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForFunction(() => document.getElementById("action")?.textContent === "Land");
};

test("by touch at 390 x 669 it takes off where you stand, flies over a roof and lands you on foot, and its code comes only with the tap", async () => {
  const { page, errors, scripts } = await open(`camera=${camera()}&exact=1`);
  const ground = await groundAt(page);
  const house = await houseAhead(page);
  expect(Number.isNaN(house.south)).toBe(false);
  // Nothing of its code fetched yet.
  const before = scripts.length;
  await startFlight(page);
  expect(scripts.length).toBeGreaterThan(before);
  // Four pads in one row on a 390 px phone, none off the screen, and the stick gone.
  const pads = await page.locator(".pad").evaluateAll((l) =>
    l.map((b) => {
      const r = b.getBoundingClientRect();
      return { left: r.left, right: r.right, bottom: r.bottom };
    }),
  );
  expect(pads).toHaveLength(4);
  for (const p of pads) {
    expect(p.left).toBeGreaterThanOrEqual(0);
    expect(p.right).toBeLessThanOrEqual(390);
    expect(p.bottom).toBeLessThanOrEqual(669);
  }
  // Up: it climbs clear of the roof and the height it keeps above it (the house stands under 12 m above the ground).
  const letGo = await hold(page, "up");
  await page.waitForFunction(
    (clear) => window.__opentownCameraY!() > clear,
    ground + 12 + DEFAULT_CLEARANCE.roofM + 1,
    { timeout: 60_000 },
  );
  await letGo();
  // Forward: it crosses the house without going low, and comes out the far side.
  const forward = await hold(page, "forward");
  try {
    await page.waitForFunction(
      ([e]) => {
        const [x, n] = window.__opentownWhere!();
        return window.__opentownInside!(x!, n!) && Math.abs(x! - e!) < 1;
      },
      [STREET.e],
      { timeout: 90_000 },
    );
    expect(await height(page)).toBeGreaterThan(ground + 10);
    await page.waitForFunction((north) => window.__opentownWhere!()[1] > north + 3, house.north, {
      timeout: 90_000,
    });
  } finally {
    await forward();
  }
  // Back over the house to the open ground of the street, clear of the wall distance: it may not set down nearer a house.
  const back = await hold(page, "back");
  try {
    await page.waitForFunction(
      ([south, wall]) => window.__opentownWhere!()[1] < south! - wall! - 2,
      [house.south, WALL_M],
      { timeout: 90_000 },
    );
  } finally {
    await back();
  }
  // Land: the drone sets down on open ground, clear of the houses, and you stand there on foot, at eye height.
  await page.locator("#action").tap();
  await page.locator("#pads").waitFor({ state: "hidden", timeout: 120_000 });
  const [e, n] = await where(page);
  expect(await page.evaluate(([x, y]) => window.__opentownInside!(x!, y!), [e, n])).toBe(false);
  expect(n).toBeLessThan(house.south - WALL_M);
  expect(Math.abs((await height(page)) - ground - EYE_M)).toBeLessThan(1);
  expect(await page.evaluate(() => document.getElementById("stick")!.hidden)).toBe(false);
  expect(errors).toEqual([]);
  await page.close();
}, 400_000);

test("by keys: W climbs, D and A turn it, the arrow flies, and S down to the ground lands you on foot", async () => {
  const { page, errors } = await open(`camera=${camera(90)}&exact=1`, { width: 1000, height: 560 }, false);
  const ground = await groundAt(page);
  await pickDrone(page, false);
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  await page.keyboard.down("w");
  await page.waitForFunction((g) => window.__opentownCameraY!() > g + 14, ground, { timeout: 60_000 });
  await page.keyboard.up("w");
  // D turns it to the right (east is no longer dead ahead); A turns it back.
  const east = await aimEast(page);
  expect(east).toBeGreaterThan(0.95);
  await page.keyboard.down("d");
  await page.waitForFunction((e) => window.__opentownAim!()[0] < e - 0.2, east, { timeout: 30_000 });
  await page.keyboard.up("d");
  await page.keyboard.down("a");
  await page.waitForFunction(() => window.__opentownAim!()[0] > 0.95, null, { timeout: 30_000 });
  await page.keyboard.up("a");
  // The arrow flies it east along the street, 8 m or more.
  const start = await where(page);
  await page.keyboard.down("ArrowUp");
  try {
    await page.waitForFunction((e) => window.__opentownWhere!()[0] > e + 8, start[0], { timeout: 60_000 });
  } finally {
    await page.keyboard.up("ArrowUp");
  }
  // Down with S: it reaches the ground and lands you there, on open ground, on foot.
  await page.keyboard.down("s");
  try {
    await page.locator("#pads").waitFor({ state: "hidden", timeout: 120_000 });
  } finally {
    await page.keyboard.up("s");
  }
  const [e, n] = await where(page);
  expect(await page.evaluate(([x, y]) => window.__opentownInside!(x!, y!), [e, n])).toBe(false);
  expect(Math.abs((await height(page)) - ground - EYE_M)).toBeLessThan(1);
  expect(errors).toEqual([]);
  await page.close();
}, 300_000);

test("in the streamed town the house holds while the time-lapse plays and while it is scrubbed back: low, the drone stops at its wall", async () => {
  // By keys on a desktop page: the pads step aside for the open time-lapse bar.
  const { page, errors } = await open(
    `stream_over=1&camera=${camera()}&exact=1`,
    { width: 1000, height: 560 },
    false,
  );
  // The page has no Time-lapse button: wait for the town's release, then open the panel the way a link would.
  await page.waitForFunction(() => !!window.__opentownOpenTimeLapse, null, { timeout: 120_000 });
  const house = await houseAhead(page);
  expect(Number.isNaN(house.south)).toBe(false);
  await startFlight(page, false);
  // The time-lapse plays (Play shows on the build clock): the houses still hold.
  await page.evaluate(() => window.__opentownOpenTimeLapse!());
  await page.getByRole("button", { name: "Play", exact: true }).click();
  // Forward at the height of take-off, straight at the wall: it stops the wall distance short of it and goes no nearer.
  await page.evaluate(() => {
    const w = window as unknown as { __samples: [number, number][] };
    w.__samples = [];
    setInterval(() => w.__samples.push(window.__opentownWhere!()), 50);
  });
  await page.keyboard.down("ArrowUp");
  try {
    await page.waitForFunction(
      ([south, wall]) => window.__opentownWhere!()[1] > south! - wall! - 1,
      [house.south, WALL_M],
      {
        timeout: 120_000,
      },
    );
  } finally {
    await page.keyboard.up("ArrowUp");
  }
  // While the time-lapse plays it stops at the wall distance from the wall, within a metre of it.
  await page.waitForFunction(
    ([south, wall]) => south! - window.__opentownWhere!()[1] < wall! + 1,
    [house.south, WALL_M],
    { timeout: 60_000 },
  );
  // Paused and scrubbed back to the first moment of the build (the streets are hidden at a past moment), it is pushed at
  // the same wall again.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const moment = page.getByRole("slider", { name: "Moment in the town's story", exact: true });
  await moment.waitFor();
  await moment.focus();
  await page.keyboard.press("Home");
  await page.waitForFunction(
    () => {
      const el = document.querySelector<HTMLInputElement>('input[aria-label="Moment in the town\'s story"]');
      return !!el && Number(el.value) <= Number(el.min);
    },
    null,
    { timeout: 30_000 },
  );
  // The slider takes the keys while it has the focus: give them back to the flight. Then back off from the wall, so that
  // reaching it again is this flight's doing, and fly at it the same way as before.
  await moment.evaluate((el) => (el as HTMLElement).blur());
  const scrubbedFrom = await page.evaluate(
    () => (window as unknown as { __samples: [number, number][] }).__samples.length,
  );
  const gapPasses = (south: number, than: number, key: string) =>
    page
      .waitForFunction(
        ([s, g, k]) => {
          const gap = (s as number) - window.__opentownWhere!()[1];
          return k === "ArrowDown" ? gap > (g as number) : gap < (g as number);
        },
        [south, than, key] as const,
        { timeout: 60_000 },
      )
      .finally(() => page.keyboard.up(key));
  await page.keyboard.down("ArrowDown");
  await gapPasses(house.south, WALL_M + 4, "ArrowDown");
  await page.keyboard.down("ArrowUp");
  await gapPasses(house.south, WALL_M + 1, "ArrowUp");
  await page.waitForFunction(
    ([south, wall]) => south! - window.__opentownWhere!()[1] < wall! + 1,
    [house.south, WALL_M],
    { timeout: 60_000 },
  );
  // Still at the past moment, and it stays this side of the wall once it has come to rest: counted in drawn frames.
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __n?: number; __rest?: number };
      const n = window.__opentownWhere!()[1];
      w.__rest = w.__n !== undefined && Math.abs(n - w.__n) < 0.001 ? (w.__rest ?? 0) + 1 : 0;
      w.__n = n;
      return w.__rest >= 10;
    },
    null,
    { polling: "raf", timeout: 60_000 },
  );
  expect(
    await moment.evaluate(
      (el) => Number((el as HTMLInputElement).value) <= Number((el as HTMLInputElement).min),
    ),
  ).toBe(true);
  // It came up to the wall and never inside: no sample, played or scrubbed, is in a house.
  const samples = await page.evaluate(
    () => (window as unknown as { __samples: [number, number][] }).__samples,
  );
  const inside = await page.evaluate(
    (list) => list.filter(([e, n]) => window.__opentownInside!(e, n)).length,
    samples,
  );
  expect(samples.length).toBeGreaterThan(10);
  // By position too: the walls themselves may not answer at a past moment.
  const scrubbed = samples.slice(scrubbedFrom).map(([, n]) => n);
  expect(scrubbed.length).toBeGreaterThan(10);
  expect(Math.max(...scrubbed)).toBeLessThan(house.south);
  // It never came nearer the wall than the wall distance, played or scrubbed back (a small step of slack).
  expect(Math.max(...samples.map(([, n]) => n))).toBeLessThan(house.south - WALL_M + 0.3);
  expect(inside).toBe(0);
  expect((await where(page))[1]).toBeLessThan(house.south);
  expect(errors).toEqual([]);
  await page.close();
}, 400_000);

test("on a small phone held sideways, 480 x 320, Land stands clear of all four pads", async () => {
  const { page, errors } = await open(`camera=${camera()}&exact=1`, { width: 480, height: 320 });
  await startFlight(page);
  const action = (await page.locator("#action").boundingBox())!;
  const pads = await page.locator(".pad").evaluateAll((l) =>
    l.map((b) => {
      const r = b.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }),
  );
  expect(pads).toHaveLength(4);
  for (const p of pads) {
    const apart =
      action.x + action.width <= p.x ||
      p.x + p.width <= action.x ||
      action.y + action.height <= p.y ||
      p.y + p.height <= action.y;
    expect(apart).toBe(true);
  }
  expect(errors).toEqual([]);
  await page.close();
}, 300_000);

// Loaded whole, and streamed: there the houses are not known when the link opens, and the drone is lifted to the limits once they are.
for (const [town_, extra] of [
  ["a town loaded whole", ""],
  ["a streamed town", "stream_over=1&"],
] as const) {
  test(`?go=drone at a spot 3 m from a house starts above the roof clearance in ${town_}, and landing takes go out of the address`, async () => {
    // The house ahead of the street spot, measured on a page with no link to fly.
    const first = await open(`${extra}camera=${camera()}&exact=1`);
    const house = await houseAhead(first.page);
    const ground = await groundAt(first.page);
    await first.page.close();
    const close = encodeURIComponent(
      JSON.stringify({
        position: { e: STREET.e, n: house.south - 3, u: 1.6 },
        yaw_deg: 0,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: 60,
      }),
    );
    const { page, errors } = await open(`${extra}go=drone&camera=${close}&exact=1`);
    await page.locator("#pads").waitFor({ state: "visible", timeout: 120_000 });
    expect(new URL(page.url()).searchParams.get("go")).toBe("drone");
    // Not at eye height of a walker on the ground: at the clearance above the roof, which is above the ground by more than the roof clearance.
    await page.waitForFunction(
      (least) => window.__opentownCameraY!() > least,
      ground + DEFAULT_CLEARANCE.roofM + 2,
      { timeout: 90_000 },
    );
    // Land: it comes down over that very spot, and the address says walking again.
    await page.waitForFunction(() => document.getElementById("action")?.textContent === "Land");
    await page.locator("#action").tap();
    await page.locator("#pads").waitFor({ state: "hidden", timeout: 120_000 });
    expect(new URL(page.url()).searchParams.has("go")).toBe(false);
    const [e, n] = await where(page);
    expect(Math.hypot(e - STREET.e, n - (house.south - 3))).toBeLessThan(3);
    expect(errors).toEqual([]);
    await page.close();
  }, 400_000);
}
