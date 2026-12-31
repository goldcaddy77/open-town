// The street appears before its far detail is built, the page works with no worker, and the page says ready only
// after a frame drew the last far detail. The first picture on a simulated 4G phone and the longest frame of a
// recorded walk are printed, not gated (they moved to CAD-3638). Needs a database and a browser (the pull
// request's check has both).
// One site build and one browser serve every test in the file.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { printTable } from "../../scripts/speed";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const COUNTED = "/testville?perf=1&perfstable=1";

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("first_frame");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-site-"));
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

interface Opened {
  page: Page;
  /** When the street's first frame was drawn, ms from the start of the load. */
  firstMs: number;
  /** When the last far detail was built and drawn. */
  builtMs: number;
  /** The longest main-thread task of the load, ms (0 when none passed 50 ms: the browser reports only those). */
  longestMs: number;
  /** Frames drawn between the last far detail being added and the page saying it was built (null when nothing was deferred). */
  drawsAfterLastDetail: number | null;
  errors: string[];
}

interface Conditions {
  /** CPU slowdown, 1 for none. */
  cpu?: number;
  /** A phone on 4G with nothing cached (9 Mbit/s down, 170 ms round trip, the WebPageTest 4G profile). */
  fourG?: boolean;
  /** A browser without workers. */
  noWorkerApi?: boolean;
  /** Where the page is opened, without waiting for ready. */
  wait?: boolean;
}

async function open(path: string, c: Conditions = {}): Promise<Opened> {
  const page = await browser.newPage({
    viewport: { width: 390, height: 780 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((noWorkerApi: boolean) => {
    const w = window as unknown as { __longest: number; __gaps: number[] };
    if (noWorkerApi) delete (window as { Worker?: unknown }).Worker;
    w.__longest = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__longest = Math.max(w.__longest, e.duration);
    }).observe({ type: "longtask" });
    // Every gap between two drawn frames of the page, as the browser reports them.
    w.__gaps = [];
    let last: number | null = null;
    const tick = (t: number) => {
      if (last !== null) w.__gaps.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, c.noWorkerApi ?? false);
  const cdp = await page.context().newCDPSession(page);
  if (c.cpu && c.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: c.cpu });
  if (c.fourG) {
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 170,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (9 * 1024 * 1024) / 8,
    });
  }
  await page.goto(`http://localhost:${server.port}${path}`);
  if (c.wait !== false)
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 120_000,
    });
  const marks = await page.evaluate(() => ({
    first: performance.getEntriesByName("opentown:street-ready")[0]?.startTime ?? -1,
    built: performance.getEntriesByName("opentown:detail-built")[0]?.startTime ?? -1,
    draws:
      (performance.getEntriesByName("opentown:detail-built")[0] as PerformanceMark | undefined)?.detail
        ?.drawsSinceLastDetail ?? null,
    longest: (window as unknown as { __longest: number }).__longest,
    error: window.__opentown?.error,
  }));
  expect(marks.error).toBeUndefined();
  return {
    page,
    firstMs: marks.first,
    builtMs: marks.built,
    longestMs: marks.longest,
    drawsAfterLastDetail: marks.draws,
    errors,
  };
}

/** What the page counted once everything was built: triangles, calls and the worst home at each level. */
const counted = (page: Page) =>
  page.evaluate(() => {
    const s = window.__opentown!.stats as {
      triangles: number;
      drawCalls: number;
      perf?: { homeTriangles: number[] | null };
    };
    return { triangles: s.triangles, drawCalls: s.drawCalls, homeTriangles: s.perf?.homeTriangles ?? null };
  });

test("the first frame is drawn before the far detail is built, and every house ends at the same detail", async () => {
  // Zero time before the first frame builds one job; a huge allowance builds everything first, as the page used to.
  const early = await open(`${COUNTED}&firstframems=0`);
  const all = await open(`${COUNTED}&firstframems=1000000&noworker=1`);
  try {
    expect(early.firstMs).toBeGreaterThan(0);
    expect(early.builtMs).toBeGreaterThan(early.firstMs);
    expect(all.builtMs).toBeLessThanOrEqual(all.firstMs + 1);
    const a = await counted(early.page);
    const b = await counted(all.page);
    expect(a.homeTriangles).not.toBeNull();
    expect(a).toEqual(b);
    expect(early.errors).toEqual([]);
  } finally {
    await early.page.close();
    await all.page.close();
  }
}, 180_000);

test("the page works with no worker: the same town, the same detail, and the far detail still comes after the first frame", async () => {
  const withWorker = await open(`${COUNTED}&firstframems=0`);
  const without = await open(`${COUNTED}&firstframems=0`, { noWorkerApi: true });
  try {
    expect(without.errors).toEqual([]);
    expect(without.builtMs).toBeGreaterThan(without.firstMs);
    expect(await counted(without.page)).toEqual(await counted(withWorker.page));
    // And the page's own switch for it.
    const switched = await open(`${COUNTED}&firstframems=0&noworker=1`);
    expect(await counted(switched.page)).toEqual(await counted(withWorker.page));
    await switched.page.close();
  } finally {
    await withWorker.page.close();
    await without.page.close();
  }
}, 180_000);

test("a tap right after the page says it is ready opens the building and says where each fact came from", async () => {
  const cam = { position: { e: -140, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const { page } = await open(`/testville?firstframems=0&camera=${encodeURIComponent(JSON.stringify(cam))}`);
  try {
    // One tap, no second try: the first real frame is drawn before ready, so it cannot miss.
    await page.mouse.click(115, 409);
    await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 10_000 });
    expect(await page.locator("#inspect").innerText()).toContain("Door and walk are estimated");
  } finally {
    await page.close();
  }
}, 120_000);

test("on a simulated 4G phone with nothing cached the first picture time is printed", async () => {
  const phone = await open("/testville?perf=1", { cpu: 4, fourG: true });
  try {
    // Printed, not gated: the line moved to CAD-3638.
    printTable(`4G, nothing cached, CPU slowed 4x: first picture ${Math.round(phone.firstMs)} ms`);
    expect(phone.firstMs).toBeGreaterThan(0);
  } finally {
    await phone.page.close();
  }
}, 180_000);

test("the first picture and the longest task with the CPU slowed 4x, before and after", async () => {
  // Before: everything built ahead of the first frame, on the page's own thread. After: the page as it opens.
  // Each page is closed before the next is timed, so the first is not still drawing while the second loads.
  const row = (name: string, o: Opened) =>
    `${name.padEnd(8)} first picture ${Math.round(o.firstMs)} ms, longest task ${Math.round(o.longestMs)} ms, all built ${Math.round(o.builtMs)} ms`;
  const lines: string[] = [];
  for (const [name, path] of [
    ["before", "/testville?perf=1&firstframems=1000000&noworker=1"],
    ["after", "/testville?perf=1"],
  ] as const) {
    const o = await open(path, { cpu: 4 });
    try {
      expect(o.firstMs).toBeGreaterThan(0);
      lines.push(row(name, o));
    } finally {
      await o.page.close();
    }
  }
  printTable(`CPU slowed 4x, the largest invented scene\n${lines.join("\n")}`);
}, 240_000);

test("walking from the first frame, the page says ready only after a frame drew the last far detail; the longest frame is printed", async () => {
  const { page } = await open("/testville?perf=1&firstframems=0", { wait: false });
  try {
    // The walk starts as the first frame lands and runs through the far detail coming in, then a while after.
    await page.waitForFunction(() => performance.getEntriesByName("opentown:street-ready").length > 0, null, {
      timeout: 120_000,
    });
    const from = await page.evaluate(() => (window as unknown as { __gaps: number[] }).__gaps.length);
    await page.keyboard.down("w");
    await page.waitForFunction(() => window.__opentown?.ready, null, { timeout: 120_000 });
    await page.waitForFunction(
      (n) => (window as unknown as { __gaps: number[] }).__gaps.length > n + 60,
      from,
      { timeout: 120_000 },
    );
    await page.keyboard.up("w");
    const gaps = await page.evaluate(
      (n) => (window as unknown as { __gaps: number[] }).__gaps.slice(n),
      from,
    );
    const worst = Math.max(...gaps);
    // Printed, not gated: the 50 ms line moved to CAD-3638.
    printTable(`recorded walk: ${gaps.length} frames, the longest ${Math.round(worst)} ms`);
    expect(gaps.length).toBeGreaterThan(60);
    const draws = await page.evaluate(
      () =>
        (performance.getEntriesByName("opentown:detail-built")[0] as PerformanceMark | undefined)?.detail
          ?.drawsSinceLastDetail ?? null,
    );
    expect(await page.evaluate(() => window.__opentown!.detailLeft!())).toBe(0);
    // At least one frame was drawn after the last far detail was added, and before ready.
    expect(draws).toBeGreaterThanOrEqual(1);
  } finally {
    await page.close();
  }
}, 240_000);
