// The sky fits the hour, on the invented town: at morning, noon, dusk and night the sun drawn in the sky stands where the
// light comes from. Morning and dusk get Open Cambridge's sky drawn in code (its own chunk, not in the opening download);
// noon keeps the photographed sky; night keeps the fixed light. Needs a database and a browser.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";
import { sunPosition } from "../../engine/src/sun";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let origin: { lat: number; lon: number };

beforeAll(async () => {
  db = await freshDatabase("skyhour");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-skyhour-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
  const live = read("data/testville/live.json");
  origin = ReleaseManifest.parse(read(`data/${live.manifest.url}`)).frame.origin;
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

/** The first minute of the summer solstice (from local midnight at the town's longitude) when the sun's height passes `elevationDeg`, rising or setting. */
function momentAt(elevationDeg: number, rising: boolean): string {
  const day = Date.UTC(2026, origin.lat >= 0 ? 5 : 11, 21) - (origin.lon / 15) * 3600_000;
  let prev = sunPosition(new Date(day), origin.lat, origin.lon).elevation_deg;
  for (let m = 1; m < 24 * 60; m++) {
    const t = new Date(day + m * 60_000);
    const e = sunPosition(t, origin.lat, origin.lon).elevation_deg;
    if (rising ? prev < elevationDeg && e >= elevationDeg : prev >= elevationDeg && e < elevationDeg)
      return t.toISOString();
    prev = e;
  }
  throw new Error("the sun never passes that height");
}
/** Solar noon: local midday at the town's longitude. */
const noon = () =>
  new Date(Date.UTC(2026, origin.lat >= 0 ? 5 : 11, 21, 12) - (origin.lon / 15) * 3600_000).toISOString();
/** Three hours after the sun has set. */
const night = () => new Date(Date.parse(momentAt(0, false)) + 3 * 3600_000).toISOString();

/** The photograph's sun stands this far round (degrees clockwise from north) once the picture is turned by `PHOTO_TURN_DEG`. */
const PHOTO_TURN_DEG = 90;
const PHOTO_URL = "/__sky-hour.png";
/** A small generated sky: blue, with one bright patch a quarter of the way round, which is due south before the picture is turned. */
const photo = (() => {
  const png = new PNG({ width: 128, height: 64 });
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 128; x++)
      png.data.set(
        y < 16 && x >= 28 && x < 36 ? [255, 255, 250, 255] : [80, 140, 210, 255],
        (y * 128 + x) * 4,
      );
  return PNG.sync.write(png);
})();

/** Opens the town at a moment. With `withPhoto` the manifest also names a generated photograph turned by `PHOTO_TURN_DEG`. */
async function openAt(time: string, withPhoto = false) {
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (withPhoto) {
    await page.route("**/data/**", async (route) => {
      const res = await route.fetch();
      const text = await res.text();
      try {
        const m = JSON.parse(text);
        if (m && typeof m === "object" && m.town && m.settings) {
          m.settings.sky = {
            image: `http://localhost:${server.port}${PHOTO_URL}`,
            rotation_deg: PHOTO_TURN_DEG,
            credit: "Sky: generated test",
          };
          return route.fulfill({ response: res, body: JSON.stringify(m) });
        }
      } catch {
        // Not a manifest.
      }
      return route.fulfill({ response: res, body: text });
    });
    await page.route(`**${PHOTO_URL}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: photo,
      }),
    );
  }
  await page.goto(`http://localhost:${server.port}/testville?render=1&time=${encodeURIComponent(time)}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  const got = await page.evaluate(() => ({
    error: window.__opentown?.error,
    sun: window.__opentown?.report?.().loaded.sun,
    drawn: window.__opentown?.drawnSunToward?.() ?? null,
  }));
  await page.close();
  expect(got.error).toBeUndefined();
  expect(errors).toEqual([]);
  return got;
}

/** The angle, degrees, between a light's place in the sky and a direction. */
function angleDeg(sun: { azimuth_deg: number; elevation_deg: number }, v: number[]): number {
  const a = (sun.azimuth_deg * Math.PI) / 180;
  const e = (sun.elevation_deg * Math.PI) / 180;
  const d = [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
  return (Math.acos(Math.min(1, d[0]! * v[0]! + d[1]! * v[1]! + d[2]! * v[2]!)) * 180) / Math.PI;
}

test("in the morning the drawn sky's sun stands where the light comes from, on the morning side", async () => {
  const time = momentAt(15, true);
  const real = sunPosition(new Date(time), origin.lat, origin.lon);
  const got = await openAt(time);
  expect(got.drawn).not.toBeNull();
  expect(angleDeg(got.sun!, got.drawn!)).toBeLessThan(0.5);
  expect(got.sun!.azimuth_deg).toBeCloseTo(real.azimuth_deg, 0);
  expect(got.sun!.elevation_deg).toBeCloseTo(real.elevation_deg, 0);
}, 120_000);

test("at dusk the drawn sky's sun stands where the light comes from, low on the evening side", async () => {
  const time = momentAt(3, false);
  const real = sunPosition(new Date(time), origin.lat, origin.lon);
  const got = await openAt(time);
  expect(got.drawn).not.toBeNull();
  expect(angleDeg(got.sun!, got.drawn!)).toBeLessThan(0.5);
  expect(got.sun!.azimuth_deg).toBeCloseTo(real.azimuth_deg, 0);
  // The light is never lower than the shadow map can hold.
  expect(got.sun!.elevation_deg).toBeCloseTo(8, 0);
}, 120_000);

test("at noon the photograph stays and the light comes from its bright side, with no drawn sun", async () => {
  const got = await openAt(noon(), true);
  expect(got.drawn).toBeNull();
  expect(got.sun!.elevation_deg).toBeGreaterThan(25);
  // Due south turned a quarter: the bright patch is the sun, and the light stands there, not where the real sun does.
  expect(got.sun!.azimuth_deg).toBeCloseTo(180 - PHOTO_TURN_DEG, 0);
}, 120_000);

test("at night no sky is drawn, and the light is the fixed height on the photograph's bright side", async () => {
  const got = await openAt(night(), true);
  expect(got.drawn).toBeNull();
  expect(got.sun!.elevation_deg).toBe(35);
  expect(got.sun!.azimuth_deg).toBeCloseTo(180 - PHOTO_TURN_DEG, 0);
}, 120_000);

test("their sky is its own chunk: the opening script does not hold it", () => {
  const html = readFileSync(join(out, "index.html"), "utf8");
  const entry = [...html.matchAll(/assets\/([^"']+\.js)/g)].map((m) => m[1]!);
  expect(entry.length).toBeGreaterThan(0);
  const all = readdirSync(join(out, "assets")).filter((f) => f.endsWith(".js"));
  const holder = all.filter((f) =>
    readFileSync(join(out, "assets", f), "utf8").includes("uniform vec3 towardSun"),
  );
  expect(holder.length).toBe(1);
  expect(entry).not.toContain(holder[0]!);
});
