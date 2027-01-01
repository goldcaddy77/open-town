// The far roads that lie on the area's real ground are part of that ground, as paving is: on the invented block's sloping,
// noisy ground, at points along every far road inside the ground's square, road is on top of the grass from near and from
// far; past the square a road is still a strip; and the triangles of ground and roads rise by no more than 5%.
// Takes about 1 s: it builds the ground over a square 840 m across from three views, with and without the far roads.
import { expect, test } from "bun:test";
import type { Backdrop } from "@opentown/contracts";
import { buildBackdrop } from "../../core/src/publish/backdrop";
import { AREA_HALF, inventedTown } from "../../tests/support/backdrop-town";
import { Ground, type Pt } from "../src/ground";
import { farRoadOutlines, sectorSoup, splitRoadAtSquare } from "../src/render/backdrop";
import { healSeams } from "../src/seams";
import { flatWithin, isFlat, selectLeaves, sharedNodes } from "../src/terrain-lod";

const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};
/** Scan noise of up to 4 cm on the scan's own 2 m lattice, bilinear between. */
const noise = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 2), Math.floor(n / 2)];
  const [u, v] = [e / 2 - i, n / 2 - j];
  return (
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v
  );
};
/** A hillside with swells a few metres across, and noise. */
const land = (e: number, n: number) =>
  0.05 * e + 0.03 * n + 0.35 * Math.sin(e / 6) + 0.3 * Math.cos(n / 5) + noise(e, n);

type Tri = number[];
// The ground's square is cut in to 420 m, so the invented roads, which reach 520 m, cross its edge.
const file: Backdrop = {
  ...buildBackdrop({ ...inventedTown(1500, 600), originH: 0 }).file,
  flat_half_m: 420,
};
const haze: [number, number, number] = [0.8, 0.88, 0.92];
const half = file.flat_half_m;

const onlyRoads = (f: Backdrop): Backdrop => ({
  ...f,
  land: { ...f.land, cells: f.land.cells.map(() => [] as number[]) },
  sectors: f.sectors.map((x) => ({ ...x, near: [], far: [], wood: [], trees: [] })),
});
const triangles = (a: ArrayLike<number>): Tri[] => {
  const out: Tri[] = [];
  for (let k = 0; k + 8 < a.length; k += 9) out.push(Array.from({ length: 9 }, (_, i) => a[k + i]!));
  return out;
};
/** The strips the background draws for its roads: on this ground (`land`), or with no ground heights (every strip whole, as before). */
const strips = (heights = true): Tri[] => {
  const roads = onlyRoads(file);
  return file.sectors.flatMap((_, s) =>
    triangles(sectorSoup(roads, s, haze, heights ? land : undefined).positions),
  );
};

const outlines = farRoadOutlines(file);
const withRoads = new Ground({
  base: land,
  pavings: outlines.map((polygon) => ({ polygon, rank: 4, group: 0, tag: -1, keep: true })),
});
const without = new Ground({ base: land });

/** The ground the way the terrain makes it from where a walker stands: grass, and the paving as one list. */
function view(g: Ground, walker: Pt): { grass: Tri[]; paving: Tri[] } {
  const leaves = selectLeaves(
    [file.at[0] - half, file.at[1] - half],
    [file.at[0] + half, file.at[1] + half],
    walker,
    (m, s, d) =>
      !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
    (m, s, tol) => g.simplifiable(m, [m[0] + s, m[1] + s], tol),
    (m, s) => g.touches(m, [m[0] + s, m[1] + s]),
  );
  const shared = sharedNodes(leaves);
  const grass: number[] = [];
  const paving: number[] = [];
  leaves.forEach((l, i) => {
    const m = g.mesh(
      l.min,
      [l.min[0] + l.size, l.min[1] + l.size],
      l.size / l.cells,
      shared[i]!,
      l.simplify ?? 0,
    );
    for (const v of m.ground) grass.push(v);
    for (const v of m.paving[0] ?? []) paving.push(v);
  });
  return { grass: triangles(healSeams(grass, paving)), paving: triangles(healSeams(paving, grass)) };
}

/** Triangles by 8 m cell, and the highest one over a point (east, north). */
function index(tris: readonly Tri[]) {
  const grid = new Map<string, Tri[]>();
  for (const t of tris) {
    const xs = [t[0]!, t[3]!, t[6]!];
    const zs = [t[2]!, t[5]!, t[8]!];
    for (let a = Math.floor(Math.min(...xs) / 8); a <= Math.floor(Math.max(...xs) / 8); a++)
      for (let b = Math.floor(Math.min(...zs) / 8); b <= Math.floor(Math.max(...zs) / 8); b++) {
        const list = grid.get(`${a},${b}`);
        if (list) list.push(t);
        else grid.set(`${a},${b}`, [t]);
      }
  }
  return (e: number, n: number): number | null => {
    let top: number | null = null;
    for (const t of grid.get(`${Math.floor(e / 8)},${Math.floor(-n / 8)}`) ?? []) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = t as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const [an, bn, cn] = [-az, -bz, -cz];
      const den = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
      if (Math.abs(den) < 1e-12) continue;
      const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / den;
      const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / den;
      if (u >= -1e-9 && v >= -1e-9 && 1 - u - v >= -1e-9)
        top = Math.max(top ?? -Infinity, u * ay + v * by + (1 - u - v) * cy);
    }
    return top;
  };
}

/** Points along every far road inside the square: its middle line and both sides a little in from its edge. */
function roadPoints(): Pt[] {
  const out: Pt[] = [];
  for (const w of file.sectors)
    for (let i = 0; i < w.roads.length; i += 5) {
      const [x1, y1, x2, y2] = [w.roads[i]!, w.roads[i + 1]!, w.roads[i + 2]!, w.roads[i + 3]!].map(
        (v) => v / 10,
      ) as [number, number, number, number];
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const reach = (w.roads[i + 4]! / 20) * 0.8;
      const [nx, ny] = [(-(y2 - y1) / len) * reach, ((x2 - x1) / len) * reach];
      for (const t of [0.15, 0.5, 0.85])
        for (const side of [-1, 0, 1]) {
          const p: Pt = [x1 + (x2 - x1) * t + nx * side, y1 + (y2 - y1) * t + ny * side];
          if (Math.max(Math.abs(p[0]), Math.abs(p[1])) < half - 1)
            out.push([file.at[0] + p[0], file.at[1] + p[1]]);
        }
    }
  return out;
}

const WALKERS: Pt[] = [
  [AREA_HALF[0] + 15, 4],
  [-500, 350],
  [0, 650],
];

test("the invented block has far roads inside the ground's square, and the ground is hilly and noisy", () => {
  expect(half).toBeGreaterThan(400);
  expect(outlines.length).toBeGreaterThan(5);
  expect(roadPoints().length).toBeGreaterThan(300);
  let top = 0;
  for (let e = -60; e < 60; e += 0.37) top = Math.max(top, Math.abs(noise(e, e * 0.7)));
  expect(top).toBeGreaterThan(0.03);
  expect(land(300, 0) - land(-300, 0)).toBeGreaterThan(20);
});

test("at points along every far road inside the ground's square, road is on top of the grass, from near and from far", () => {
  const far = strips();
  const points = roadPoints();
  let found = 0;
  for (const walker of WALKERS) {
    const v = view(withRoads, walker);
    const road = index([...v.paving, ...far]);
    const grass = index(v.grass);
    for (const [e, n] of points) {
      const r = road(e, n);
      const g = grass(e, n);
      // Road is drawn there, and no grass stands above it.
      if (r === null) throw new Error(`no road at ${e.toFixed(1)}, ${n.toFixed(1)} from ${walker}`);
      if (g !== null && g > r + 1e-6)
        throw new Error(
          `grass ${(g - r).toFixed(3)} m over the road at ${e.toFixed(1)}, ${n.toFixed(1)} from ${walker}`,
        );
      found++;
    }
  }
  expect(found).toBe(points.length * WALKERS.length);
}, 60_000);

test("past the ground's square a far road is still a strip, and no strip corner lies inside the square", () => {
  const drawn = strips();
  let outside = 0;
  for (const t of drawn)
    for (const o of [0, 3, 6]) {
      const m = Math.max(Math.abs(t[o]! - file.at[0]), Math.abs(-t[o + 2]! - file.at[1]));
      // A corner inside the square would be a strip the ground draws as well: it lies on the square's edge or past it.
      expect(m).toBeGreaterThan(half - 1e-3);
      if (m > half + 1e-3) outside++;
    }
  expect(outside).toBeGreaterThan(100);
});

test("a strip that crosses the square's edge is cut there: the part inside and the parts outside add up to the strip", () => {
  const strip: [number, number][] = [
    [half - 3, 0],
    [half + 3, 0],
    [half + 3, 5],
    [half - 3, 5],
  ];
  const { inside, outside } = splitRoadAtSquare(strip, half);
  expect(inside).not.toBeNull();
  const area = (p: readonly [number, number][]) =>
    Math.abs(
      p.reduce((s, a, k) => s + a[0] * p[(k + 1) % p.length]![1] - p[(k + 1) % p.length]![0] * a[1], 0),
    ) / 2;
  expect(area(inside!) + outside.reduce((s, p) => s + area(p), 0)).toBeCloseTo(30, 6);
  expect(area(inside!)).toBeCloseTo(15, 6);
  // Wholly inside: no strip; wholly outside: no ground.
  expect(
    splitRoadAtSquare(
      strip.map(([e, n]) => [e - 20, n] as [number, number]),
      half,
    ).outside,
  ).toEqual([]);
  expect(
    splitRoadAtSquare(
      strip.map(([e, n]) => [e + 20, n] as [number, number]),
      half,
    ).inside,
  ).toBeNull();
});

test("the triangles of ground and roads rise by no more than 5% when the far roads join the ground", () => {
  // Before: the ground without the roads, and every strip whole. After: the ground with them, and the strips past the square.
  const [before, after] = [strips(false).length, strips().length];
  expect(after).toBeLessThan(before);
  for (const walker of WALKERS) {
    const [a, b] = [view(without, walker), view(withRoads, walker)];
    expect(b.grass.length + b.paving.length + after).toBeLessThanOrEqual((a.grass.length + before) * 1.05);
  }
}, 60_000);

test("strips that run round a closed loop are two outlines, none of which touches itself", () => {
  // A twelve-sided ring of far road, 40 m across, in tenths of a metre: each joint turns 30 degrees, within a chain's limit.
  const corner = (k: number) => [
    Math.round(400 * Math.cos((k * Math.PI) / 6)),
    Math.round(400 * Math.sin((k * Math.PI) / 6)),
  ];
  const roads = Array.from({ length: 12 }, (_, k) => [...corner(k), ...corner((k + 1) % 12), 70]).flat();
  const ring = farRoadOutlines({
    sectors: [{ roads }] as never,
    flat_half_m: 100,
    at: [0, 0],
  });
  // Eleven strips make one run; the twelfth would close it back on its first point, so it is left its own outline.
  expect(ring).toHaveLength(2);
  expect(ring.map((p) => p.length).sort((a, b) => a - b)[0]).toBe(4);
});

test("a strip that leads into a loop is its own outline: the loop closes on a point inside the run, none touches itself", () => {
  const corner = (k: number) => [
    Math.round(400 * Math.cos((k * Math.PI) / 6)),
    Math.round(400 * Math.sin((k * Math.PI) / 6)),
  ];
  // One straight strip, in line with the ring's first side, so the run would close onto a point that is not its first.
  const roads = [
    454,
    -200,
    400,
    0,
    70,
    ...Array.from({ length: 12 }, (_, k) => [...corner(k), ...corner((k + 1) % 12), 70]).flat(),
  ];
  const outlines = farRoadOutlines({ sectors: [{ roads }] as never, flat_half_m: 100, at: [0, 0] });
  expect(outlines).toHaveLength(2);
});
