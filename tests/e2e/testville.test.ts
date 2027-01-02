// The steel thread end to end on the invented town: an empty database to a served, walkable site,
// a deterministic headless render that matches its golden image, and a second data layer added
// with nothing but a pack folder.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type APIResponse, type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { connect } from "../../core/src/db";
import { pointInRing } from "../../core/src/estimators/entrances";
import { publishTown } from "../../core/src/publish";
import { resolveTown } from "../../core/src/resolve";
import { localStore } from "../../core/src/store";
import { syncPacks } from "../../core/src/sync";
import { inspectFeature } from "../../engine/src/inspect";
import { serve } from "../../scripts/serve";
import { walk } from "../../scripts/walk-smoothness";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { isRoadGrey, meanDiff, pictureTest, project, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const EXTRA = join(ROOT, "tests/fixtures/extra-packs/zz-benches");
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const TOWN = "zz-qq-testville";

// Taps that land on a wall, not on a door, window or step: the foundation band, 2 m to one side of the door
// (the camera is 1.6 m up and 14 m out, 640 px high, so 0.3 m up the wall is about 90 px below the middle).
const FOUNDATION_X = 115;
const FOUNDATION_Y = 409;

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("e2e");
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

const base = () => `http://localhost:${server.port}`;
const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

async function open(path: string, viewport = { width: 390, height: 640 }, hasTouch = false): Promise<Page> {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1, hasTouch });
  const errors: string[] = [];
  const warnings: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (
      (m.type() === "warning" || m.type() === "error") &&
      /^THREE\..*(deprecat|removed|renamed|no longer)/i.test(m.text())
    )
      warnings.push(m.text());
  });
  await page.goto(`${base()}${path}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  const state = await page.evaluate(() => window.__opentown);
  expect(state?.error).toBeUndefined();
  expect(errors).toEqual([]);
  // No three.js deprecation or removal warning while the page loaded and drew.
  expect(warnings).toEqual([]);
  return page;
}

/** Taps until the inspector opens: a tap that lands while a slow software renderer is still drawing is lost. */
async function tapUntilInspected(page: Page, x: number, y: number): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.mouse.click(x, y);
    try {
      await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 5000 });
      return;
    } catch {
      // Tap again.
    }
  }
  throw new Error(`Tapping (${x}, ${y}) never opened the inspector`);
}

async function render(era?: number): Promise<PNG> {
  const page = await open(
    `/testville?render=1&time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(CAMERA)}${era ? `&era_level=${era}` : ""}`,
  );
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

/**
 * A generated equirectangular sky, exactly 512 x 256 so the browser scales nothing: flat bands of color (no
 * gradient, so no machine rounds it differently), a few flat clouds, and one clearly brightest patch.
 */
const skyPngs = new Map<string, Buffer>();
function generatedSky(w = 512, h = 256): Buffer {
  const key = `${w}x${h}`;
  const cached = skyPngs.get(key);
  if (cached) return cached;
  const png = new PNG({ width: w, height: h });
  // Flat bands, each 8 rows of the 128-row upper half, stepping a few levels so no seam shows.
  const lerp = (t: number) => [100 + 100 * t, 140 + 80 * t, 210 + 26 * t].map((v) => Math.round(v / 4) * 4);
  // Flat clouds placed so the street camera (looking east, 32 degrees up) sees them.
  const clouds = [
    [208, 86, 96, 12],
    [236, 100, 60, 8],
    [20, 40, 100, 12],
    [380, 56, 110, 14],
  ];
  // The design is laid out on 512 x 256; a larger picture is the same design scaled up.
  for (let py = 0; py < h; py++)
    for (let px = 0; px < w; px++) {
      const i = (py * w + px) * 4;
      const x = Math.floor((px * 512) / w);
      const y = Math.floor((py * 256) / h);
      let rgb = y >= 128 ? [60, 90, 50] : lerp((y >> 3) / 15);
      if (clouds.some(([cx, cy, cw, ch]) => x >= cx! && x < cx! + cw! && y >= cy! && y < cy! + ch!))
        rgb = [232, 238, 244];
      if (y < 64 && x >= 112 && x < 144) rgb = [255, 255, 245];
      png.data.set([...rgb, 255], i);
    }
  const out = PNG.sync.write(png);
  skyPngs.set(key, out);
  return out;
}

// The photographed sky as the town ships it, so the phone's smaller copy is really made.
const FULL_SKY = { width: 3072, height: 1536 };
const SKY_URL = "/__test-sky.png";

/** Opens the invented town with a `sky` setting added to its manifest and the generated picture served. */
async function openWithSky(
  query: string,
  onSkyRequest?: (page: Page) => Promise<void>,
  failSky = false,
  sky: { width?: number; height?: number; desktop?: boolean } = {},
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  // A page that is not pinned to the phone's quality picks it from the machine: pin a many-core one for "before".
  if (sky.desktop)
    await page.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 8 }));
  await page.route("**/data/**", async (route) => {
    let res: APIResponse;
    let text: string;
    try {
      res = await route.fetch();
      text = await res.text();
    } catch (e) {
      // Only a page that is closing may drop a request in flight; any other failure still fails the test.
      if (page.isClosed()) return;
      throw e;
    }
    try {
      const m = JSON.parse(text);
      if (m && typeof m === "object" && m.town && m.settings) {
        m.settings.sky = { image: `${base()}${SKY_URL}`, credit: "Sky: generated test" };
        return route.fulfill({ response: res, body: JSON.stringify(m) });
      }
    } catch {
      // Not a manifest.
    }
    return route.fulfill({ response: res, body: text });
  });
  await page.route(`**${SKY_URL}`, async (route) => {
    await onSkyRequest?.(page);
    if (failSky) return route.abort();
    return route.fulfill({
      status: 200,
      contentType: "image/png",
      headers: { "access-control-allow-origin": "*" },
      body: generatedSky(sky.width, sky.height),
    });
  });
  await page.goto(`${base()}${query}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  return page;
}

/** Ends the page's routes, dropping requests still in flight quietly, then closes it. */
async function closeSky(page: Page): Promise<void> {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
}

// The invented town under a generated test sky: the land fades into the sky with no line at the horizon.
pictureTest("testville-sky.png", async () => {
  const page = await openWithSky(
    `/testville?render=1&time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(CAMERA)}`,
  );
  try {
    return PNG.sync.read(await page.locator("#scene").screenshot());
  } finally {
    await closeSky(page);
  }
});

// The same three looks at phone quality (`phone=1`: half-size wall pictures and a smaller sky), the proof that
// halving the memory leaves the town looking the same: a wall seen from 5 m, the street, and the sky.
const PHONE_QUERY = (camera: string) =>
  `/testville?render=1&phone=1&time=2026-01-15T00:00:00Z&camera=${camera}`;
async function phoneShot(camera: string): Promise<PNG> {
  const page = await open(PHONE_QUERY(camera));
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}
// A wall that samples the facade array (a shed behind a house), 5 m from its east face, looking west at it.
const wallCamera = encodeURIComponent(
  JSON.stringify({
    position: { e: -88.9, n: 34.8, u: 1.6 },
    yaw_deg: 270,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  }),
);
pictureTest("testville-wall-5m-phone.png", () => phoneShot(wallCamera));
pictureTest("testville-street-phone.png", () => phoneShot(encodeURIComponent(CAMERA)));
pictureTest("testville-sky-phone.png", async () => {
  const page = await openWithSky(PHONE_QUERY(encodeURIComponent(CAMERA)), undefined, false, FULL_SKY);
  try {
    return PNG.sync.read(await page.locator("#scene").screenshot());
  } finally {
    await closeSky(page);
  }
});

test("the street is ready before the sky picture is asked for, and the credit is listed once it draws", async () => {
  let ready = -1;
  const page = await openWithSky(`/testville`, async (p) => {
    ready = await p.evaluate(() => performance.getEntriesByName("opentown:street-ready").length);
  });
  try {
    await page.waitForFunction(
      () => document.getElementById("credits-list")?.textContent?.includes("Sky: generated test"),
      null,
      {
        timeout: 30_000,
      },
    );
    expect(ready).toBe(1);
  } finally {
    await closeSky(page);
  }
}, 60_000);

test("a sky picture that fails to load keeps the painted sky and adds no sky credit", async () => {
  const page = await openWithSky(`/testville`, undefined, true);
  try {
    expect(await page.evaluate(() => window.__opentown?.ready)).toBe(true);
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(() => document.getElementById("credits-list")?.textContent ?? ""),
    ).not.toContain("Sky:");
  } finally {
    await closeSky(page);
  }
}, 60_000);

test("an empty database becomes a served site with a valid release", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  expect(m.town.slug).toBe("testville");
  expect(read("version.json").sha).toMatch(/^[0-9a-f]{7,40}$/);
  expect(readFileSync(join(out, "_headers"), "utf8")).toContain("immutable");
  expect(read("data/towns.json")).toEqual([{ slug: "testville", name: "Testville", region: "QQ" }]);
});

test("the built bundle names no town either", () => {
  const assets = join(out, "assets");
  const js = readdirSync(assets)
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(assets, f), "utf8").toLowerCase());
  for (const name of ["testville", "orchard way", "cambridge", "harvard"])
    for (const text of js) expect(text.includes(name)).toBe(false);
});

pictureTest("testville-cam1.png", () => render());

// Summer lawn and haze at phone size: standing looking at a lawn 3 m ahead, and 45 m up looking down at a slant.
// The street at eye height is testville-cam1.png above. Up there the camera is lifted after the page is ready.
async function look(at: { e: number; n: number }, yaw: number, u: number, pitch: number): Promise<PNG> {
  const cam = { position: { ...at, u: 1.6 }, yaw_deg: yaw, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
  const page = await open(
    `/testville?render=1&time=2026-06-21T16:00:00Z&camera=${encodeURIComponent(JSON.stringify(cam))}`,
  );
  await page.evaluate(([h, p]) => window.__opentownLook!(h!, p!), [u, pitch]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}
// Ground 3 m ahead at 1.6 m up is a look of about 28 degrees down, from open lawn north of the footpath.
// The slant starts south of the houses: a start inside one is moved to the road by walk mode.
pictureTest("testville-lawn-3m.png", () => look({ e: -41, n: 6.5 }, 0, 1.6, -28));
pictureTest("testville-lawn-slant-45m.png", () => look({ e: -41, n: -35 }, 0, 45, -35));

// From 45 m up the road's height over the lawn is a fraction of one depth step: along the north street's middle
// line (due north, 9 m wide) the lawn must not cut through it. Points are projected from the street's own line.
test("from 45 m up, the street's middle line shows the road's colour, not the lawn's", async () => {
  const png = await look({ e: -41, n: -35 }, 0, 45, -35);
  const cam = {
    at: { e: -41, n: -35, u: 45 },
    yaw_deg: 0,
    pitch_deg: -35,
    vfov_deg: 60,
    width: png.width,
    height: png.height,
  };
  const seen: string[] = [];
  const wrong: unknown[] = [];
  for (let n = 80; n <= 108; n += 2) {
    const at = project(cam, { e: 0, n, u: 0.005 });
    if (!at || at.x < 0 || at.y < 0 || at.x >= png.width || at.y >= png.height) continue;
    seen.push(`${at.x},${at.y}`);
    if (!isRoadGrey(png, at.x, at.y)) wrong.push({ n, ...at });
  }
  expect(wrong).toEqual([]);
  expect(new Set(seen).size).toBeGreaterThan(10);
}, 120_000);

// Ordered era levels on the invented town: light massing, textured walls with flat roofs, textured walls and shingle roofs.
for (const level of [1, 2, 3]) pictureTest(`testville-era-${level}.png`, () => render(level));

// Renders its own pictures, so it holds when run alone.
test("each era level draws a different picture of the same street", async () => {
  const a = await render(1);
  const b = await render(2);
  const c = await render(3);
  expect(meanDiff(a, b)).toBeGreaterThan(1);
  expect(meanDiff(b, c)).toBeGreaterThan(0.05);
  expect(meanDiff(a, c)).toBeGreaterThan(meanDiff(b, c));
  // Level 3 is today's look: the view with no level asked for.
  expect(meanDiff(await render(), c)).toBe(0);
}, 180_000);

// One scene of the scene book, drawn from files: the openings house, three-quarter view.
pictureTest("scene-openings.png", async () => {
  const page = await open("/scenes/openings?camera=three-quarter", { width: 800, height: 600 });
  const buf = await page.locator("#scene-book").screenshot();
  await page.close();
  return PNG.sync.read(buf);
});

// The street scene of the scene book, drawn from files: every house on it, three-quarter view.
pictureTest("scene-street.png", async () => {
  const page = await open("/scenes/street?camera=three-quarter", { width: 800, height: 600 });
  const buf = await page.locator("#scene-book").screenshot();
  await page.close();
  return PNG.sync.read(buf);
});

// The speed page at phone size: every row the ticket added is filled after a walk, and the copy button shows.
// Timing rows print "measured" under perfstable, and the walk is undone before the picture, so the whole phone screen repeats.
const PERF_PATH = `/testville?perf=1&perfstable=1&time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(CAMERA)}`;
const PERF_ROWS = [
  "texture memory (MB)",
  "geometry memory (MB)",
  "triangles per home, L0",
  "triangles per home, L1",
  "triangles per home, L2",
  "triangles, shadow pass",
  "first frame shader compile (ms)",
  "frame rate, middle (fps)",
  "frame rate, slowest 5% (fps)",
  "longest frame while walking (ms)",
];

const PHONE_TABLE_TOLERANCE = 1.5;

async function perfTable(): Promise<Page> {
  const page = await open(PERF_PATH);
  await page.keyboard.down("w");
  try {
    await page.waitForFunction(
      (rows) => {
        const p = (
          window.__opentown?.stats as { perf?: { fpsMiddle: number | null; fpsSlow: number | null } }
        )?.perf;
        const text = document.getElementById("perf")!.textContent ?? "";
        return (
          !!p &&
          p.fpsMiddle !== null &&
          rows.every((r) => text.includes(`${r}:`) && !text.includes(`${r}: not measured`))
        );
      },
      PERF_ROWS,
      { timeout: 60_000 },
    );
  } finally {
    await page.keyboard.up("w");
  }
  // Let the walk come to rest, then put the camera and shadow box back on the opening pose and draw once,
  // so the street behind the table and every count in it repeat from one run to the next.
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __rest?: string };
      const now = JSON.stringify(window.__opentownWhere!());
      const still = w.__rest === now;
      w.__rest = now;
      return still;
    },
    null,
    { polling: 400, timeout: 30_000 },
  );
  await page.evaluate(() => window.__opentownSettle!());
  // Settling publishes again: no row may have fallen back to "not measured" since the check above.
  const text = await page.evaluate(() => document.getElementById("perf")!.textContent ?? "");
  for (const r of PERF_ROWS) {
    expect(text).toContain(`${r}:`);
    expect(text).not.toContain(`${r}: not measured`);
  }
  return page;
}

pictureTest(
  "testville-perf-phone.png",
  async () => {
    const page = await perfTable();
    const box = page.locator("#perf-box");
    await expect(box.locator("#perf-copy").isVisible()).resolves.toBe(true);
    // The whole table fits inside the phone screen, with no row cut off at the side.
    const fit = await page.evaluate(() => {
      const pre = document.getElementById("perf")!;
      const r = document.getElementById("perf-box")!.getBoundingClientRect();
      return {
        right: r.right <= innerWidth,
        bottom: r.bottom <= innerHeight,
        wide: pre.scrollWidth <= pre.clientWidth,
        tall: pre.scrollHeight <= pre.clientHeight,
      };
    });
    expect(fit).toEqual({ right: true, bottom: true, wide: true, tall: true });
    const buf = await page.screenshot();
    await page.close();
    return PNG.sync.read(buf);
  },
  180_000,
  // Text is drawn by the machine's own fonts, which differ between the one that makes the picture and the runner.
  PHONE_TABLE_TOLERANCE,
);

/** Texture memory the page reports once the full-size sky is in the scene (the viewer republishes its counts when the sky is added); no walking, the textures are up from the first frames. */
async function textureMbWithSky(query: string, desktop: boolean): Promise<number> {
  const page = await openWithSky(query, undefined, false, { ...FULL_SKY, desktop });
  try {
    await page.waitForFunction(
      () => document.getElementById("credits-list")?.textContent?.includes("Sky: generated test"),
      null,
      { timeout: 30_000 },
    );
    const mb = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return (window.__opentown?.stats as { perf?: { textureMb: number | null } }).perf?.textureMb;
    });
    expect(typeof mb).toBe("number");
    return mb as number;
  } finally {
    await closeSky(page);
  }
}

test("the invented town with a full-size sky holds under half the texture memory on a phone, and under 50 MB", async () => {
  const before = await textureMbWithSky("/testville?perf=1", true);
  const after = await textureMbWithSky("/testville?perf=1&phone=1", false);
  expect(after).toBeLessThan(before / 2);
  expect(after).toBeLessThan(50);
}, 180_000);

test("without ?perf=1 nothing is measured and the table stays hidden", async () => {
  const page = await open("/testville");
  expect(await page.evaluate(() => document.getElementById("perf-box")!.hidden)).toBe(true);
  expect(await page.evaluate(() => (window.__opentown?.stats as { perf?: unknown }).perf)).toBeUndefined();
  await page.close();
}, 120_000);

test("walking moves along the street and never enters a house", async () => {
  const page = await open("/testville");
  // The viewer caps one frame's time step at 0.1 s, so a slow runner walks less in the same wall
  // time. Count the walking time the way the viewer does (each frame's gap clamped to 0..0.1 s), and wait on
  // that and on the walker's own position, never on a fixed stretch of the real clock.
  await page.evaluate(() => {
    const w = window as unknown as { __walkSeconds: number; __samples: [number, number][] };
    w.__walkSeconds = 0;
    w.__samples = [];
    let last: number | null = null;
    const tick = (now: number) => {
      if (last !== null) w.__walkSeconds += Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      w.__samples.push(window.__opentownWhere!());
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const walkSeconds = () =>
    page.evaluate(() => (window as unknown as { __walkSeconds: number }).__walkSeconds);
  const where = () => page.evaluate(() => window.__opentownWhere!());
  const wait = { timeout: 40_000, polling: "raf" } as const;
  const start = await where();
  // Forward along the street (east) at a walk until it has moved 2 m, noting the walking time that took.
  await page.keyboard.down("w");
  const t0 = await walkSeconds();
  await page.waitForFunction((e0) => window.__opentownWhere!()[0] - e0 >= 2, start[0], wait);
  await page.keyboard.up("w");
  const walkedFor = (await walkSeconds()) - t0;
  const walked = await where();
  expect(walked[0] - start[0]).toBeGreaterThan(1.5);
  // Then running with Shift for the same walking time: the run covers far more.
  await page.keyboard.down("Shift");
  await page.keyboard.down("w");
  const t1 = await walkSeconds();
  await page.waitForFunction(
    ([from, secs]) => (window as unknown as { __walkSeconds: number }).__walkSeconds - from! >= secs!,
    [t1, walkedFor] as const,
    wait,
  );
  await page.keyboard.up("w");
  await page.keyboard.up("Shift");
  const along = await where();
  expect(along[0] - walked[0]).toBeGreaterThan(2 * (walked[0] - start[0]));
  expect(along[0] - start[0]).toBeGreaterThan(8);
  // Sideways (north), toward the houses, until it has gone well past a front garden's depth. Every drawn
  // frame is sampled: the walker may slide along a wall and round a corner, but is never inside a house.
  await page.evaluate(() => {
    (window as unknown as { __samples: unknown[] }).__samples = [];
  });
  await page.keyboard.down("a");
  await page.waitForFunction((n0) => window.__opentownWhere!()[1] - n0 > 5.5, along[1], wait);
  await page.keyboard.up("a");
  const samples = await page.evaluate(
    () => (window as unknown as { __samples: [number, number][] }).__samples,
  );
  expect(samples.length).toBeGreaterThan(0);
  const inside = await page.evaluate(
    (pts) => pts.filter(([e, n]) => window.__opentownInside!(e, n)).length,
    samples,
  );
  expect(inside).toBe(0);
  expect(samples.at(-1)![1] - along[1]).toBeGreaterThan(5);
  await page.close();
}, 120_000);

test("on a phone, tapping each half of a two-family shows that half's home first", async () => {
  // Standing in the street in front of the pair, facing it (north).
  const cam = { position: { e: -30, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  const tapAt = async (x: number) => {
    await tapUntilInspected(page, x, FOUNDATION_Y);
    const r = await page.evaluate(() => ({
      title: document.getElementById("inspect-title")!.textContent,
      homes: [...document.querySelectorAll("#inspect-homes li strong")].map((e) => e.textContent),
    }));
    await page.click("#inspect .close");
    return r;
  };
  // Numbers rise eastward, so the western (left) half is 11 and the eastern (right) half is 13.
  const left = await tapAt(390 * 0.3);
  const right = await tapAt(390 * 0.7);
  expect(left.title).toBe("11 Orchard Way");
  expect(left.homes).toEqual(["11 Orchard Way", "13 Orchard Way"]);
  expect(right.title).toBe("13 Orchard Way");
  expect(right.homes).toEqual(["13 Orchard Way", "11 Orchard Way"]);
  await page.close();
}, 60_000);

test("every home has estimated parts, an estimated door and a walk to the sidewalk that crosses no building or neighbour's lot", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const P = projector(m.frame.origin);
  const local = ([lon, lat]: number[]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number];
  const feats = m.chunks.flatMap((c) =>
    c.layers.structures ? (read(`data/${c.layers.structures.url}`) as Chunk).features : [],
  );
  const rings = new Map(
    feats.map((f) => {
      const g = f.geometry as { type: string; coordinates: number[][][] | number[][][][] };
      const outer = (
        g.type === "Polygon" ? g.coordinates[0] : (g.coordinates as number[][][][])[0]![0]
      ) as number[][];
      return [f.properties._id, outer.map(local)] as const;
    }),
  );
  const houses = feats.filter((f) => f.properties["structure.kind"] !== "outbuilding");
  expect(houses.length).toBeGreaterThan(0);
  // The lots the town's council records, each a ring in local metres.
  const lots = (
    JSON.parse(
      readFileSync(join(import.meta.dir, "../fixtures/packs/zz-testville/data/lots.geojson"), "utf8"),
    ).features as { geometry: { coordinates: number[][][] } }[]
  ).map((l) => l.geometry.coordinates[0]!.map(local));
  expect(lots.length).toBeGreaterThan(houses.length - 3);
  const mean = (r: [number, number][]): [number, number] => [
    r.reduce((t, q) => t + q[0], 0) / r.length,
    r.reduce((t, q) => t + q[1], 0) / r.length,
  ];
  for (const f of houses) {
    const p = f.properties as Record<string, unknown> & {
      homes?: { homes?: unknown[] };
      house?: { parts?: { part: { kind: string }; p: string[] }[] };
      _id: string;
      _p: Record<string, string[]>;
    };
    const homes = p.homes?.homes?.length ?? 1;
    expect(p["door.positions"]).toHaveLength(homes);
    expect(p["front_walk.paths"]).toHaveLength(homes);
    expect(p._p["door.positions"]?.[0]).toBe("estimated");
    // Every house has parts of its own: a door and windows nobody photographed, each marked estimated.
    const parts = (p.house?.parts ?? []).filter((q: { part: { kind: string } }) => q.part.kind !== "finish");
    expect(
      parts.filter((q: { part: { kind: string } }) => q.part.kind === "door").length,
    ).toBeGreaterThanOrEqual(homes);
    expect(parts.some((q: { part: { kind: string } }) => q.part.kind === "window")).toBe(true);
    for (const q of parts) expect(q.p[0]).toBe("estimated");
    expect(p._p["front_walk.paths"]?.[0]).toBe("estimated");
    for (const w of p["front_walk.paths"] as { path: number[][]; reaches_sidewalk: boolean }[]) {
      expect(w.reaches_sidewalk).toBe(true);
      const pts = w.path.map(local);
      // A building's own lot is the one it stands in; every other lot is a neighbour's.
      const centre = mean(rings.get(p._id)!);
      const neighbours = lots.filter((l) => !pointInRing(centre, l));
      expect(neighbours.length).toBeGreaterThan(0);
      for (let i = 0; i + 1 < pts.length; i++)
        for (let t = 0; t <= 1; t += 0.05) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          const x = a[0] + (b[0] - a[0]) * t;
          const y = a[1] + (b[1] - a[1]) * t;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          // The centre line and both edges of the 1 m strip.
          for (const side of [-0.5, 0, 0.5])
            for (const lot of neighbours)
              expect(
                pointInRing([x - ((b[1] - a[1]) / len) * side, y + ((b[0] - a[0]) / len) * side], lot),
              ).toBe(false);
        }
      for (const [id, ring] of rings) {
        if (id === p._id) continue;
        for (let i = 0; i + 1 < pts.length; i++)
          for (let t = 0; t <= 1; t += 0.05)
            expect(
              pointInRing(
                [
                  pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t,
                  pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t,
                ],
                ring,
              ),
            ).toBe(false);
      }
    }
  }
});

test("tapping a house says its door and walk are estimated", async () => {
  const cam = { position: { e: -140, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  await tapUntilInspected(page, FOUNDATION_X, FOUNDATION_Y);
  expect(await page.locator("#inspect").innerText()).toContain("Door and walk are estimated");
  await page.close();
}, 60_000);

test("a single house reads as before: its own address and no homes list", async () => {
  const cam = { position: { e: -140, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  await tapUntilInspected(page, FOUNDATION_X, FOUNDATION_Y);
  const r = await page.evaluate(() => ({
    title: document.getElementById("inspect-title")!.textContent,
    homes: document.querySelectorAll("#inspect-homes li").length,
  }));
  expect(r).toEqual({ title: "1 Orchard Way", homes: 0 });
  await page.close();
}, 60_000);

test("a new layer is a pack folder: no code changes, new entities, new pixels, inspectable", async () => {
  // Its own picture, taken before the new pack is installed; no picture test has to run first.
  const first = await render();
  const sql = connect(db.url);
  try {
    const r = await syncPacks(sql, [...PACKS, EXTRA]);
    expect(r.installed).toEqual(["zz-benches@1.0.0"]);
    await resolveTown(sql, TOWN);
    await publishTown(sql, TOWN, localStore(out));
  } finally {
    await sql.end();
  }
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const layer = m.layers.find((l) => l.key === "benches");
  expect(layer?.render?.recipe).toBe("prop");
  const benches = m.chunks.flatMap((c) =>
    c.layers.benches ? (read(`data/${c.layers.benches.url}`) as Chunk).features : [],
  );
  expect(benches.length).toBe(2);
  const info = inspectFeature(m, layer!, benches[0]!);
  expect(info.title).toBe("Bench");
  expect(info.rows.map((x) => x.key)).toEqual(["bench.seats", "bench.material"]);
  const withBenches = await render();
  expect(meanDiff(first, withBenches)).toBeGreaterThan(0);
}, 120_000);

type Finger = { id: number; x: number; y: number };

/** Sends real touch points (any number of fingers) through the browser's own input pipeline. */
type Cdp = Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>;
async function touch(cdp: Cdp, type: "touchStart" | "touchMove" | "touchEnd", fingers: Finger[]) {
  await cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: type === "touchEnd" ? [] : fingers.map((f) => ({ x: f.x, y: f.y, id: f.id })),
  });
}

/** Moves each finger from its start to its end in steps, then lifts them all, all on one session. */
async function gesture(page: Page, from: Finger[], to: Finger[], steps = 10) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await touch(cdp, "touchStart", from);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await touch(
        cdp,
        "touchMove",
        from.map((f, k) => ({ id: f.id, x: f.x + (to[k]!.x - f.x) * t, y: f.y + (to[k]!.y - f.y) * t })),
      );
      await page.waitForTimeout(30);
    }
    await touch(cdp, "touchEnd", []);
  } finally {
    await cdp.detach();
  }
  await page.waitForTimeout(100);
}

test("on a phone the map mode switch keeps each mode's place and never lets the camera under the ground or into a house", async () => {
  const page = await open("/testville", { width: 390, height: 640 }, true);
  const pos = () => page.evaluate(() => (window.__opentownWhere?.() ?? [0, 0]) as [number, number]);
  const look = () => page.evaluate(() => (window.__opentownAim?.() ?? [0, 0, 0]) as [number, number, number]);
  const camY = () => page.evaluate(() => window.__opentownCameraY?.() ?? 0);
  const stickShown = () => page.evaluate(() => !(document.getElementById("stick") as HTMLElement).hidden);
  const label = () => page.getAttribute("#view-switch", "aria-label");
  const dist = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));
  // Walking, the round map is the way up: it takes the switch's place until the overhead view is open.
  const toMap = async () => {
    await page.tap("#round-map");
    await page.waitForFunction(
      () => document.getElementById("view-switch")?.classList.contains("map"),
      null,
      {
        timeout: 30_000,
      },
    );
  };
  const toStreet = async () => {
    await page.tap("#view-switch");
    await page.waitForFunction(
      () => !document.getElementById("view-switch")?.classList.contains("map"),
      null,
      {
        timeout: 30_000,
      },
    );
  };
  const street0 = await pos();
  const streetLook0 = await look();
  expect(await stickShown()).toBe(true);

  // Street level: one finger looks around, and a second finger never spins the view.
  await gesture(page, [{ id: 1, x: 195, y: 300 }], [{ id: 1, x: 120, y: 300 }]);
  const turned = await look();
  expect(dist(turned, streetLook0)).toBeGreaterThan(0.05);
  await gesture(
    page,
    [
      { id: 1, x: 120, y: 300 },
      { id: 2, x: 270, y: 300 },
    ],
    [
      { id: 1, x: 150, y: 360 },
      { id: 2, x: 240, y: 240 },
    ],
  );
  expect(dist(await look(), turned)).toBeLessThan(0.01);
  const streetLook = await look();

  await toMap();
  expect(await stickShown()).toBe(false);
  expect(await label()).toBe("Switch to street level");
  const mapStart = await pos();
  expect(await camY()).toBeGreaterThan(30);

  // One finger drags the land: the camera moves.
  await gesture(page, [{ id: 1, x: 195, y: 300 }], [{ id: 1, x: 195, y: 440 }]);
  const dragged = await pos();
  expect(dist(dragged, mapStart)).toBeGreaterThan(0.5);

  // Two fingers turn the view: both move together, so the midpoint travels.
  const lookBefore = await look();
  await gesture(
    page,
    [
      { id: 1, x: 140, y: 320 },
      { id: 2, x: 250, y: 320 },
    ],
    [
      { id: 1, x: 220, y: 260 },
      { id: 2, x: 330, y: 260 },
    ],
  );
  expect(dist(await look(), lookBefore)).toBeGreaterThan(0.02);

  // A pinch zooms: the fingers spreading brings the camera down.
  const high = await camY();
  await gesture(
    page,
    [
      { id: 1, x: 170, y: 320 },
      { id: 2, x: 220, y: 320 },
    ],
    [
      { id: 1, x: 40, y: 320 },
      { id: 2, x: 350, y: 320 },
    ],
  );
  expect(await camY()).toBeLessThan(high - 1);

  // And fingers closing zoom back out: the camera goes up.
  const zoomedIn = await camY();
  await gesture(
    page,
    [
      { id: 1, x: 40, y: 320 },
      { id: 2, x: 350, y: 320 },
    ],
    [
      { id: 1, x: 170, y: 320 },
      { id: 2, x: 220, y: 320 },
    ],
  );
  expect(await camY()).toBeGreaterThan(zoomedIn + 0.5);

  // Keep zooming in from above the street to door height: never under the ground, never inside a house.
  const samples: { e: number; n: number; y: number }[] = [];
  for (let i = 0; i < 24; i++) {
    await gesture(
      page,
      [
        { id: 1, x: 150, y: 320 },
        { id: 2, x: 240, y: 320 },
      ],
      [
        { id: 1, x: 40, y: 320 },
        { id: 2, x: 350, y: 320 },
      ],
      4,
    );
    const [e, n] = await pos();
    samples.push({ e: e!, n: n!, y: await camY() });
  }
  const low = Math.min(...samples.map((s) => s.y));
  expect(low).toBeGreaterThanOrEqual(1.6);
  expect(low).toBeLessThan(4);
  for (const s of samples) {
    const inside = await page.evaluate(([e, n]) => window.__opentownInside?.(e!, n!) ?? false, [s.e, s.n]);
    // The lowest eave here is a shed's, 2.3 m up: over any footprint the camera is above that, never within walls.
    if (inside) expect(s.y).toBeGreaterThan(2.3 + 1.6 - 0.01);
  }
  const mapY = await camY();

  // One tap back to street level: the walker is where they were, facing the way they faced.
  await toStreet();
  expect(await stickShown()).toBe(true);
  expect(await label()).toBe("Switch to map view");
  const back = await pos();
  expect(back[0]).toBeCloseTo(street0[0], 3);
  expect(back[1]).toBeCloseTo(street0[1], 3);
  expect(dist(await look(), streetLook)).toBeLessThan(0.01);

  // And one tap forward: the overhead view opens afresh above where the walker stands, facing the way they face,
  // not where the last visit was left.
  await toMap();
  const again = await pos();
  expect(again[0]).toBeCloseTo(street0[0], 3);
  expect(again[1]).toBeCloseTo(street0[1], 3);
  expect(await camY()).toBeGreaterThan(30);
  expect(Math.abs((await camY()) - mapY)).toBeGreaterThan(0.5);
  const heading = (v: number[]) => Math.atan2(v[0]!, v[2]!);
  const turnedBy = Math.abs(heading(await look()) - heading(streetLook));
  expect(Math.min(turnedBy, 2 * Math.PI - turnedBy)).toBeLessThan(0.01);
  await page.close();
}, 180_000);

// The chain from a frozen frame to the number on the speed page: the timed walk's own code walks the invented town
// and the page is held busy for a quarter second halfway through. Without the stall the same walk stays far under it.
test("a quarter-second stall while walking comes out as a longest frame of at least 250 ms", async () => {
  const town = `${base()}/testville?time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(CAMERA)}`;
  const result = await walk(town, 8, { stallMs: 250 });
  expect(result.longestFrameMs).toBeGreaterThanOrEqual(250);
  expect(result.longestFrameMs).toBeLessThan(5000);
}, 180_000);
