// The round map on the invented town: where it sits next to the stick, the Row button, the place card and the
// i button at three screen sizes, walking and overhead; that a tap on it opens the overhead view and a drag turns
// the view instead; and that it makes the 3D scene draw no more often. Boxes are measured, not looked at.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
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
  await page.goto(`http://localhost:${server.port}/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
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
      if (!el || el.hidden || getComputedStyle(el).display === "none") return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    return {
      round: box("#round-map"),
      stick: box("#stick"),
      action: box("#action"),
      place: box(".place"),
      info: box("#credits-open"),
      back: box("#view-switch"),
    };
  });
}

const meet = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function expectClear(b: Record<string, Box | null>, label: string) {
  const round = b.round!;
  for (const other of ["stick", "action", "place", "info", "back"] as const) {
    const o = b[other];
    if (o) expect([label, other, meet(round, o)]).toEqual([label, other, false]);
  }
  // The back button is clear of the parts too.
  const back = b.back;
  if (back)
    for (const other of ["action", "place", "info"] as const) {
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
      expect(round!.width).toBe(120);
      expect(round!.height).toBe(120);
      expect(stick!.width).toBe(120);
      // The same height, and each the same distance from its own edge.
      expect(round!.bottom).toBe(stick!.bottom);
      expect(size.width - round!.right).toBe(stick!.left);
      // The round map takes the switch's place while walking.
      expect(walking.back).toBeNull();
      expectClear(walking, "walking");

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
