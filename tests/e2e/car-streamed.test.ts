// The car at its top speed through the streamed invented town: each square it enters has its full street and the walls
// of its houses before the car is in it. The town is the invented one made longer: a straight street east and west
// under 200 m squares, a house every 100 m on one side, opened as a streamed area (`stream_over=0`). The car starts
// at the west end and holds Gas; the page's own frames are watched, and at the first frame the car's nose is in a
// square, every house of that square must already be a wall the walker would meet (`__opentownInside`). The squares
// are asked for by the engine's look-ahead from where the car is, which way it faces and how fast it goes, and the car
// stops short of a square whose walls are not in, so one entered is one that has them. Needs a database and a
// browser (the pull request's check has both); the look-ahead on its own is in `engine/test`, the car's stop at a
// missing street in `features/car/test`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { chase } from "../../features/car/src/chase";
import { HILL_ORIGIN, writeHillPack } from "../support/hill";
import { startTown, type TestTown, waitForReady } from "../support/site";

const ROOT = join(import.meta.dir, "../..");
const SIZE = 200;
/** The street runs along n = 0 from the west end to the east end. */
const WEST = -480;
const EAST = 480;
const START = { e: -440, n: 0 };
/** A house every 100 m, on the north side of the street, twelve metres square. */
const HOUSES = Array.from({ length: 10 }, (_, k) => ({ e: -450 + 100 * k, n: 18 }));
/** 40 mph in metres a second: the car's top speed. */
const TOP_MPS = 40 * 1.467 * 0.3048;

const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const write = (file: string, features: unknown[]) =>
  writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features }));

let town: TestTown;
let work: string;

/** The invented town's pack with a long street, a house every 100 m, the car and one start point at the west end. */
function packs(dir: string): string[] {
  const towns = join(dir, "packs");
  cpSync(join(ROOT, "tests/fixtures/packs"), towns, { recursive: true });
  const base = join(towns, "zz-testville");
  // The street, in pieces of 100 m so each square of 200 m has its own.
  const street = Array.from({ length: (EAST - WEST) / 100 }, (_, k) => ({
    type: "Feature",
    properties: {
      seg: `R${k + 1}`,
      label: "ORCHARD WAY",
      carriage_m: 7.5,
      reserve_m: 14,
      footpath_l: 1.8,
      footpath_r: 1.8,
    },
    geometry: {
      type: "LineString",
      coordinates: [lonLat(WEST + 100 * k, 0), lonLat(WEST + 100 * (k + 1), 0)],
    },
  }));
  write(join(base, "data/streets.geojson"), street);
  const structures = JSON.parse(readFileSync(join(base, "data/structures.geojson"), "utf8"));
  HOUSES.forEach((h, k) => {
    const ring = [
      lonLat(h.e - 6, h.n - 6),
      lonLat(h.e + 6, h.n - 6),
      lonLat(h.e + 6, h.n + 6),
      lonLat(h.e - 6, h.n + 6),
      lonLat(h.e - 6, h.n - 6),
    ];
    structures.features.push({
      type: "Feature",
      properties: {
        ref: `TV-9${k}`,
        kind: "house",
        ground_m: 18,
        eaves_m: 24.5,
        peak_m: 27.5,
        addr: `${100 + k} ORCHARD WAY`,
        built: 1980,
        lot: `L-9${k}`,
      },
      geometry: { type: "Polygon", coordinates: [ring] },
    });
  });
  writeFileSync(join(base, "data/structures.geojson"), JSON.stringify(structures));
  const file = join(base, "pack.json");
  const pack = JSON.parse(readFileSync(file, "utf8"));
  const [lon, lat] = lonLat(START.e, START.n);
  pack.town.features = [...pack.town.features, "car"];
  pack.settings = { ...pack.settings, "car.start_points": [{ lon, lat, yaw_deg: 90, label: "Car" }] };
  writeFileSync(file, JSON.stringify(pack));
  // Squares of 200 m, flat ground under the whole street, and an area that holds all of it.
  writeHillPack(join(dir, "zz-flat"), () => 18, {
    settings: { "publish.chunk_size_m": SIZE },
    precedence: 200,
  });
  // The area is the union of a buffer round each house, so the buffer is wide enough that the houses' circles meet
  // along the whole street: the car is stopped at the area's edge, and must not meet it between two houses.
  const area = join(dir, "zz-row-area");
  mkdirSync(area, { recursive: true });
  writeFileSync(
    join(area, "pack.json"),
    JSON.stringify({
      name: "zz-row-area",
      version: "1.0.0",
      kind: "area",
      title: "The long street (invented)",
      town_id: "zz-qq-testville",
      areas: [
        {
          slug: "row",
          title: "Row",
          select: { layer: "structures", where: {}, buffer_m: 60 },
          published: true,
        },
      ],
    }),
  );
  return [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), towns, join(dir, "zz-flat"), area];
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "opentown-car-streamed-"));
  town = await startTown("car_streamed", packs(work));
}, 300_000);

afterAll(async () => {
  await town?.close();
  if (work) rmSync(work, { recursive: true, force: true });
}, 60_000);

test("at its top speed in the streamed town, each square the car enters has its street and its house walls already", async () => {
  const page = await town.browser.newPage({ viewport: { width: 1000, height: 560 } });
  const errors: string[] = [];
  const files: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => files.push(r.url()));
  const camera = {
    position: { e: START.e, n: START.n, u: 1.6 },
    yaw_deg: 90,
    pitch_deg: 0,
    roll_deg: 0,
    vfov_deg: 60,
  };
  await page.goto(
    `${town.url}/testville/row?stream_over=0&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(JSON.stringify(camera))}`,
  );
  await waitForReady(page, 120_000);
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  // Really streamed: the town's tile files (.bin) are read only then.
  expect(files.some((u) => new URL(u).pathname.endsWith(".bin"))).toBe(true);
  await page.waitForFunction(() => document.getElementById("action")?.textContent === "Car", null, {
    timeout: 60_000,
  });
  await page.locator("#action").click();
  await page.locator("#pads").waitFor({ state: "visible", timeout: 60_000 });
  // The view sits this far behind the car (facing east), so the car is that far east of it.
  const behindM = -chase(0, 0, 0, Math.PI / 2).position[0];
  // Each frame: where the car is, the speed over the last second of the page's own time, and at the first frame its nose
  // is in a square, whether each house of that square is a wall now.
  await page.evaluate(
    ({ houses, size, behindM, noseM }) => {
      const w = window as unknown as { __entries: unknown[]; __done: boolean };
      w.__entries = [];
      w.__done = false;
      const track: { t: number; e: number }[] = [];
      let sim = 0;
      let last = performance.now();
      let cell = Number.NEGATIVE_INFINITY;
      const tick = () => {
        const now = performance.now();
        // The page's own step is the frame's length, at most a tenth of a second.
        sim += Math.min(0.1, (now - last) / 1000);
        last = now;
        const carE = window.__opentownWhere!()[0] + behindM;
        track.push({ t: sim, e: carE });
        while (track.length > 2 && sim - track[1]!.t >= 1) track.shift();
        const speed = (carE - track[0]!.e) / Math.max(sim - track[0]!.t, 0.2);
        const inCell = Math.floor((carE + noseM) / size);
        if (cell === Number.NEGATIVE_INFINITY) cell = inCell;
        else if (inCell > cell) {
          cell = inCell;
          const here = houses.filter((h) => Math.floor(h.e / size) === inCell);
          w.__entries.push({
            cell: inCell,
            speed,
            inside: here.map((h) => window.__opentownInside!(h.e, h.n)),
          });
          if (inCell >= 1) w.__done = true;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { houses: HOUSES, size: SIZE, behindM, noseM: 2.3 },
  );
  await page.keyboard.down("w");
  try {
    await page.waitForFunction(() => (window as unknown as { __done: boolean }).__done, null, {
      timeout: 240_000,
      polling: "raf",
    });
  } finally {
    await page.keyboard.up("w");
  }
  const entries = await page.evaluate(
    () =>
      (window as unknown as { __entries: { cell: number; speed: number; inside: boolean[] }[] }).__entries,
  );
  // Every square with houses from the second to the fourth of the street: entered, with a wall for each house.
  expect(entries.map((x) => x.cell)).toEqual([-2, -1, 0, 1]);
  for (const x of entries) {
    expect(x.inside.length).toBe(2);
    expect(x.inside).toEqual([true, true]);
  }
  // At the top speed, and not held up: the last two squares were entered at it, so their streets were in ahead of time.
  for (const x of entries.slice(-2)) expect(x.speed).toBeGreaterThan(0.85 * TOP_MPS);
  await page.close();
  expect(errors).toEqual([]);
}, 400_000);
