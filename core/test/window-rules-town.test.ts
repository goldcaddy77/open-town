// The window rules on the invented town's own buildings and years: neighbours of different ages get different
// windows, and a rebuild gives the same ones.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wallWindows } from "../src/estimators/window-rules";

interface Feature {
  properties: { ref: string; kind: string; addr: string; built: number };
  geometry: { coordinates: [number, number][][] };
}
const file = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data/structures.geojson");
const features = (JSON.parse(readFileSync(file, "utf8")) as { features: Feature[] }).features;

/** Front and side wall lengths, metres, from the outline's bounding box. */
function walls(f: Feature): { front: number; side: number } {
  const ring = f.geometry.coordinates[0]!;
  const lon = ring.map((p) => p[0]);
  const lat = ring.map((p) => p[1]);
  const mid = (Math.min(...lat) + Math.max(...lat)) / 2;
  return {
    front: (Math.max(...lon) - Math.min(...lon)) * 111320 * Math.cos((mid * Math.PI) / 180),
    side: (Math.max(...lat) - Math.min(...lat)) * 110540,
  };
}
const patternOf = (f: Feature) => {
  const look = { year: f.properties.built, style: null, key: f.properties.ref };
  const { front, side } = walls(f);
  return JSON.stringify([wallWindows(look, front, 2.6), wallWindows(look, side, 2.6)]);
};

/** Whether a person would see two houses' windows differ: bay count, unit count or sash, or a width 10 cm apart. */
function visiblyDiffer(a: Feature, b: Feature): boolean {
  const [x, y] = [a, b].map((f) => {
    const look = { year: f.properties.built, style: null, key: f.properties.ref };
    const { front, side } = walls(f);
    return [wallWindows(look, front, 2.6), wallWindows(look, side, 2.6)];
  }) as [ReturnType<typeof wallWindows>[], ReturnType<typeof wallWindows>[]];
  return x.some(
    (w, i) =>
      w.bays !== y[i]!.bays ||
      w.units !== y[i]!.units ||
      w.lites !== y[i]!.lites ||
      Math.abs(w.w - y[i]!.w) >= 0.1,
  );
}

const houses = features.filter((f) => f.properties.kind === "house");
// Neighbours: houses on one side of the street (same parity of number), next in number, built in different years.
const bySide = [1, 0].map((parity) =>
  houses
    .filter((f) => parseInt(f.properties.addr, 10) % 2 === parity)
    .sort((a, b) => parseInt(a.properties.addr, 10) - parseInt(b.properties.addr, 10)),
);

test("the invented town has neighbours of different ages to compare", () => {
  const pairs = bySide.flatMap((row) => row.slice(1).map((f, i) => [row[i]!, f] as const));
  expect(pairs.filter(([a, b]) => a.properties.built !== b.properties.built).length).toBeGreaterThan(15);
});

test("neighbouring houses of different ages get different window patterns", () => {
  for (const row of bySide)
    for (let i = 1; i < row.length; i++) {
      const [a, b] = [row[i - 1]!, row[i]!];
      if (a.properties.built === b.properties.built) continue;
      expect(visiblyDiffer(a, b), `${a.properties.ref} and ${b.properties.ref}`).toBe(true);
    }
});

test("the town's houses do not share a handful of patterns, and a rebuild gives the same ones", () => {
  const patterns = houses.map(patternOf);
  expect(new Set(patterns).size).toBeGreaterThanOrEqual(Math.ceil(houses.length * 0.8));
  expect(houses.map(patternOf)).toEqual(patterns);
});

test("one period's houses vary with the key: 200 keys in one year give several patterns", () => {
  const set = new Set(
    Array.from({ length: 200 }, (_, i) =>
      JSON.stringify(wallWindows({ year: 1985, style: null, key: `k${i}` }, 12, 2.6)),
    ),
  );
  expect(set.size).toBeGreaterThanOrEqual(6);
});
