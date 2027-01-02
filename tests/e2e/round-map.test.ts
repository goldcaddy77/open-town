// The round map on the invented town: where it sits next to the stick, the Row button, the place card and the
// i button at three screen sizes, walking and overhead; that a tap on it opens the overhead view and a drag turns
// the view instead; and that it makes the 3D scene draw no more often. Boxes are measured, not looked at.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { ROUND_SIZE_PX } from "../../features/minimap/src/config";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const SIZES = [
  { width: 390, height: 669 },
  { width: 667, height: 375 },
  { width: 1280, height: 800 },
];

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("roundmap");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-roundmap-"));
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

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

async function open(size: { width: number; height: number }, dark = false): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    deviceScaleFactor: 1,
    colorScheme: dark ? "dark" : "light",
  });
  // Not the load event: a software renderer can keep it waiting past the default limit. The waits below are for ready.
  await page.goto(`http://localhost:${server.port}/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`, {
    waitUntil: "commit",
    timeout: 60_000,
  });
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  await page.waitForFunction(() => !document.getElementById("round-map")!.hidden, null, { timeout: 30_000 });
  // The Row button is shown only at a dock: show it with its widest words, so its box is measured too.
  await page.evaluate(() => {
    const b = document.getElementById("action") as HTMLButtonElement;
    b.hidden = false;
    b.textContent = "Leave boat";
  });
  return page;
}

/** The boxes of what the round map must stay clear of, for the parts that are on screen now. */
async function boxes(page: Page): Promise<Record<string, Box | null>> {
  return page.evaluate(() => {
    const box = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el || el.hidden) return null;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const lapse = [...document.querySelectorAll("button")].find((x) => x.textContent === "Time-lapse");
    if (lapse) lapse.id ||= "time-lapse-button";
    return {
      lapse: box("#time-lapse-button"),
      round: box("#round-map"),
      stick: box("#stick"),
      action: box("#action"),
      place: box(".place"),
      card: box("#inspect"),
      info: box("#credits-open"),
      back: box("#view-switch"),
      modes: box("#modes"),
    };
  });
}

const meet = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function expectClear(b: Record<string, Box | null>, label: string) {
  const round = b.round;
  for (const other of ["stick", "action", "place", "card", "info", "back", "modes"] as const) {
    const o = b[other];
    if (round && o) expect([label, other, meet(round, o)]).toEqual([label, other, false]);
  }
  // So is the way into another mode, the Drone button: of the parts and of the Time-lapse button.
  const modes = b.modes;
  if (modes)
    for (const other of ["stick", "action", "place", "card", "info", "lapse"] as const) {
      const o = b[other];
      if (o) expect([label, "modes", other, meet(modes, o)]).toEqual([label, "modes", other, false]);
    }
  // The back button is clear of the parts too.
  const back = b.back;
  if (back)
    for (const other of ["action", "place", "card", "info"] as const) {
      const o = b[other];
      if (o) expect([label, "back", other, meet(back, o)]).toEqual([label, "back", other, false]);
    }
}

/** Clicks the round map until the overhead view opens: a click that lands while a slow software renderer draws is lost. */
async function openOverhead(page: Page, size: { width: number; height: number }) {
  const r = (await boxes(page)).round!;
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
    try {
      await page.waitForFunction(
        () => document.getElementById("view-switch")!.classList.contains("map"),
        null,
        {
          timeout: 5000,
        },
      );
      return;
    } catch {
      // Click again.
    }
  }
  throw new Error(`the round map never opened the overhead view at ${size.width} x ${size.height}`);
}

for (const size of SIZES) {
  test(`at ${size.width} x ${size.height} it mirrors the stick and is clear of the other controls, walking and overhead`, async () => {
    const page = await open(size);
    try {
      const walking = await boxes(page);
      const { round, stick } = walking;
      expect(round!.width).toBe(ROUND_SIZE_PX);
      expect(round!.height).toBe(ROUND_SIZE_PX);
      expect(stick!.width).toBe(ROUND_SIZE_PX);
      // The same height, and each the same distance from its own edge.
      expect(round!.bottom).toBe(stick!.bottom);
      expect(size.width - round!.right).toBe(stick!.left);
      // The round map takes the switch's place while walking.
      expect(walking.back).toBeNull();
      expect(walking.modes).not.toBeNull();
      expectClear(walking, "walking");
      // The Drone button ends where the disc begins, and nothing else lies over the disc: a tap anywhere on it is its own.
      expect(walking.modes!.bottom).toBeLessThanOrEqual(round!.top);
      const covered = await page.evaluate((r) => {
        const disc = document.getElementById("round-map")!;
        const over: string[] = [];
        for (let k = 0; k < 16; k++) {
          const t = (k * Math.PI) / 8;
          const d = r.width / 2 - 6;
          const el = document.elementFromPoint(
            r.left + r.width / 2 + Math.cos(t) * d,
            r.top + r.height / 2 + Math.sin(t) * d,
          );
          if (el !== disc && !disc.contains(el)) over.push(el?.id || el?.tagName || "nothing");
        }
        return over;
      }, round!);
      expect(covered).toEqual([]);

      await openOverhead(page, size);
      const over = await boxes(page);
      expect(over.round).toEqual(round!);
      expect(over.stick).toBeNull();
      // The way back sits just left of it, level with it.
      expect(over.back!.right).toBeLessThanOrEqual(over.round!.left);
      expectClear(over, "overhead");
    } finally {
      await page.close();
    }
  }, 120_000);
}

test("in the dark it has the light rim, and is still clear of the stick", async () => {
  const page = await open(SIZES[0]!, true);
  try {
    const rims = await page.evaluate(() => ({
      round: getComputedStyle(document.getElementById("round-map")!).outlineColor,
      stick: getComputedStyle(document.getElementById("stick")!).outlineColor,
    }));
    expect(rims.round).toBe(rims.stick);
    expect(rims.round).toBe("rgba(255, 255, 255, 0.5)");
    expectClear(await boxes(page), "dark");
  } finally {
    await page.close();
  }
}, 120_000);

test("a drag that starts on it turns the view and does not open the overhead view", async () => {
  const page = await open(SIZES[0]!);
  try {
    const r = (await boxes(page)).round!;
    const before = await page.evaluate(() => window.__opentownAim!());
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 60, y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.getElementById("view-switch")!.classList.contains("map"))).toBe(
      false,
    );
    const after = await page.evaluate(() => window.__opentownAim!());
    expect(Math.abs(after[0]! - before[0]!) + Math.abs(after[2]! - before[2]!)).toBeGreaterThan(0.05);
  } finally {
    await page.close();
  }
}, 120_000);

test("standing still, it makes the 3D scene draw nothing more", async () => {
  const page = await open(SIZES[0]!);
  try {
    // Let the first frames and the far detail settle, then count draws over a second of standing still.
    await page.waitForFunction(() => window.__opentown?.detailLeft?.() === 0, null, { timeout: 60_000 });
    await page.waitForTimeout(500);
    const first = await page.evaluate(() => window.__opentown!.drawPasses!());
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => window.__opentown!.drawPasses!())).toBe(first);
  } finally {
    await page.close();
  }
}, 120_000);

test("with a card open it is clear of the card and the Row button, on a phone held sideways and on a wide screen", async () => {
  for (const size of [
    { width: 844, height: 390 },
    { width: 1280, height: 800 },
  ]) {
    const page = await open(size);
    try {
      // The card opens as a tap on a house opens it: the same element, shown with its widest title.
      await page.evaluate(() => {
        const card = document.getElementById("inspect") as HTMLElement;
        document.getElementById("inspect-title")!.textContent = "A house with a long name";
        card.hidden = false;
      });
      const b = await boxes(page);
      expect(b.card).not.toBeNull();
      expectClear(b, `card ${size.width} x ${size.height}`);
      // A wide, short screen gives the card the corner: the map waits. A tall one has room beside it.
      expect(b.round === null).toBe(size.height <= 480);
    } finally {
      await page.close();
    }
  }
}, 120_000);

test("each frame of the round map costs no more than a millisecond on average, walking and dragging over the whole town", async () => {
  const page = await open(SIZES[0]!);
  try {
    const cost = () =>
      page.evaluate(() => {
        const t = window.__opentown!.panelTime!();
        return { ms: t.ms, frames: t.frames };
      });
    const perFrame = (a: { ms: number; frames: number }, b: { ms: number; frames: number }) =>
      (b.ms - a.ms) / Math.max(1, b.frames - a.frames);
    // Walking forward for two seconds redraws the disc every frame, on the real canvas.
    const w0 = await cost();
    // Wait for the frames themselves, not the clock: a software renderer may draw few of them in two seconds.
    await page.keyboard.down("w");
    await page.waitForFunction((n) => window.__opentown!.panelTime!().frames >= n + 10, w0.frames, {
      timeout: 60_000,
    });
    await page.keyboard.up("w");
    const w1 = await cost();
    expect(w1.frames).toBeGreaterThan(w0.frames);
    expect(perFrame(w0, w1)).toBeLessThan(1);
    // Overhead the whole town is drawn; dragging the view moves the mark every frame.
    await openOverhead(page, SIZES[0]!);
    const d0 = await cost();
    await page.mouse.move(200, 250);
    await page.mouse.down();
    await page.mouse.move(60, 250, { steps: 40 });
    await page.waitForFunction((n) => window.__opentown!.panelTime!().frames >= n + 10, d0.frames, {
      timeout: 60_000,
    });
    await page.mouse.up();
    const d1 = await cost();
    expect(d1.frames).toBeGreaterThan(d0.frames);
    expect(perFrame(d0, d1)).toBeLessThan(1);
  } finally {
    await page.close();
  }
}, 120_000);
