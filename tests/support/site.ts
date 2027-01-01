// What a browser test starts with: the invented town built into a site, served, and a headless browser on it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "./db";
import { steadyIds } from "./picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];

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
  const close = async () => {
    for (let f = undo.pop(); f; f = undo.pop()) await f();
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
    await close();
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

/** One tap on the house, no second try: the first real frame is drawn before ready, so it cannot miss. */
export async function tapHouse(page: Page): Promise<void> {
  await page.mouse.click(115, 409);
  await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 10_000 });
}
