// Every address in docs/links.md that works opens its place in a fresh page at phone size, and the address follows
// the page: back closes a card a tap opened, a walk adds no step, and a thing, area or town that is not there says so.
// Runs on the invented town. Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraSpec, projector, ViewReport } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { distanceToCell } from "../../engine/src/streaming/near";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const SPEC = CameraSpec.parse(JSON.parse(CAMERA));
// Squares are 200 m and the invented town is smaller than the usual reach, so the page is told a short one.
const SQUARE_M = 200;
const REACH_M = 20;
const SAID_NOTHING_HERE = "This place isn't available right now.";

let db: TestDb;
let out: string;
/** The temporary folders the test made besides the site: removed with it. */
const temporary: string[] = [];
let server: ReturnType<typeof serve>;
let browser: Browser;
let base: string;

beforeAll(async () => {
  db = await freshDatabase("links");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-links-"));
  process.env.DATABASE_URL = db.url;
  // Squares of 200 m, as a real town has: only those get their street when a town streams.
  const squares = mkdtempSync(join(tmpdir(), "opentown-links-squares-"));
  temporary.push(squares);
  writeFileSync(
    join(squares, "pack.json"),
    JSON.stringify({
      name: "zz-links-squares",
      version: "1.0.0",
      kind: "layer",
      title: "Squares of 200 m (invented)",
      applies_to: { towns: "*" },
      precedence: 200,
      settings: { "publish.chunk_size_m": 200 },
    }),
  );
  // The town's one area is a few houses wide, inside a single square. A second, wide one holds both where its page opens
  // and buildings in squares that spot does not load, as a whole town's area does.
  const wide = mkdtempSync(join(tmpdir(), "opentown-links-wide-"));
  temporary.push(wide);
  writeFileSync(
    join(wide, "pack.json"),
    JSON.stringify({
      name: "zz-links-wide",
      version: "1.0.0",
      kind: "area",
      title: "Far buildings (invented)",
      town_id: "zz-qq-testville",
      areas: [
        {
          slug: "wide",
          title: "Wide",
          select: { layer: "addresses", where: { "address.number": { between: [1, 99] } }, buffer_m: 30 },
          published: true,
          // Its page opens at the west end, so the buildings at the east end stand in squares that spot does not load.
          start_camera: { ...SPEC, position: { ...SPEC.position, e: SPEC.position.e - 400 } },
        },
      ],
    }),
  );
  await buildSite({ out, packs: [...PACKS, squares, wide] });
  server = serve(out, 0);
  base = `http://localhost:${server.port}`;
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const dir of [out, ...temporary]) if (dir) rmSync(dir, { recursive: true, force: true });
}, 60_000);

/** A fresh page at phone size, opened at an address and waited until the page says it is ready. */
async function open(path: string, asked?: string[], record = false): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  // `record` keeps every usage event, with whether the cover had lifted when it went out.
  if (record)
    await page.addInitScript(() => {
      const seen: unknown[] = [];
      (window as unknown as { __usage: unknown[] }).__usage = seen;
      // A watcher's callback runs as soon as the task that lifted the cover yields, so an event sent
      // in that same task is seen before it has run, and one sent after any later wait is seen after.
      let liftSeen = false;
      new MutationObserver((changes) => {
        for (const c of changes)
          if ((c.target as HTMLElement).id === "cover" && (c.target as HTMLElement).hidden) liftSeen = true;
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
      window.addEventListener("opentown:usage", (e) =>
        seen.push({
          ...(e as CustomEvent).detail,
          coverGone: document.getElementById("cover")?.hidden ?? false,
          // True when the event went out after the task that lifted the cover had already finished.
          later: liftSeen,
        }),
      );
    });
  page.on("request", (r) => asked?.push(r.url()));
  await page.goto(`${base}${path}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  return page;
}

/** The distance from a point (local metres) to the nearest centre line of the invented town's streets. */
function metresFromStreets(origin: { lon: number; lat: number; h_m: number }, e: number, n: number): number {
  const frame = projector(origin);
  const file = JSON.parse(
    readFileSync(join(ROOT, "tests/fixtures/packs/zz-testville/data/streets.geojson"), "utf8"),
  ) as { features: { geometry: { coordinates: [number, number][] } }[] };
  let least = Number.POSITIVE_INFINITY;
  for (const f of file.features) {
    const line = f.geometry.coordinates.map((c) => frame.toLocal(c[0], c[1]));
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const [dx, dy] = [b[0]! - a[0]!, b[1]! - a[1]!];
      const t = Math.max(0, Math.min(1, ((e - a[0]!) * dx + (n - a[1]!) * dy) / (dx * dx + dy * dy || 1)));
      least = Math.min(least, Math.hypot(e - (a[0]! + t * dx), n - (a[1]! + t * dy)));
    }
  }
  return least;
}

const visible = (page: Page, id: string) => page.evaluate((i) => !document.getElementById(i)!.hidden, id);
const report = async (page: Page) =>
  ViewReport.parse(await page.evaluate(() => JSON.parse(JSON.stringify(window.__opentown!.report!()))));
const search = async (page: Page) => new URLSearchParams(await page.evaluate(() => location.search));

/** Taps the things in view, one by one, until a card opens; returns the page with it open. */
async function tapOpensCard(page: Page): Promise<void> {
  for (const t of (await report(page)).things) {
    const x = t.box.x + t.box.w / 2;
    const y = t.box.y + t.box.h / 2;
    await page.mouse.click(x, y);
    try {
      await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 3000 });
      // A plain single house only: a tapped window or side of a shared house titles the card by the tap, which a link lacks.
      const plain = await page.evaluate(
        () =>
          document.getElementById("inspect-part")!.hidden &&
          document.querySelectorAll("#inspect-homes li").length <= 1,
      );
      if (plain) return;
    } catch {
      // Not a building, or the tap landed mid-draw: the next thing.
    }
  }
  throw new Error("no thing in view opened a card");
}

test("each address that works opens its place in a fresh page at phone size", async () => {
  // A card's id and title come from a tap, so the link is proven against what a visitor sees.
  const first = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  await tapOpensCard(first);
  const id = (await search(first)).get("thing")!;
  const title = await first.locator("#inspect-title").innerText();
  expect(id).not.toBe("");
  expect(title).not.toBe("");
  await first.close();

  const list = await open("/");
  expect(await visible(list, "index")).toBe(true);
  expect(await list.locator("#towns a").first().getAttribute("href")).toBe("/testville");

  const town = await open("/testville");
  expect(await visible(town, "town")).toBe(true);
  expect(await town.locator("#town-name").innerText()).not.toBe("");

  const area = await open("/testville/main");
  expect(await area.locator("#area-title").innerText()).not.toBe("");

  const spot = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  const r = await report(spot);
  expect(Math.abs(r.place.east_m - SPEC.position.e)).toBeLessThan(0.01);
  expect(Math.abs(r.place.heading_deg - SPEC.yaw_deg)).toBeLessThan(0.1);

  const map = await open("/testville?view=map");
  expect((await report(map)).lens.mode).toBe("map");

  const card = await open(`/testville?thing=${encodeURIComponent(id)}`);
  expect(await visible(card, "inspect")).toBe(true);
  expect(await card.locator("#inspect-title").innerText()).toBe(title);

  const withCamera = await open(
    `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1&thing=${encodeURIComponent(id)}`,
  );
  expect(await visible(withCamera, "inspect")).toBe(true);
  expect(Math.abs((await report(withCamera)).place.east_m - SPEC.position.e)).toBeLessThan(0.01);

  const panel = await open("/testville?panel=sources");
  expect(await panel.evaluate(() => (document.getElementById("credits") as HTMLDialogElement).open)).toBe(
    true,
  );

  const night = await open("/testville?light=dark&time=2026-01-15T22:00:00Z");
  expect((await report(night)).loaded.light).toBe("dark");

  const speed = await open("/testville?perf=1");
  expect(await visible(speed, "perf-box")).toBe(true);
}, 240_000);

test("back closes a card a tap opened, and a walk adds no step to the back button", async () => {
  const page = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  const before = await page.evaluate(() => history.length);
  await tapOpensCard(page);
  expect((await search(page)).get("thing")).not.toBeNull();
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  await page.goBack();
  await page.waitForFunction(() => document.getElementById("inspect")!.hidden);
  expect((await search(page)).get("thing")).toBeNull();

  // Walk for a moment: the address is not written while walking, and settles on the spot a second after.
  const steps = await page.evaluate(() => history.length);
  const from = await page.evaluate(() => location.search);
  // Read where the walker stands just before the key: an earlier tap may have sent it walking.
  await page.waitForTimeout(500);
  const [e0, n0] = await page.evaluate(() => window.__opentownWhere!());
  await page.keyboard.down("w");
  await page.waitForFunction(
    ([e, n]) => {
      const [e1, n1] = window.__opentownWhere!();
      return e1 !== e || n1 !== n;
    },
    [e0, n0],
  );
  await page.keyboard.up("w");
  expect(await page.evaluate(() => location.search)).toBe(from);
  await page.waitForFunction((was) => location.search !== was, from, { timeout: 10_000 });
  expect(await page.evaluate(() => history.length)).toBe(steps);
  const now = await page.evaluate(() => window.__opentownWhere!());
  const written = CameraSpec.parse(JSON.parse((await search(page)).get("camera")!));
  expect(Math.abs(written.position.e - now[0])).toBeLessThan(0.5);
}, 240_000);

test("closing a card with the cross after a walk leaves the address at the walker, and a streamed town opens a linked thing", async () => {
  const page = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  await tapOpensCard(page);
  const id = (await search(page)).get("thing")!;
  await page.keyboard.down("w");
  await page.waitForTimeout(800);
  await page.keyboard.up("w");
  await page.waitForTimeout(2000);
  await page.locator("#inspect .close").click();
  await page.waitForFunction(() => document.getElementById("inspect")!.hidden);
  await page.waitForFunction(() => !new URLSearchParams(location.search).has("thing"));
  const [e] = await page.evaluate(() => window.__opentownWhere!());
  const written = CameraSpec.parse(JSON.parse((await search(page)).get("camera")!));
  expect(Math.abs(written.position.e - e)).toBeLessThan(0.5);

  const streamed = await open(
    `/testville?stream_over=1&camera=${encodeURIComponent(CAMERA)}&exact=1&thing=${encodeURIComponent(id)}`,
  );
  // A streamed town brings its squares in after the first frame, which a box with no graphics card draws slowly.
  await streamed.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, {
    timeout: 90_000,
  });
  expect(await visible(streamed, "inspect")).toBe(true);
}, 240_000);

test("a page has no Time-lapse button at phone, sideways phone and wide sizes, streamed or opened whole", async () => {
  const sizes = [
    { width: 390, height: 669 },
    { width: 844, height: 390 },
    { width: 1280, height: 800 },
  ];
  const lapseButtons = (page: Page) => page.getByRole("button", { name: "Time-lapse", includeHidden: true });
  const streamed = await open(`/testville?stream_over=1&camera=${encodeURIComponent(CAMERA)}&exact=1`);
  // The bar is built once the release is read: wait for it, so a button that came with it would show.
  await streamed
    .getByRole("button", { name: "Through the years", includeHidden: true })
    .waitFor({ state: "attached", timeout: 90_000 });
  const whole = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  // A town opened whole has no time-lapse at all.
  expect(await whole.getByRole("button", { name: "Through the years", includeHidden: true }).count()).toBe(0);
  for (const page of [streamed, whole])
    for (const size of sizes) {
      await page.setViewportSize(size);
      expect({ size, count: await lapseButtons(page).count() }).toEqual({ size, count: 0 });
    }
}, 240_000);

test("a ?year= link opens the time-lapse on that year, and Close leaves the page clean", async () => {
  const page = await open(`/testville?stream_over=1&camera=${encodeURIComponent(CAMERA)}&exact=1&year=2020`);
  const slider = page.getByRole("slider", { name: "Year" });
  await slider.waitFor({ timeout: 90_000 });
  const stick = () => page.evaluate(() => getComputedStyle(document.getElementById("stick")!).display);
  // The bar owns the bottom while open.
  expect(await stick()).toBe("none");
  await page.waitForFunction(() => new URLSearchParams(location.search).get("year") === "2020");
  // The invented town has no past, so the slider has no range to move over and stays still.
  expect(await slider.isDisabled()).toBe(true);

  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForFunction(() => !new URLSearchParams(location.search).has("year"));
  await slider.waitFor({ state: "hidden" });
  expect(await stick()).not.toBe("none");
  expect(await page.getByRole("button", { name: "Time-lapse", includeHidden: true }).count()).toBe(0);
  expect(await page.evaluate(() => document.body.classList.contains("timelapse-open"))).toBe(false);
}, 240_000);

test("on a sideways phone the speed table and its copy button stay clear of the map button, the mode switcher and the stick", async () => {
  const page = await open("/testville?perf=1&stream_over=1");
  await page
    .getByRole("button", { name: "Through the years", includeHidden: true })
    .waitFor({ state: "attached", timeout: 90_000 });
  await page.waitForFunction(() => getComputedStyle(document.getElementById("perf-box")!).display !== "none");
  for (const { width, height } of [
    { width: 480, height: 320 },
    { width: 533, height: 320 },
    { width: 568, height: 320 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(() => {
      const r = (e: Element | null) => e!.getBoundingClientRect();
      const box = r(document.getElementById("perf-box"));
      const copy = r(document.getElementById("perf-copy"));
      const hit = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const others = ["view-switch", "mode-switch", "stick"].map((id) => r(document.getElementById(id)));
      return {
        box: others.map((o) => hit(box, o)),
        copy: others.map((o) => hit(copy, o)),
        copyInside: copy.top >= box.top && copy.bottom <= box.bottom + 0.5,
      };
    });
    expect({ width, height, ...result }).toEqual({
      width,
      height,
      box: [false, false, false],
      copy: [false, false, false],
      copyInside: true,
    });
  }
  // With the row of modes open, the table stands clear of its buttons too.
  await page.locator("#mode-open").click();
  for (const { width, height } of [
    { width: 568, height: 320 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(() => {
      // A real town can list up to six ways: pad the row to six buttons so its widest case is measured.
      const menu = document.getElementById("mode-menu")!;
      while (menu.children.length < 6) menu.append(menu.children[0]!.cloneNode(true));
      const box = document.getElementById("perf-box")!.getBoundingClientRect();
      const row = menu.getBoundingClientRect();
      const tappable = [...menu.children].map((b) => {
        const at = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
      });
      return {
        overlap: box.left < row.right && box.right > row.left && box.top < row.bottom && box.bottom > row.top,
        tappable: tappable.every(Boolean),
      };
    });
    expect({ width, height, ...result }).toEqual({ width, height, overlap: false, tappable: true });
  }
  await page.evaluate(() => {
    const action = document.getElementById("action")!;
    action.textContent = "Leave boat";
    action.hidden = false;
  });
  for (const { width, height } of [
    { width: 390, height: 640 },
    { width: 375, height: 553 },
  ]) {
    await page.setViewportSize({ width, height });
    const upright = await page.evaluate(() => {
      const r = (e: Element | null) => e!.getBoundingClientRect();
      const action = r(document.getElementById("action"));
      const box = r(document.getElementById("perf-box"));
      const copy = r(document.getElementById("perf-copy"));
      const hit = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return {
        box: hit(box, action),
        copy: hit(copy, action),
        copyInside: copy.top >= box.top && copy.bottom <= box.bottom + 0.5,
      };
    });
    expect({ width, height, ...upright }).toEqual({
      width,
      height,
      box: false,
      copy: false,
      copyInside: true,
    });
  }
}, 240_000);

test("on a sideways phone the walk hint stays clear of the map button, the mode switcher and the stick", async () => {
  const page = await open("/testville?stream_over=1");
  await page
    .getByRole("button", { name: "Through the years", includeHidden: true })
    .waitFor({ state: "attached", timeout: 90_000 });
  await page.waitForFunction(() => document.getElementById("hint")!.textContent !== "");
  for (const { width, height } of [
    { width: 480, height: 320 },
    { width: 533, height: 320 },
    { width: 568, height: 320 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width, height });
    const hits = await page.evaluate(() => {
      const r = (e: Element | null) => e!.getBoundingClientRect();
      const hint = r(document.getElementById("hint"));
      return ["view-switch", "mode-switch", "stick"]
        .map((id) => r(document.getElementById(id)))
        .map((o) => hint.left < o.right && hint.right > o.left && hint.top < o.bottom && hint.bottom > o.top);
    });
    expect({ width, height, hits }).toEqual({ width, height, hits: [false, false, false] });
  }
  // With the row of modes open, the hint stands clear of its buttons too.
  await page.locator("#mode-open").click();
  for (const { width, height } of [
    { width: 568, height: 320 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(() => {
      // A real town can list up to six ways: pad the row to six buttons so its widest case is measured.
      const menu = document.getElementById("mode-menu")!;
      while (menu.children.length < 6) menu.append(menu.children[0]!.cloneNode(true));
      const hint = document.getElementById("hint")!.getBoundingClientRect();
      const row = menu.getBoundingClientRect();
      const tappable = [...menu.children].map((b) => {
        const at = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
      });
      return {
        overlap:
          hint.left < row.right && hint.right > row.left && hint.top < row.bottom && hint.bottom > row.top,
        tappable: tappable.every(Boolean),
      };
    });
    expect({ width, height, ...result }).toEqual({ width, height, overlap: false, tappable: true });
  }
}, 240_000);

test("a thing, an area and a town that are not there say so, and the last two give the way home", async () => {
  const thing = await open("/testville?thing=no-such-thing");
  // Said once everything the page asked for is in, a moment after the town shows.
  await thing.waitForFunction(
    (said) => document.getElementById("hint")!.textContent === said,
    SAID_NOTHING_HERE,
  );
  expect(await visible(thing, "inspect")).toBe(false);
  // The town still opens.
  expect(await visible(thing, "town")).toBe(true);

  const area = await open("/testville/no-such-area");
  expect(await area.locator("#missing-text").innerText()).toBe("This area isn't here.");
  expect(await area.locator("#missing a").getAttribute("href")).toBe("/");

  const town = await open("/no-such-town");
  expect(await town.locator("#missing-text").innerText()).toBe("This town isn't here.");
  expect(await town.locator("#missing a").getAttribute("href")).toBe("/");
}, 240_000);

test("a link with only a far building's id opens on the street in front of it, its whole front above the card, as fast as the town, asking for nothing round the usual spot; a page with no thing= reads no spot file", async () => {
  // The release's own files say which published building is farthest from where the page opens.
  const data = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const release = data(data("testville/live.json").manifest.url);
  const { spots } = data(release.pyramid.url) as {
    spots: { chars: number; shards: Record<string, { url: string }> };
  };
  const start = release.areas.find((a: { slug: string }) => a.slug === "wide").start_camera.position;
  const all: Record<string, [number, number]> = {};
  for (const ref of Object.values(spots.shards)) Object.assign(all, data(ref.url));
  const reach = (at: [number, number]) => Math.hypot(at[0] - start.e, at[1] - start.n);
  const [far, [e, n]] = Object.entries(all).sort(([, a], [, b]) => reach(b) - reach(a))[0]!;
  // In a square out of reach of the opening spot, or this proves nothing.
  const cell: [number, number] = [Math.floor(e / SQUARE_M), Math.floor(n / SQUARE_M)];
  expect(distanceToCell(start.e, start.n, cell, SQUARE_M)).toBeGreaterThan(REACH_M);
  const isSpotFile = (u: string) => Object.values(spots.shards).some((r) => u.endsWith(r.url));

  // The invented town has nothing in the square its page opens in, so one street file is listed there: a page that
  // opens at the usual spot must ask for it, one that opens at the far house must not.
  const usualCell = `${Math.floor(start.e / SQUARE_M)}_${Math.floor(start.n / SQUARE_M)}`;
  expect(release.chunks.some((c: { id: string }) => c.id.split("@")[0] === usualCell)).toBe(false);
  const USUAL_FILE = "blobs/usual-square.json";
  const model = release.chunks.find((c: { layers: object }) => "streets" in c.layers);
  const streets = { ...model.layers.streets, url: USUAL_FILE };
  const listed = {
    ...release,
    chunks: [...release.chunks, { ...model, id: usualCell, layers: { streets } }],
    areas: release.areas.map((a: { slug: string; chunks: string[] }) =>
      a.slug === "wide" ? { ...a, chunks: [...a.chunks, usualCell] } : a,
    ),
  };
  const openWide = async (query: string, asked: string[]): Promise<Page> => {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
    await page.route(`**/${data("testville/live.json").manifest.url}`, (route) =>
      route.fulfill({ json: listed }),
    );
    await page.route(`**/${USUAL_FILE}`, (route) => route.fulfill({ json: data(model.layers.streets.url) }));
    page.on("request", (r) => asked.push(r.url()));
    await page.goto(`${base}/testville/wide?stream_over=1&stream_reach=${REACH_M}${query}`);
    return page;
  };
  const asksForUsual = (asked: string[]) => asked.some((u) => u.endsWith(USUAL_FILE));

  const plain: string[] = [];
  const noThing = await openWide("", plain);
  await noThing.waitForFunction(() => window.__opentown?.ready);
  for (let k = 0; k < 150 && !asksForUsual(plain); k++) await noThing.waitForTimeout(200);
  expect(asksForUsual(plain)).toBe(true);
  expect(plain.filter(isSpotFile)).toEqual([]);
  await noThing.close();

  // How long the town itself takes to draw that house, on a page whose link puts the walker beside it. `ready` is no
  // measure of it: a streamed page says it before any street is in.
  const beside = { position: { e, n: n - 36, u: 2 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 62 };
  const besideAt = Date.now();
  const byCamera = await openWide(`&camera=${encodeURIComponent(JSON.stringify(beside))}`, []);
  await byCamera.waitForFunction(
    (id) => window.__opentown?.ready && window.__opentown.report!().things.some((t) => t.id === id),
    far,
    { timeout: 150_000, polling: 100 },
  );
  const townMs = Date.now() - besideAt;
  await byCamera.close();

  const asked: string[] = [];
  const startedAt = Date.now();
  const linked = await openWide(`&thing=${encodeURIComponent(far)}`, asked);
  await linked.waitForFunction(
    () => !document.getElementById("inspect")!.hidden || window.__opentown?.error,
    null,
    { timeout: 150_000 },
  );
  const cardMs = Date.now() - startedAt;
  console.log(
    `the card of the farthest house opened at ${cardMs} ms; the town draws that house in ${townMs} ms`,
  );
  expect(await linked.evaluate(() => window.__opentown?.error)).toBeUndefined();
  // The card does not wait for the walker: it goes in front of the house once the squares round it are built (its
  // street and its neighbours may lie in a square that comes after the house's own), so the spot is the same one the
  // whole town gives. Until then the eye is at the house's middle, with the box filling the screen.
  await linked.waitForFunction(
    (id) => {
      const t = window.__opentown!.report!().things.find((x) => x.id === id);
      const top = document.getElementById("inspect")!.getBoundingClientRect().top;
      return !!t && t.box.y > 1 && t.box.y + t.box.h <= top && t.box.x > 1 && t.box.x + t.box.w < 389;
    },
    far,
    { timeout: 150_000, polling: 100 },
  );
  expect(cardMs).toBeLessThanOrEqual(townMs * 1.5);
  expect(asked.filter(isSpotFile).length).toBe(1);
  const seen = await report(linked);
  const thing = seen.things.find((t) => t.id === far);
  expect(thing).toBeDefined();
  // The whole front is in view, above the card, and not pressed to the edge of the screen.
  const cardTop = await linked.evaluate(
    () => document.getElementById("inspect")!.getBoundingClientRect().top,
  );
  expect(thing!.box.x).toBeGreaterThan(1);
  expect(thing!.box.x + thing!.box.w).toBeLessThan(389);
  expect(thing!.box.y).toBeGreaterThan(1);
  expect(thing!.box.y + thing!.box.h).toBeLessThanOrEqual(cardTop);
  const [we, wn] = await linked.evaluate(() => window.__opentownWhere!());
  expect(Math.hypot(we! - e, wn! - n)).toBeLessThan(REACH_M + SQUARE_M);
  // Nothing of the usual opening square is asked for.
  expect(asksForUsual(asked)).toBe(false);
  // The walker stands on the street in front of the house, or straight across it when the street is too close for the
  // whole front to fit: somewhere from the walker to the house there is a centre line of the town's streets.
  const between = Array.from({ length: 101 }, (_, k) =>
    metresFromStreets(release.frame.origin, we! + ((e - we!) * k) / 100, wn! + ((n - wn!) * k) / 100),
  );
  expect(Math.min(...between)).toBeLessThan(1);
  await linked.close();

  // An id no file holds (a hidden building's is the same: see the privacy test) gets the same sentence as before.
  const unknown = await open(
    `/testville/wide?stream_over=1&stream_reach=${REACH_M}&thing=${encodeURIComponent(`${far.slice(0, spots.chars)}-not-published`)}`,
  );
  await unknown.waitForFunction(
    (said) => document.getElementById("hint")!.textContent === said,
    SAID_NOTHING_HERE,
    {
      timeout: 150_000,
    },
  );
  expect(await visible(unknown, "inspect")).toBe(false);
}, 480_000);

/**
 * Opens the far house's link with a saved place waiting in the list. The files the page asks for are held as the
 * test says, so the wait for the far house is in the state the test wants when it picks the place.
 */
async function openFarLink(opts: {
  /** The page's wait for the far house, in milliseconds (its own is 60 s). */
  waitMs: number;
  place: (far: { e: number; n: number }, start: { e: number; n: number }) => CameraSpec;
  /** The first read of the file that says where the house stands fails, so the page opens at the usual spot and asks again. */
  failFirstSpotRead?: boolean;
  /** The second read of that file is held. */
  holdSecondSpotRead?: boolean;
  /** Every street file asked for after the read that counts is held: the far square's files are slow. */
  holdAfterSpot?: boolean;
}) {
  const data = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const release = data(data("testville/live.json").manifest.url);
  const { spots } = data(release.pyramid.url) as { spots: { shards: Record<string, { url: string }> } };
  const start = release.areas.find((a: { slug: string }) => a.slug === "wide").start_camera.position;
  const all: Record<string, [number, number]> = {};
  for (const ref of Object.values(spots.shards)) Object.assign(all, data(ref.url));
  const reach = (at: [number, number]) => Math.hypot(at[0] - start.e, at[1] - start.n);
  const [far, [fe, fn]] = Object.entries(all).sort(([, a], [, b]) => reach(b) - reach(a))[0]!;
  const isSpotFile = (u: string) => Object.values(spots.shards).some((r) => u.endsWith(r.url));
  const wideArea = release.areas.find((a: { slug: string }) => a.slug === "wide");
  const streetFiles = (
    [...release.chunks, ...(wideArea.index ? data(wideArea.index.url) : [])] as {
      layers: Record<string, { url: string }>;
      ground?: { url: string };
    }[]
  ).flatMap((c) => [...Object.values(c.layers).map((l) => l.url), ...(c.ground ? [c.ground.url] : [])]);
  const isStreetFile = (u: string) => streetFiles.some((f) => u.endsWith(f));

  const picked = opts.place({ e: fe, n: fn }, start);
  const list = { places: [{ id: "b", name: "B", camera: picked, view: "street" }], openId: null };
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  await page.addInitScript(
    (l) => localStorage.setItem("opentown.saved-places.testville", JSON.stringify(l)),
    list,
  );
  // The street files are held from the read of the spot file that the page acts on: the second when the first fails.
  const holdFromRead = opts.failFirstSpotRead ? 2 : 1;
  let spotReads = 0;
  let letGo!: () => void;
  const gate = new Promise<void>((r) => (letGo = r));
  let asked!: () => void;
  const secondSpotRead = new Promise<void>((r) => (asked = r));
  let held = 0;
  await page.route("**/data/**", async (route) => {
    const url = route.request().url();
    if (isSpotFile(url)) {
      spotReads++;
      if (spotReads === 2) asked();
      if (spotReads === 1 && opts.failFirstSpotRead) return void (await route.abort().catch(() => {}));
      if (spotReads === 2 && opts.holdSecondSpotRead) await gate;
    } else if (spotReads >= holdFromRead && opts.holdAfterSpot && isStreetFile(url)) {
      held++;
      await gate;
    }
    await route.continue().catch(() => {});
  });
  const url = `${base}/testville/wide?stream_over=1&stream_reach=${REACH_M}&stream_wait=${opts.waitMs}&thing=${encodeURIComponent(far)}`;
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__opentown?.ready, null, { timeout: 60_000 });
  } catch (e) {
    letGo();
    await page.close();
    throw e;
  }
  return {
    page,
    far,
    start,
    fe,
    fn,
    picked,
    letGo,
    secondSpotRead,
    held: () => held,
    spotLoaded: () => page.waitForResponse((r) => isSpotFile(r.url())),
  };
}

type FarLink = Awaited<ReturnType<typeof openFarLink>>;

/** Waits until the walker is away from the usual spot, at the far house, and its far square's files are asked for (and held). */
async function walkerAtHouseAndFilesHeld(f: FarLink) {
  await f.page.waitForFunction(
    (s) => {
      const [e, n] = window.__opentownWhere!();
      return Math.hypot(e! - s.e, n! - s.n) > 50;
    },
    f.start,
    { timeout: 60_000 },
  );
  // The far square's files are asked for a few frames after the walker has moved.
  for (let waited = 0; f.held() === 0 && waited < 30_000; waited += 50)
    await new Promise((r) => setTimeout(r, 50));
  expect(f.held()).toBeGreaterThan(0);
  expect(await visible(f.page, "inspect")).toBe(false);
}

const sayingOf = (page: Page) => page.evaluate(() => document.getElementById("hint")!.textContent);

/** Picks the saved place from the list, as a visitor does. */
async function pickSavedPlace(page: Page) {
  await page.locator("#place-open").click();
  await page.locator(".places li .go").first().click();
  await page.waitForFunction(() => document.getElementById("places-list")!.hidden, null, {
    timeout: 10_000,
  });
}

/** The page's own opening spot. */
const atOpeningSpot = (_far: { e: number; n: number }, s: { e: number; n: number }): CameraSpec => ({
  ...SPEC,
  position: { ...SPEC.position, e: s.e, n: s.n },
});

/** A place 10 m west of the house, looking at it: its square is within reach of the house's own. */
const nextToHouse = (f: { e: number; n: number }): CameraSpec => ({
  ...SPEC,
  position: { ...SPEC.position, e: f.e - 10, n: f.n },
  yaw_deg: 90,
});

/** The house is among the things the page holds and in view: its square is in. */
const houseIsIn = (page: Page, id: string) =>
  page.waitForFunction(
    (want) => window.__opentown!.report!().things.some((t: { id: string }) => t.id === want),
    id,
    { timeout: 30_000 },
  );

const walkerAt = async (f: FarLink, at: { e: number; n: number }) => {
  const [e, n] = await f.page.evaluate(() => window.__opentownWhere!());
  return Math.hypot(e! - at.e, n! - at.n);
};

// Each `mine !== thingAsk` line of openLinkedThing in site/src/main.ts that a pick must reach has a test that fails
// without it: the loop that waits for the house (the first), the one after the second read of the spot file (the
// second), the loop that waits for the far square (the third). The wait is short where the test lets it run out, and
// long where it must not. A place out of reach of the house is not tested: the missing-place sentence the old wait
// would write is soon overwritten by the walking hint, so no test can see the difference.
const SHORT_WAIT_MS = 2500;
const LONG_WAIT_MS = 10_000;

test("picking a saved place within reach of the far house during the wait for the house ends it: no card opens when the house comes", async () => {
  const f = await openFarLink({ waitMs: LONG_WAIT_MS, holdAfterSpot: true, place: nextToHouse });
  try {
    await walkerAtHouseAndFilesHeld(f);
    expect(await sayingOf(f.page)).not.toBe(SAID_NOTHING_HERE);
    // The picked place is within reach of the house's square, or its files would never come.
    const cell: [number, number] = [Math.floor(f.fe / SQUARE_M), Math.floor(f.fn / SQUARE_M)];
    expect(distanceToCell(f.picked.position.e, f.picked.position.n, cell, SQUARE_M)).toBeLessThan(REACH_M);
    await pickSavedPlace(f.page);
    f.letGo();
    await houseIsIn(f.page, f.far);
    // The old wait looks again every 100 ms: give it a turn with the house loaded.
    await f.page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    expect(await visible(f.page, "inspect")).toBe(false);
    expect(await sayingOf(f.page)).not.toBe(SAID_NOTHING_HERE);
  } finally {
    f.letGo();
    await f.page.close();
  }
}, 120_000);

test("picking a saved place while the file that says where the house stands is read again and held, the walker does not go to the house", async () => {
  const f = await openFarLink({
    waitMs: SHORT_WAIT_MS,
    failFirstSpotRead: true,
    holdSecondSpotRead: true,
    place: atOpeningSpot,
  });
  try {
    // The page opened at the usual spot, gave up the first wait and asks again for where the house stands.
    await f.secondSpotRead;
    expect(await sayingOf(f.page)).not.toBe(SAID_NOTHING_HERE);
    await pickSavedPlace(f.page);
    const loaded = f.spotLoaded();
    f.letGo();
    await loaded;
    // Two frames on: the page has had its turn with the answer.
    await f.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await walkerAt(f, f.start)).toBeLessThan(1);
    expect(await visible(f.page, "inspect")).toBe(false);
  } finally {
    f.letGo();
    await f.page.close();
  }
}, 120_000);

test("picking a saved place within reach of the far house during the wait for its square ends it: no card opens when the square comes", async () => {
  const f = await openFarLink({
    waitMs: LONG_WAIT_MS,
    failFirstSpotRead: true,
    holdAfterSpot: true,
    place: nextToHouse,
  });
  try {
    // The page went to the house once the file said where it stands, and waits for the square's files.
    await walkerAtHouseAndFilesHeld(f);
    await pickSavedPlace(f.page);
    f.letGo();
    await houseIsIn(f.page, f.far);
    await f.page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    expect(await visible(f.page, "inspect")).toBe(false);
  } finally {
    f.letGo();
    await f.page.close();
  }
}, 120_000);

type Seen = { name: string; props: Record<string, number>; coverGone: boolean; later: boolean };
const usageSeen = (page: Page) => page.evaluate(() => (window as unknown as { __usage: Seen[] }).__usage);
const note = (page: Page) => page.evaluate(() => !document.getElementById("usage-note")!.hidden);
const mark = (page: Page, on: boolean) =>
  page.evaluate((v) => {
    if (v) document.documentElement.dataset.usage = "on";
    else delete document.documentElement.dataset.usage;
  }, on);

test("the page tells the listener what the visitor does: loaded once, a walk not a look, a card with no id, the dialog each time with its line only when marked", async () => {
  const page = await open(`/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`, undefined, true);
  // Loaded once, by the time the cover has lifted, with whole seconds only.
  const loaded = (await usageSeen(page)).filter((u) => u.name === "town_loaded");
  expect(loaded.length).toBe(1);
  expect(loaded[0]!.coverGone).toBe(true);
  // It goes out in the task that lifts the cover, not after the wait for the far detail.
  expect(loaded[0]!.later).toBe(false);
  expect(Object.keys(loaded[0]!.props)).toEqual(["seconds_to_load"]);
  expect(Number.isInteger(loaded[0]!.props.seconds_to_load)).toBe(true);

  // Dragging to look around is not a walk (the page checks the walker's place every quarter second).
  await page.mouse.move(195, 200);
  await page.mouse.down();
  await page.mouse.move(120, 200, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect((await usageSeen(page)).some((u) => u.name === "first_walk")).toBe(false);

  // A walk sends one, and a second walk sends no more.
  for (let i = 0; i < 2; i++) {
    await page.keyboard.down("w");
    await page.waitForTimeout(800);
    await page.keyboard.up("w");
  }
  const walks = (await usageSeen(page)).filter((u) => u.name === "first_walk");
  expect(walks.length).toBe(1);
  expect(Object.keys(walks[0]!.props)).toEqual(["seconds_since_load"]);

  // A card sends the count only: no id, no title, no address.
  await tapOpensCard(page);
  const id = (await search(page)).get("thing")!;
  const title = await page.locator("#inspect-title").innerText();
  const opened = (await usageSeen(page)).filter((u) => u.name === "building_opened");
  expect(opened.map((u) => u.props)).toEqual([{ buildings_opened: 1 }]);
  const all = JSON.stringify(await usageSeen(page));
  expect(all).not.toContain(id);
  expect(all).not.toContain(title);

  // The dialog by click, without then with the mark; the line follows the mark each time.
  const dialogOpen = () =>
    page.evaluate(() => (document.getElementById("credits") as HTMLDialogElement).open);
  const credits = async () => (await usageSeen(page)).filter((u) => u.name === "credits_opened");
  await page.click("#credits-open");
  expect(await note(page)).toBe(false);
  expect((await credits()).length).toBe(1);
  expect(Object.keys((await credits())[0]!.props)).toEqual([]);
  await page.goBack();
  await page.waitForFunction(() => !(document.getElementById("credits") as HTMLDialogElement).open);
  // Let the close event of the dialog run before forward opens it again.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  await mark(page, true);
  // Forward opens it again with the mark now set.
  await page.goForward();
  await page.waitForFunction(() => (document.getElementById("credits") as HTMLDialogElement).open);
  expect(await dialogOpen()).toBe(true);
  expect(await note(page)).toBe(true);
  expect((await credits()).length).toBe(2);
  await page.close();

  // By an address, with and without the mark set while the town loads.
  for (const on of [false, true]) {
    const linked = await browser.newPage({ viewport: { width: 390, height: 640 } });
    await linked.addInitScript((v) => {
      (window as unknown as { __usage: unknown[] }).__usage = [];
      window.addEventListener("opentown:usage", (e) =>
        (window as unknown as { __usage: unknown[] }).__usage.push((e as CustomEvent).detail),
      );
      // The script runs before the page has a root element: set the mark the moment one exists.
      const setMark = () => {
        if (!document.documentElement) return false;
        document.documentElement.dataset.usage = "on";
        return true;
      };
      if (v && !setMark()) {
        const watch = new MutationObserver(() => setMark() && watch.disconnect());
        watch.observe(document, { childList: true });
      }
    }, on);
    await linked.goto(`${base}/testville?panel=sources`);
    await linked.waitForFunction(() => window.__opentown?.ready, null, { timeout: 60_000 });
    expect(await note(linked)).toBe(on);
    const seen = (await usageSeen(linked)).filter((u) => u.name === "credits_opened");
    expect(seen.length).toBe(1);
    await linked.close();
  }
}, 240_000);
