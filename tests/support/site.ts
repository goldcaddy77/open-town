// What a browser test starts with: the invented town built into a site, served, and a headless browser on it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "./db";
import { steadyIds } from "./picture";

const ROOT = join(import.meta.dir, "../..");
export const PACKS = [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
];

/** Writes a pack that cuts the town in squares of 200 m, the size whose full streets stream: the invented town's own are 120 m, so its small areas open whole. */
export function writeSquaresPack(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-squares",
      version: "1.0.0",
      kind: "layer",
      title: "Squares of 200 m (invented)",
      applies_to: { towns: "*" },
      precedence: 200,
      settings: { "publish.chunk_size_m": 200 },
    }),
  );
  return dir;
}

export interface TestTown {
  /** The served site, no trailing slash. */
  url: string;
  browser: Browser;
  /** Closes the browser and the server, and drops the database and the built site. */
  close(): Promise<void>;
}

/** Builds the invented town into a new database and folder. `label` names the database. A failed start leaves nothing. */
export async function startTown(label: string, packs = PACKS): Promise<TestTown> {
  const undo: (() => unknown)[] = [];
  /** Undoes every step, newest first, even when one of them fails; then the first failure is thrown. */
  const close = async () => {
    const failed: unknown[] = [];
    for (let f = undo.pop(); f; f = undo.pop())
      try {
        await f();
      } catch (e) {
        failed.push(e);
      }
    if (failed.length) throw failed[0];
  };
  try {
    const db: TestDb = await freshDatabase(label);
    undo.push(() => db.drop());
    await steadyIds(db.sql);
    const out = mkdtempSync(join(tmpdir(), "opentown-site-"));
    undo.push(() => rmSync(out, { recursive: true, force: true }));
    process.env.DATABASE_URL = db.url;
    await buildSite({ out, packs });
    const server = serve(out, 0);
    undo.push(() => server.stop(true));
    const browser = await chromium.launch({
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    undo.push(() => browser.close());
    return { url: `http://localhost:${server.port}`, browser, close };
  } catch (e) {
    await close().catch((left) => console.error("the failed start was not all cleaned up:", left));
    throw e;
  }
}

export const PHONE = { viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true };

/** Waits until the page says it is ready, or that it failed. */
export async function waitForReady(page: Page, timeout: number): Promise<void> {
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, { timeout });
}

// A camera in the street facing a house, and where the house is on a `PHONE` screen.
const HOUSE_CAMERA = {
  position: { e: -140, n: 2, u: 1.6 },
  yaw_deg: 0,
  pitch_deg: 4,
  roll_deg: 0,
  vfov_deg: 60,
};
export const HOUSE_QUERY = `camera=${encodeURIComponent(JSON.stringify(HOUSE_CAMERA))}`;

/**
 * The pixel of a building nearest to `near`, found by asking the page what lies under a grid of points; the town's
 * own pick decides, so a streamed town's house a little off the guessed pixel is still found. Null when none is in view.
 * The view report's boxes are tried first; the whole screen is scanned when they name no building (the report lists
 * at most 40 things, nearest first, so a crowded street can leave the houses off it).
 */
export async function findHousePixel(
  page: Page,
  near: { x: number; y: number },
  layer = "structures",
): Promise<{ x: number; y: number } | null> {
  return page.evaluate(
    ([anchor, want]) => {
      const api = window.__opentown!;
      let best: { x: number; y: number } | null = null;
      let bestD = Infinity;
      const consider = (x: number, y: number) => {
        const d = Math.hypot(x - anchor.x, y - anchor.y);
        if (d < bestD) [best, bestD] = [{ x, y }, d];
      };
      // A point inside a listed box counts only when the pick there names the same thing.
      for (const t of api.report!().things) {
        if (t.layer !== want) continue;
        for (let i = 1; i <= 5; i++)
          for (let j = 1; j <= 5; j++) {
            const x = t.box.x + (t.box.w * i) / 6;
            const y = t.box.y + (t.box.h * j) / 6;
            if (api.pick!(x, y).thing?.id === t.id) consider(x, y);
          }
      }
      if (best) return best;
      for (let y = 8; y < innerHeight; y += 12)
        for (let x = 8; x < innerWidth; x += 12) if (api.pick!(x, y)?.thing?.layer === want) consider(x, y);
      return best;
    },
    [near, layer] as const,
  );
}

/** One tap on the house nearest the guessed pixel, looked for a few seconds, then one click. */
export async function tapHouse(page: Page, near = { x: 115, y: 409 }, layer = "structures"): Promise<void> {
  // The houses are put in over the first frames after ready: look for up to 20 s, each look a fresh one.
  let at = await findHousePixel(page, near, layer);
  for (let waited = 0; !at && waited < 20_000; waited += 250) {
    await new Promise((r) => setTimeout(r, 250));
    at = await findHousePixel(page, near, layer);
  }
  if (!at) {
    const seen = await page.evaluate(() => {
      const api = window.__opentown!;
      return { ready: api.ready, left: api.detailLeft?.(), things: api.report!().things.map((t) => t.layer) };
    });
    throw new Error(`no building in view to tap: ${JSON.stringify(seen)}`);
  }
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 10_000 });
}
