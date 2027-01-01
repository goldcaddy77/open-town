// Triangles of houses nobody has described, built with the window rules: every period holds the detail
// test's limits, and the invented town draws no more on a phone than it did with the one plain window.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { House } from "@opentown/contracts";
import { estimateParts } from "../core/src/estimators/parts";
import { barsOf, type WindowLook } from "../core/src/estimators/window-rules";
import { houseGroups } from "../engine/src/scene";

const SIDES = ["front", "right", "back", "left"] as const;

/** An estimated house of a box, built into triangles: the same windows the estimate step writes. */
function trianglesOf(
  w: number,
  d: number,
  eave: number,
  storeys: number,
  look: WindowLook | undefined,
  lowPower: boolean,
) {
  const claims = estimateParts({
    ids: ["a"],
    frames: { a: { u0_m: 0, width_m: w, first_floor_m: 0.6, exposed: [...SIDES] } },
    width_m: w,
    depth_m: d,
    storeys,
    storey_m: eave / storeys,
    above_floor_m: eave,
    bay_m: 2.6,
    ...(look ? { look } : {}),
    door: { width_m: 1, height_m: 2.1 },
    described: new Map(),
  });
  const values = Object.values(claims[0]?.value ?? {}) as Record<string, unknown>[];
  const house = House.parse({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: [...SIDES] }],
    parts: values
      .filter((p) => p.kind === "window")
      .map((p) => ({
        part: { units: 1, trim: true, sill: true, shutters: false, finish: "trim", ...p },
        p: ["estimated", "low", null, "own"],
      })),
    issues: [],
  });
  return houseGroups(house, { width_m: w, depth_m: d, height_m: eave }, undefined, 0, lowPower).reduce(
    (n, g) => n + g.tris.length / 3,
    0,
  );
}

/** Triangles of one estimated window of a given sash and unit count, built by the real window builder. */
function windowTriangles(lites: string | undefined, units: number): number {
  const house = House.parse({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: [...SIDES] }],
    parts: [
      {
        part: {
          kind: "window",
          id: "a.front.f1.w1",
          side: "front",
          u: 3,
          v: 1,
          w: 1.6,
          h: 1.4,
          type: "double_hung",
          units,
          trim: true,
          sill: true,
          shutters: false,
          finish: "trim",
          ...(lites ? { lites } : {}),
        },
        p: ["estimated", "low", null, "own"],
      },
    ],
    issues: [],
  });
  return houseGroups(house, { width_m: 8, depth_m: 8, height_m: 6 }, undefined, 0, false).reduce(
    (n, g) => n + g.tris.length / 3,
    0,
  );
}

test("barsOf counts what the window builder draws: two triangles a bar, on every sash and unit count", () => {
  for (const units of [1, 2])
    for (const lites of ["1/1", "2/2", "6/1", "6/6", "4/1", "9"])
      expect(windowTriangles(lites, units) - windowTriangles(undefined, units), `${lites} x${units}`).toBe(
        2 * (barsOf(lites, units) - barsOf(undefined, units)),
      );
});

const YEARS = [1800, 1850, 1875, 1900, 1930, 1950, 1985];
const BOXES: [number, number, number, number][] = [
  [12, 16, 9.6, 3],
  [9, 12, 6.2, 2],
  [16, 20, 9.6, 3],
  [18, 20, 9.6, 3],
  [24, 24, 12.8, 4],
];

test("estimated houses of every period stay under 1,500 triangles on a phone and 2,500 on a desktop", () => {
  for (const [w, d, eave, storeys] of BOXES)
    for (const year of YEARS)
      for (const key of ["a", "b", "c", "d", "e", "f"]) {
        const look = { year, style: null, key };
        for (const low of [true, false]) {
          // A box whose plain windows already pass the limit may not pass it by more than they do.
          const limit = Math.max(low ? 1500 : 2500, trianglesOf(w, d, eave, storeys, undefined, low));
          expect(
            trianglesOf(w, d, eave, storeys, look, low),
            `${year} ${key} ${w}x${d} ${low ? "phone" : "desktop"}`,
          ).toBeLessThanOrEqual(limit);
        }
      }
});

// The counts kept for the phone change in engine/test/town-counts.test.ts use one fixed described window per
// house, so they cannot see these rules: the plain window every house had is the stand-in for that starting point.
test("the invented town draws no more triangles on a phone with the window rules than with the one plain window", () => {
  const file = join(import.meta.dir, "fixtures/packs/zz-testville/data/structures.geojson");
  const features = (
    JSON.parse(readFileSync(file, "utf8")) as {
      features: {
        properties: { ref: string; kind: string; built: number; eaves_m: number; ground_m: number };
        geometry: { coordinates: [number, number][][] };
      }[];
    }
  ).features.filter((f) => f.properties.kind === "house");
  let plain = 0;
  let ruled = 0;
  for (const f of features) {
    const ring = f.geometry.coordinates[0]!;
    const lon = ring.map((p) => p[0]);
    const lat = ring.map((p) => p[1]);
    const w = (Math.max(...lon) - Math.min(...lon)) * 111320 * Math.cos((lat[0]! * Math.PI) / 180);
    const d = (Math.max(...lat) - Math.min(...lat)) * 110540;
    const eave = f.properties.eaves_m - f.properties.ground_m - 0.6;
    const storeys = Math.max(1, Math.round(eave / 3));
    const look = { year: f.properties.built, style: null, key: f.properties.ref };
    plain += trianglesOf(w, d, eave, storeys, undefined, true);
    ruled += trianglesOf(w, d, eave, storeys, look, true);
  }
  expect(plain).toBeGreaterThan(0);
  expect(ruled).toBeLessThanOrEqual(plain);
});
