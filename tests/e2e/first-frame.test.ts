// The first picture is drawn before the page says ready, the page works with no worker, and the page keeps its loading
// picture however long the first houses' files take (and says so when they cannot be read). Which files are asked for
// before the first picture is held to a list, and a walk draws at most once each animation frame. The first picture on
// a simulated 4G phone and the longest frame are printed, not gated (a headless frame time says nothing about a phone).
// Needs a database and a browser (the pull request's check has both).
// One site build and one browser serve every test in the file.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { onFourG, printTable } from "../../scripts/speed";
import {
  HOUSE_QUERY,
  PACKS,
  PHONE,
  startTown,
  type TestTown,
  tapHouse,
  waitForReady,
  writeSquaresPack,
} from "../support/site";

const COUNTED = "/testville?perf=1&perfstable=1";

let squares = "";
let town: TestTown;

beforeAll(async () => {
  squares = mkdtempSync(join(tmpdir(), "opentown-first-frame-squares-"));
  town = await startTown("first_frame", [...PACKS, writeSquaresPack(squares)]);
}, 180_000);

afterAll(async () => {
  await town?.close();
  if (squares) rmSync(squares, { recursive: true, force: true });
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
  /** Files asked for before the first picture was drawn, as a path on this site. */
  beforeFirstPicture: string[];
  errors: string[];
}

interface Conditions {
  /** CPU slowdown, 1 for none. */
  cpu?: number;
  /** A phone on 4G with nothing cached and the CPU slowed 4x (see `onFourG`). */
  fourG?: boolean;
  /** A browser without workers. */
  noWorkerApi?: boolean;
  /** Where the page is opened, without waiting for ready. */
  wait?: boolean;
}

async function open(path: string, c: Conditions = {}): Promise<Opened> {
  const page = await town.browser.newPage(PHONE);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((noWorkerApi: boolean) => {
    const w = window as unknown as { __longest: number; __gaps: number[]; __passes: number[] };
    if (noWorkerApi) delete (window as { Worker?: unknown }).Worker;
    w.__longest = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__longest = Math.max(w.__longest, e.duration);
    }).observe({ type: "longtask" });
    // Every gap between two drawn frames of the page, as the browser reports them.
    w.__gaps = [];
    // Calls to the renderer between two animation frames, once the page counts them (from its first frame).
    w.__passes = [];
    let last: number | null = null;
    let lastPasses: number | null = null;
    const tick = (t: number) => {
      if (last !== null) w.__gaps.push(t - last);
      last = t;
      const passes = (
        window as unknown as { __opentown?: { drawPasses?: () => number } }
      ).__opentown?.drawPasses?.();
      if (passes !== undefined) {
        if (lastPasses !== null) w.__passes.push(passes - lastPasses);
        lastPasses = passes;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, c.noWorkerApi ?? false);
  if (c.fourG) await onFourG(page);
  else if (c.cpu && c.cpu > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: c.cpu });
  }
  await page.goto(`${town.url}${path}`);
  if (c.wait !== false) await waitForReady(page, 120_000);
  const marks = await page.evaluate(() => ({
    first: performance.getEntriesByName("opentown:street-ready")[0]?.startTime ?? -1,
    built: performance.getEntriesByName("opentown:detail-built")[0]?.startTime ?? -1,
    draws:
      (performance.getEntriesByName("opentown:detail-built")[0] as PerformanceMark | undefined)?.detail
        ?.drawsSinceLastDetail ?? null,
    longest: (window as unknown as { __longest: number }).__longest,
    early: performance
      .getEntriesByType("resource")
      .filter(
        (e) => e.startTime <= (performance.getEntriesByName("opentown:street-ready")[0]?.startTime ?? -1),
      )
      .map((e) => new URL(e.name).pathname),
    error: window.__opentown?.error,
  }));
  expect(marks.error).toBeUndefined();
  return {
    page,
    firstMs: marks.first,
    builtMs: marks.built,
    longestMs: marks.longest,
    drawsAfterLastDetail: marks.draws,
    beforeFirstPicture: marks.early,
    errors,
  };
}

/** The paths (on this site) of every file the live release names: its manifest, its pyramid manifest and all they list. */
async function releaseFiles(): Promise<Set<string>> {
  const get = async (url: string) => (await fetch(`${town.url}${url}`)).json() as Promise<unknown>;
  const urlsIn = (x: unknown, out: string[] = []): string[] => {
    if (Array.isArray(x)) for (const v of x) urlsIn(v, out);
    else if (x && typeof x === "object")
      for (const [k, v] of Object.entries(x)) {
        if (k === "url" && typeof v === "string") out.push(v);
        else urlsIn(v, out);
      }
    return out;
  };
  const live = (await get("/data/testville/live.json")) as { manifest: { url: string } };
  const manifest = (await get(`/data/${live.manifest.url}`)) as { pyramid?: { url: string } };
  const files = [live.manifest.url, ...urlsIn(manifest)];
  if (manifest.pyramid) files.push(...urlsIn(await get(`/data/${manifest.pyramid.url}`)));
  return new Set(files.map((u) => `/data/${u}`));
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

test("the first picture is drawn before the page says ready, and nothing is left to build at ready", async () => {
  // The small area opens from the tile pyramid like the whole town: its first picture comes first, and ready says the
  // squares round the walker are in. Breaks if ready comes before the first picture, or with detail still to build.
  const opened = await open(`${COUNTED}&firstframems=0`);
  try {
    expect(opened.firstMs).toBeGreaterThan(0);
    expect(await opened.page.evaluate(() => window.__opentown!.detailLeft!())).toBe(0);
    expect((await counted(opened.page)).triangles).toBeGreaterThan(0);
    expect(opened.errors).toEqual([]);
  } finally {
    await opened.page.close();
  }
}, 180_000);

test("before the first picture the page asks for its own page, script and style and the town's data files, and no others", async () => {
  // Breaks if the worker script, the sky, the showcase or any other file joins the first picture's download.
  const { page, beforeFirstPicture, errors } = await open("/testville");
  try {
    // The files the release itself names: its own manifest, its pyramid manifest and every file they list. A file of
    // the town's data that no release names is "other", so a stray blob cannot join the first picture unnoticed.
    const named = await releaseFiles();
    const kind = (path: string) =>
      path === "/testville"
        ? "page"
        : /^\/assets\/(?!chunk-worker)[^/]+\.(js|css)$/.test(path)
          ? "shell"
          : path === "/data/testville/live.json" || named.has(path)
            ? "data"
            : "other";
    const others = beforeFirstPicture.filter((p) => kind(p) === "other");
    printTable(
      `asked for before the first picture: ${beforeFirstPicture.length} files\n${beforeFirstPicture.join("\n")}`,
    );
    expect(others).toEqual([]);
    expect(beforeFirstPicture.some((p) => p.endsWith("/live.json"))).toBe(true);
    expect(beforeFirstPicture.some((p) => kind(p) === "shell")).toBe(true);
    // The worker starts once the first picture is out, so it is there by the time the page is ready.
    expect(page.workers().length).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 120_000);

test("the page works with no worker: it opens, says ready and draws", async () => {
  const withWorker = await open(`${COUNTED}&firstframems=0`);
  const without = await open(`${COUNTED}&firstframems=0`, { noWorkerApi: true });
  try {
    expect(without.errors).toEqual([]);
    expect(without.firstMs).toBeGreaterThan(0);
    expect((await counted(without.page)).triangles).toBeGreaterThan(0);
    expect(await without.page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    expect(withWorker.errors).toEqual([]);
  } finally {
    await withWorker.page.close();
    await without.page.close();
  }
}, 180_000);

test("a tap right after the page says it is ready opens the building and says where each fact came from", async () => {
  const { page } = await open(`/testville?firstframems=0&${HOUSE_QUERY}`);
  try {
    await tapHouse(page);
    expect(await page.locator("#inspect").innerText()).toContain("Door and walk are estimated");
  } finally {
    await page.close();
  }
}, 120_000);

test("on a simulated 4G phone with nothing cached the first picture time is printed", async () => {
  const phone = await open("/testville?perf=1", { cpu: 4, fourG: true });
  try {
    // Printed, not gated: a headless machine's time says little about a phone.
    printTable(`4G, nothing cached, CPU slowed 4x: first picture ${Math.round(phone.firstMs)} ms`);
    expect(phone.firstMs).toBeGreaterThan(0);
  } finally {
    await phone.page.close();
  }
}, 180_000);

test("the first picture and the longest task with the CPU slowed 4x, before and after", async () => {
  // Before: the page told to wait for everything ahead of the first frame, with no worker (the town streams either way,
  // so this row shows what that wait costs). After: the page as it opens.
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

test("walking from the first frame draws at most once each animation frame; ready comes once the walk stops", async () => {
  const { page } = await open("/testville?perf=1&firstframems=0", { wait: false });
  try {
    // The walk starts as the first frame lands and runs through the squares coming in.
    await page.waitForFunction(() => performance.getEntriesByName("opentown:street-ready").length > 0, null, {
      timeout: 120_000,
    });
    const from = await page.evaluate(() => (window as unknown as { __gaps: number[] }).__gaps.length);
    await page.keyboard.down("w");
    // Draws are counted from a few frames into the walk: a still frame may take a second pass to measure.
    await page.waitForFunction(
      () => (window as unknown as { __passes: number[] }).__passes.length > 0,
      null,
      { timeout: 120_000 },
    );
    const passesFrom = await page.evaluate(
      () => (window as unknown as { __passes: number[] }).__passes.length + 3,
    );
    await page.waitForFunction(
      (n) => (window as unknown as { __gaps: number[] }).__gaps.length > n + 60,
      from,
      { timeout: 120_000 },
    );
    // Read while the key is still held: a still frame after the key-up may take a second measuring pass.
    const passes = await page.evaluate(
      (n) => (window as unknown as { __passes: number[] }).__passes.slice(n),
      passesFrom,
    );
    const gaps = await page.evaluate(
      (n) => (window as unknown as { __gaps: number[] }).__gaps.slice(n),
      from,
    );
    await page.keyboard.up("w");
    printTable(`walk: ${passes.length} animation frames, at most ${Math.max(...passes)} draw in one`);
    // The walk runs through the build: no animation frame has two draws, and the walk was long enough to mean something.
    expect(passes.length).toBeGreaterThan(30);
    expect(Math.max(...passes)).toBeLessThanOrEqual(1);
    // Printed, not gated.
    printTable(`recorded walk: ${gaps.length} frames, the longest ${Math.round(Math.max(...gaps))} ms`);
    expect(gaps.length).toBeGreaterThan(60);
    // Standing still, the town comes to rest and the page says ready with nothing left to build.
    await waitForReady(page, 120_000);
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    expect(await page.evaluate(() => window.__opentown!.detailLeft!())).toBe(0);
  } finally {
    await page.close();
  }
}, 240_000);

/** The files of the town's rough houses and streets: the tile files, held or refused by the test. */
const TILE_FILES = "**/*.bin";

test("with the first houses' files held back the page keeps its loading picture, says the line is slow, and shows the houses once they are drawn", async () => {
  const page = await town.browser.newPage(PHONE);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  let heldCount = 0;
  await page.route(TILE_FILES, async (route) => {
    heldCount++;
    await held;
    await route.continue();
  });
  try {
    // The page's own 10 seconds are set short (`slow_ms`), so nothing waits them out; that the gate never gives up on a
    // slow line, however long, is held by the gate's unit test.
    await page.goto(`${town.url}/testville?slow_ms=300`);
    for (let waited = 0; heldCount === 0; waited += 100) {
      if (waited > 60_000) throw new Error("the page never asked for a tile file");
      await new Promise((r) => setTimeout(r, 100));
    }
    const cover = page.locator("#cover");
    // Past the slow line the picture says so; it is still the loading picture, never the land alone.
    await page.waitForFunction(
      () => document.getElementById("cover-text")?.textContent?.includes("slow"),
      null,
      { timeout: 30_000 },
    );
    expect(await cover.isVisible()).toBe(true);
    expect(await page.evaluate(() => window.__opentown?.ready === true)).toBe(false);
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    release();
    await waitForReady(page, 120_000);
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    expect(await cover.isVisible()).toBe(false);
  } finally {
    await page.close();
  }
}, 180_000);

test("with the first houses' files refused the page says it could not load them and offers Try again", async () => {
  const page = await town.browser.newPage(PHONE);
  await page.route(TILE_FILES, (route) => route.fulfill({ status: 503, body: "" }));
  try {
    // Short waits between the tries, so the test does not wait out the real ones.
    await page.goto(`${town.url}/testville?retry_waits_ms=10,10`);
    await page.waitForFunction(() => window.__opentown?.error, null, { timeout: 60_000 });
    const cover = page.locator("#cover");
    expect(await cover.isVisible()).toBe(true);
    expect(await page.locator("#cover-text").innerText()).toContain("could not be loaded");
    const again = page.getByRole("button", { name: "Try again" });
    expect(await again.isVisible()).toBe(true);
    // Try again asks the town for its files afresh.
    await page.unroute(TILE_FILES);
    await again.click();
    await waitForReady(page, 120_000);
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  } finally {
    await page.close();
  }
}, 180_000);
