// What the real ground costs to build, on the invented block repeated into a town: about 60 roads, 300 driveways and
// one pond over noisy land. The work of one height lookup is counted (not timed) and does not grow with how many roads
// and driveways there are; the triangles of roads, curbs, sidewalks and driveways stay under a total, cut only where the
// surface bends.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { type Cut, Ground, type Lot, type Pt } from "../src/ground";
import { crownColumns, ribbon, roadWays } from "../src/recipes/ribbon";
import { surface } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};
/** The scan: a slope, swells and 3 to 5 cm of noise on a 2 m lattice. */
const land = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 2), Math.floor(n / 2)];
  const [u, v] = [e / 2 - i, n / 2 - j];
  const noise =
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v;
  return 0.03 * e + 0.02 * n + 0.3 * Math.sin(e / 9) + noise;
};

const BLOCK_M = 100;
const line = (id: string, pts: Pt[]): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => at(e, n)) },
    properties: {
      _id: id,
      "road.surface_width_m": 7,
      "road.sidewalk_left_m": 2,
      "road.sidewalk_right_m": 2,
    },
  }) as unknown as ChunkFeature;
const polygon = (id: string, ring: readonly Pt[]): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!].map(([e, n]) => at(e, n))] },
    properties: { _id: id },
  }) as unknown as ChunkFeature;

/** A town of `cols` x `rows` blocks: each has an east road, a north road and ten driveways on the east road's north curb. */
function town(cols: number, rows: number) {
  const roads: ChunkFeature[] = [];
  const driveRings: Pt[][] = [];
  const cuts: Cut[] = [];
  const lots: Lot[] = [];
  for (let c = 0; c < cols; c++)
    for (let r = 0; r < rows; r++) {
      const [x, y] = [c * BLOCK_M, r * BLOCK_M];
      roads.push(
        line(`e${c}-${r}`, [
          [x, y],
          [x + BLOCK_M, y],
        ]),
        line(`n${c}-${r}`, [
          [x, y],
          [x, y + BLOCK_M],
        ]),
      );
      // A house a block, set on its own level.
      lots.push({
        polygon: [
          [x + 30, y + 30],
          [x + 50, y + 30],
          [x + 50, y + 50],
          [x + 30, y + 50],
        ],
        h: land(x + 40, y + 40),
      });
      for (let k = 0; k < 10; k++) {
        const x0 = x + 8 + 9 * k;
        const ring: Pt[] = [
          [x0, y + 6],
          [x0 + 3, y + 6],
          [x0 + 3, y + 14],
          [x0, y + 14],
        ];
        driveRings.push(ring);
        // Each drive sinks 1 m toward its house: a cut the ground opens for.
        cuts.push({ polygon: ring, from: [x0 + 1.5, y + 6], to: [x0 + 1.5, y + 14], sill_m: -1 });
      }
    }
  // One pond in the middle of the middle block.
  const [pc, pr] = [Math.floor(cols / 2), Math.floor(rows / 2)];
  const centre: Pt = [pc * BLOCK_M + 55, pr * BLOCK_M + 60];
  const pondRing: Pt[] = Array.from({ length: 12 }, (_, k) => {
    const a = (k / 12) * 2 * Math.PI;
    return [centre[0] + 14 * Math.cos(a), centre[1] + 14 * Math.sin(a)];
  });
  const spec = { recipe: "ribbon" } as never;
  const ways = roadWays(roads, spec, frame, land, 0.06);
  const g = new Ground({
    base: land,
    ways: [...ways.values()],
    cuts,
    lots,
    waters: [{ polygon: pondRing, level: land(centre[0], centre[1]) - 0.4 }],
  });
  return { roads, driveRings, pondRing, ways, g, spec };
}

const ctxOf = (t: ReturnType<typeof town>): RecipeContext => ({
  frame,
  settings: {},
  materials: {},
  hash: () => 7,
  lowPower: false,
  groundHeight: (e, n) => t.g.height(e, n),
  baseHeight: (e, n) => t.g.landHeight(e, n),
  scanHeight: land,
  standHeight: (e, n) => t.g.standHeight(e, n),
  ways: t.ways,
  driveways: t.driveRings,
});

const trianglesOf = (o: THREE.Object3D): number => {
  let n = 0;
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) n += m.geometry.getAttribute("position").count / 3;
  });
  return n;
};

/** Points spread over a block's interior, on the roads, the sidewalks, the drives and the lawn. */
const probes = (cols: number, rows: number): Pt[] => {
  const out: Pt[] = [];
  for (let e = 1.3; e < cols * BLOCK_M - 1; e += 3.7)
    for (let n = 1.1; n < rows * BLOCK_M - 1; n += 3.9) out.push([e, n]);
  return out;
};

const workPerLookup = (t: ReturnType<typeof town>, pts: readonly Pt[]) => {
  const before = { ...t.g.work };
  for (const [e, n] of pts) t.g.height(e, n);
  const lookups = t.g.work.lookups - before.lookups;
  return { lookups, perLookup: (t.g.work.candidates - before.candidates) / lookups };
};

const DRIVES = (t: ReturnType<typeof town>) => t.driveRings.length;

test("a height lookup looks at the same few things with 60 roads and 300 driveways as with 8 roads and 40", () => {
  const small = town(2, 2);
  const big = town(6, 5);
  expect(big.roads.length).toBe(60);
  expect(DRIVES(big)).toBe(300);
  const a = workPerLookup(small, probes(2, 2));
  const b = workPerLookup(big, probes(2, 2));
  // The same points, in a town 7 times larger: the same work each (the extra things lie far from them).
  expect(a.lookups).toBe(b.lookups);
  expect(b.perLookup).toBeLessThanOrEqual(a.perLookup + 0.5);
  // And across the whole big town it stays a few things: the old way walked all 60 roads and the pond every time.
  const whole = workPerLookup(big, probes(6, 5));
  expect(whole.perLookup).toBeLessThan(25);
  expect(whole.perLookup).toBeLessThan(60 / 2);
});

test("a point worked out once is not worked out again, and the index changes no height", () => {
  const big = town(6, 5);
  const [e, n] = [3 * BLOCK_M + 4.4, 2 * BLOCK_M + 2.2];
  const first = big.g.landHeight(e, n);
  const done = { ...big.g.work };
  expect(big.g.landHeight(e, n)).toBe(first);
  expect(big.g.work).toEqual(done);
  // A block of the big town, alone, gives the same land at every point inside it (neighbours reach only 1.5 m).
  const alone = town(1, 1);
  let checked = 0;
  for (let x = 2.1; x < BLOCK_M - 8; x += 1.9)
    for (let y = 2.3; y < BLOCK_M - 8; y += 2.1) {
      // A road that meets another takes the other's height where they meet, so a straight road's end, and the run to it (eased back over 12 m), moves a centimetre or so.
      expect(Math.abs(alone.g.landHeight(x, y) - town(6, 5).g.landHeight(x, y))).toBeLessThan(2e-2);
      checked++;
      if (checked > 40) return;
    }
});

test("roads, curbs, sidewalks and driveways of 60 roads and 300 drives stay under 60,000 triangles, cut where the surface bends", () => {
  const t = town(6, 5);
  const ctx = ctxOf(t);
  const strips = trianglesOf(ribbon.build(t.roads, t.spec, ctx).object);
  const paving = trianglesOf(
    surface.build(
      t.driveRings.map((r, i) => polygon(`d${i}`, r)),
      { recipe: "surface" } as never,
      ctx,
    ).object,
  );
  expect(strips + paving).toBeLessThan(60_000);
  // Cut only where it bends: far fewer than a cut every 2 m and six across.
  // (a node every 2 m would be 49 cuts inside each 100 m road).
  const cuts = [...t.ways.values()].map((w) => w.bends(0, 0, 1).length);
  expect(Math.max(...cuts)).toBeLessThan(25);
  expect(cuts.reduce((a, b) => a + b) / cuts.length).toBeLessThan(15);
  // The crown is followed to 2 cm with two pieces; a higher crown takes more.
  expect(crownColumns(0)).toBe(1);
  expect(crownColumns(0.06)).toBe(2);
  expect(crownColumns(0.2)).toBe(4);
});

test("a skirt asks the ground about each place along a road edge once, not once for each span and quad beside it", () => {
  const t = town(1, 1);
  const asked = new Map<string, number>();
  const ctx = {
    ...ctxOf(t),
    groundHeight: (e: number, n: number) => {
      const key = `${e.toFixed(6)},${n.toFixed(6)}`;
      asked.set(key, (asked.get(key) ?? 0) + 1);
      return t.g.height(e, n);
    },
  };
  ribbon.build(t.roads.slice(0, 1), t.spec, ctx);
  const total = [...asked.values()].reduce((a, b) => a + b, 0);
  expect(total).toBeGreaterThan(0);
  // Nine questions for each skirt place, one answer each: no place is asked about more than a few times.
  expect(Math.max(...asked.values())).toBeLessThanOrEqual(4);
  expect(total / asked.size).toBeLessThan(1.6);
});
