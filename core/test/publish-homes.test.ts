import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../../engine/src/house/build";
import { houseStep } from "../src/compose/estimate-house";
import { compactHomes, compactHouse, MAX_PUBLISHED_HOMES } from "../src/publish/homes";

const list = (n: number) => ({
  arrangement: "stacked",
  homes: Array.from({ length: n }, (_, i) => ({ number: "1", unit: String(i + 1), label: `1 A ST` })),
});

test("a building at the cap keeps its list as it is", () => {
  const v = list(MAX_PUBLISHED_HOMES);
  expect(compactHomes(v)).toBe(v);
});

test("a 200-unit building publishes a capped list and its whole count", () => {
  const v = compactHomes(list(200)) as { count: number; homes: unknown[] };
  expect(v.count).toBe(200);
  expect(v.homes).toHaveLength(MAX_PUBLISHED_HOMES);
  expect(JSON.stringify(v).length).toBeLessThan(2000);
});

test("one past the cap is cut and counted", () => {
  const v = compactHomes(list(MAX_PUBLISHED_HOMES + 1)) as { count: number; homes: unknown[] };
  expect(v.count).toBe(MAX_PUBLISHED_HOMES + 1);
  expect(v.homes).toHaveLength(MAX_PUBLISHED_HOMES);
});

test("a value that is not a homes list passes through", () => {
  expect(compactHomes(null)).toBeNull();
  expect(compactHomes({ homes: "x" })).toEqual({ homes: "x" });
});

// An invented stacked building, 30 by 15 m, front on the north, made by the repo's own composer: `n` units on one
// box, with the doors and windows the estimator guesses and three finishes each.
const RING: [number, number][] = [
  [0, 0],
  [30, 0],
  [30, 15],
  [0, 15],
];
const stacked = (n: number): House =>
  houseStep({
    ring: RING,
    front_bearing_deg: 0,
    homes: {
      arrangement: "stacked",
      homes: Array.from({ length: n }, (_, i) => ({ number: "1", unit: String(i + 1), span: null })),
    },
    claims: [],
    plans: {},
    foundation_m: 0.5,
    finishes: {
      wall: { color: "#c8b9a0", method: "seen" },
      trim: { color: "#eeeeee" },
      roof: { color: "#555555" },
    },
    guess: { storeys: 4, storey_m: 3, above_floor_m: 12, bay_m: 2.6, door: { width_m: 0.95, height_m: 2.1 } },
  }).house!;
// Object keys in the order a `jsonb` column returns them: shorter first, then bytewise.
const jsonbOrder = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(jsonbOrder)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, jsonbOrder(x)]),
        )
      : v;
const feature = (n: number, fromDb = false) => {
  const house = fromDb ? (jsonbOrder(stacked(n)) as House) : stacked(n);
  return JSON.stringify({ properties: { homes: compactHomes(list(n)), house: compactHouse(house) } });
};

test("a building of 12 homes publishes the same house value as before", () => {
  const h = stacked(MAX_PUBLISHED_HOMES);
  expect(compactHouse(h)).toBe(h);
});

test("a 200-home building's whole feature is at most 2,000 bytes larger than a 12-home one", () => {
  expect(feature(200).length - feature(12).length).toBeLessThanOrEqual(2000);
});

test("the same holds for a house read back from the database in its key order", () => {
  expect(feature(200, true).length - feature(12, true).length).toBeLessThanOrEqual(2000);
  const short = compactHouse(jsonbOrder(stacked(200))) as House;
  expect(short.homes.length).toBeLessThan(200);
  expect(short.parts.filter((e) => e.part.kind === "finish")).toHaveLength(3);
});

const build = (house: House) => {
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    house,
    colors: { wall: "#999999", trim: "#999999", roof: "#999999" },
    wall_height_m: 12,
  })!;
  return {
    mesh: JSON.stringify(built.mesh),
    blank: built.blank,
    drawn: built.drawn.map((d) => [d.home, d.part.id]),
    issues: built.issues,
  };
};

test("the shortened house of 200 homes builds the same geometry and colors as the full one", () => {
  const full = stacked(200);
  const short = compactHouse(full) as House;
  expect(short.homes.length).toBeLessThan(full.homes.length);
  expect(short.parts.filter((e) => e.part.kind === "finish")).toHaveLength(3);
  const a = build(full);
  expect(a.drawn.length).toBeGreaterThan(0);
  expect(build(short)).toEqual(a);
});

test("a home with a finish of its own keeps it, and the building's shell colour stays", () => {
  const full = stacked(200);
  const other = full.parts.find(
    (e) => e.home === "1-77" && e.part.kind === "finish" && e.part.role === "wall",
  )!;
  (other.part as { color: string }).color = "#112233";
  const short = compactHouse(full) as House;
  expect(short.homes.some((h) => h.home === "1-77")).toBe(true);
  expect(build(short)).toEqual(build(full));
});

test("a house with a part that names no home is kept whole", () => {
  const h = stacked(200);
  (h.parts[h.parts.length - 1] as { home?: string }).home = undefined;
  expect(compactHouse(h)).toBe(h);
});
