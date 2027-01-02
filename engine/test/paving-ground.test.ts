// Paving as part of the ground, on an invented sloping, noisy block with 44 driveways, walks and patios: narrow, curved,
// overlapping, and one running down the steepest yard. Paving is the top surface inside every outline and grass is the
// top just outside, from near and from 100 m away; no edge between paving, grass and sidewalk is open; the triangles
// stay under the cap on the block repeated to about 1,500 outlines; and one rebuild's work is counted.
// Takes about 6 s: it builds the block's ground and paving from three views, and the block repeated, as the terrain does.
import { describe, expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { insideSimple, ringCcw } from "../src/driveway";
import { Ground, isSimpleRing, type Paving, type Pt, segDistance, simplifyRing } from "../src/ground";
import { entranceMeshes } from "../src/recipes/entrances";
import { ribbon, roadWays } from "../src/recipes/ribbon";
import { PAVING_RANK, pavingsOf, SURFACE_LIFT_M, surface, surfaceTriangles } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { healSeams } from "../src/seams";
import { Terrain } from "../src/terrain";
import {
  flatWithin,
  isFlat,
  type Leaf,
  NEAR_M,
  selectLeaves,
  sharedNodes,
  simplifyWithin,
} from "../src/terrain-lod";
import { openEdges, type Tri } from "./open-edges";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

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
/** A hillside: a steady slope, swells a few metres across, and noise. */
const land = (e: number, n: number) =>
  0.08 * e + 0.05 * n + 0.35 * Math.sin(e / 6) + 0.3 * Math.cos(n / 5) + noise(e, n);

type Outline = { ring: Pt[]; kind: "driveway" | "walk" | "patio"; steep?: boolean };

const rect = (e: number, n: number, w: number, d: number): Pt[] => [
  [e, n],
  [e + w, n],
  [e + w, n + d],
  [e, n + d],
];
/** A walk 1.2 m wide along a curve of `len` metres bending sideways. */
function curved(e: number, n: number, len: number, bend: number): Pt[] {
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let k = 0; k <= 4; k++) {
    const t = k / 4;
    const c: Pt = [e + bend * Math.sin(t * Math.PI), n + len * t];
    const a = Math.atan2(len, bend * Math.PI * Math.cos(t * Math.PI));
    const [nx, ny] = [-Math.sin(a) * 0.6, Math.cos(a) * 0.6];
    left.push([c[0] + nx, c[1] + ny]);
    right.push([c[0] - nx, c[1] - ny]);
  }
  return [...right, ...left.reverse()];
}

/** One block of 44 outlines at an offset: houses 18 m apart, each with a drive, a straight and a curved walk and some patios. */
function block(oe: number, on: number): Outline[] {
  const out: Outline[] = [];
  for (let k = 0; k < 8; k++) {
    const e = oe + k * 18;
    out.push({ ring: rect(e + 2, on + 6, 3, 12), kind: "driveway" });
    out.push({ ring: rect(e + 6, on + 6, 1, 9), kind: "walk" });
    out.push({ ring: curved(e + 10, on + 6, 9, 3), kind: "walk" });
    // A patio that overlaps the walk and the drive beside it.
    out.push({ ring: rect(e + 4.5, on + 14, 4, 3), kind: "patio" });
    out.push({ ring: rect(e + 12, on + 17, 3, 3), kind: "patio" });
  }
  // The steepest yard: a drive and a narrow walk running straight down the fall line of a short hillside.
  out.push({ ring: rect(oe + 150, on + 6, 2.6, 16), kind: "driveway", steep: true });
  out.push({ ring: rect(oe + 154, on + 6, 0.9, 16), kind: "walk", steep: true });
  out.push({ ring: rect(oe + 152.6, on + 12, 1.4, 6), kind: "walk", steep: true });
  out.push({ ring: rect(oe + 150.5, on + 20, 5, 3), kind: "patio", steep: true });
  return out;
}

/** The steepest yard falls 2.5 m in 16 m on top of the hillside. */
const steepLand = (e: number, n: number) =>
  land(e, n) +
  2.5 * Math.min(1, Math.max(0, (n - 6) / 16)) * Math.min(1, Math.max(0, 1 - Math.abs(e - 153) / 12));

const paved = (list: readonly Outline[], base: (e: number, n: number) => number): Paving[] =>
  list.map((o, i) => ({ polygon: o.ring, rank: PAVING_RANK[o.kind]!, group: 0, tag: i }));

const outlines = block(0, 0);
const ground = () => new Ground({ base: steepLand, pavings: paved(outlines, steepLand) });

interface Drawn {
  grass: Tri[];
  paving: Tri[];
  leaves: Leaf[];
}

const listTriangles = (a: ArrayLike<number>): Tri[] => {
  const out: Tri[] = [];
  for (let k = 0; k + 8 < a.length; k += 9) out.push(Array.from({ length: 9 }, (_, i) => a[k + i]!));
  return out;
};

/** The pieces of ground and paving the terrain draws for a walker, joined as it joins them. */
function drawn(g: Ground, min: Pt, max: Pt, walker: Pt): Drawn {
  const leaves = selectLeaves(
    min,
    max,
    walker,
    (m, s, d) =>
      !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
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
  return {
    grass: listTriangles(healSeams(grass, paving)),
    paving: listTriangles(healSeams(paving, grass)),
    leaves,
  };
}

const indexed = new WeakMap<Drawn, Map<string, [Tri, "grass" | "paving"][]>>();
/** The triangles of a view by 8 m cell of their box, found once. */
function indexOf(d: Drawn) {
  let grid = indexed.get(d);
  if (grid) return grid;
  grid = new Map();
  for (const [kind, list] of [
    ["grass", d.grass],
    ["paving", d.paving],
  ] as const)
    for (const t of list) {
      const xs = [t[0]!, t[3]!, t[6]!];
      const zs = [t[2]!, t[5]!, t[8]!];
      for (let a = Math.floor(Math.min(...xs) / 8); a <= Math.floor(Math.max(...xs) / 8); a++)
        for (let b = Math.floor(Math.min(...zs) / 8); b <= Math.floor(Math.max(...zs) / 8); b++) {
          const k = `${a},${b}`;
          const cell = grid.get(k);
          if (cell) cell.push([t, kind]);
          else grid.set(k, [[t, kind]]);
        }
    }
  indexed.set(d, grid);
  return grid;
}

/** The highest triangle over a point, and what it is. */
function topOf(d: Drawn, e: number, n: number): { y: number; kind: "grass" | "paving" } | null {
  let top: { y: number; kind: "grass" | "paving" } | null = null;
  for (const [t, kind] of indexOf(d).get(`${Math.floor(e / 8)},${Math.floor(-n / 8)}`) ?? []) {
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
    const w = 1 - u - v;
    if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
    const y = u * ay + v * by + w * cy;
    if (!top || y > top.y + 1e-9) top = { y, kind };
  }
  return top;
}

/** Points 0.25 m inside every outline's edge midpoints and in its middle, and points 0.3 m outside of them that lie in no outline. */
function samples(list: readonly Outline[]): { inside: [Pt, number][]; outside: Pt[] } {
  const inside: [Pt, number][] = [];
  const outside: Pt[] = [];
  list.forEach((o, i) => {
    const ring = ringCcw(o.ring);
    const mid: Pt = [
      ring.reduce((s, p) => s + p[0], 0) / ring.length,
      ring.reduce((s, p) => s + p[1], 0) / ring.length,
    ];
    // A bent outline's middle may lie outside it: only keep what is inside.
    if (insideSimple(ring, mid[0], mid[1])) inside.push([mid, i]);
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % ring.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) return;
      // Counter-clockwise: the inside is on the left of a -> b.
      const [nx, ny] = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      for (const t of [0.25, 0.5, 0.75]) {
        const base: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const into: Pt = [base[0] + nx * 0.25, base[1] + ny * 0.25];
        const out: Pt = [base[0] - nx * 0.3, base[1] - ny * 0.3];
        if (insideSimple(ring, into[0], into[1])) inside.push([into, i]);
        if (!list.some((q) => insideSimple(q.ring, out[0], out[1]))) outside.push(out);
      }
    });
  });
  return { inside, outside };
}

const REGION_MIN: Pt = [-64, -64];
const REGION_MAX: Pt = [320, 192];
/** Near the steep yard, near the houses, and 100 m and more from every outline. */
const WALKERS: Pt[] = [
  [152, 14],
  [60, 10],
  [60, 140],
];

test("the invented block has 44 outlines on sloping, noisy ground: narrow, curved, overlapping, one down the steepest yard", () => {
  expect(outlines.length).toBeGreaterThanOrEqual(40);
  expect(outlines.filter((o) => o.ring.length > 6).length).toBeGreaterThanOrEqual(8);
  expect(
    outlines.filter(
      (o) => o.ring.length === 4 && Math.min(...o.ring.map((p) => p[0])) > 0 && o.kind === "walk",
    ).length,
  ).toBeGreaterThan(8);
  // Some outline overlaps another.
  let overlaps = 0;
  for (const a of outlines)
    for (const b of outlines) if (a !== b && b.ring.some((p) => insideSimple(a.ring, p[0], p[1]))) overlaps++;
  expect(overlaps).toBeGreaterThan(0);
  // The steep yard falls at least 12% along its drive, and the land is noisy to 3 cm and more.
  const drop = steepLand(151.3, 22) - steepLand(151.3, 6);
  expect(drop / 16).toBeGreaterThan(0.12);
  let top = 0;
  for (let e = 0; e < 60; e += 0.37)
    for (let n = 0; n < 60; n += 0.41) top = Math.max(top, Math.abs(noise(e, n)));
  expect(top).toBeGreaterThan(0.03);
});

test("at every walker position, paving is the top surface inside each outline and grass is the top just outside", () => {
  const g = ground();
  const { inside, outside } = samples(outlines);
  expect(inside.length).toBeGreaterThan(600);
  expect(outside.length).toBeGreaterThan(100);
  // Every outline is sampled inside at least once.
  expect(new Set(inside.map(([, i]) => i)).size).toBe(outlines.length);
  for (const walker of WALKERS) {
    const d = drawn(g, REGION_MIN, REGION_MAX, walker);
    const bad: string[] = [];
    for (const [p, i] of inside) {
      const top = topOf(d, p[0], p[1]);
      if (top?.kind !== "paving") bad.push(`inside ${i} at ${p.map((x) => x.toFixed(2))} is ${top?.kind}`);
    }
    for (const p of outside) {
      const top = topOf(d, p[0], p[1]);
      if (top?.kind !== "grass") bad.push(`outside at ${p.map((x) => x.toFixed(2))} is ${top?.kind}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }
  // Where outlines overlap the same one wins every time: a driveway over a walk over a patio.
  const [d1, d2] = [
    drawn(g, REGION_MIN, REGION_MAX, WALKERS[0]!),
    drawn(ground(), REGION_MIN, REGION_MAX, WALKERS[0]!),
  ];
  expect(g.pavingAt(4.75, 15.5)?.tag).toBe(0);
  expect(outlines[3]!.kind).toBe("patio");
  expect(insideSimple(outlines[3]!.ring, 4.75, 15.5)).toBe(true);
  // Built twice, the paving is the same triangles in the same order.
  expect(d1.paving).toEqual(d2.paving);
});

test("the old way, a separate sheet lifted 2 cm over the ground, is covered by grass in places from 100 m away", () => {
  // The paving as the surface recipe drew it, lifted 2 cm over a copy of the land, under the ground as it is drawn far away.
  const g = new Ground({ base: steepLand });
  const d = drawn(g, REGION_MIN, REGION_MAX, WALKERS[2]!);
  const sheet: Tri[] = outlines.flatMap((o) =>
    listTriangles(surfaceTriangles(o.ring as [number, number][], steepLand)),
  );
  const far: Drawn = { ...d, paving: sheet };
  const { inside } = samples(outlines);
  let covered = 0;
  for (const [p] of inside) if (topOf(far, p[0], p[1])?.kind !== "paving") covered++;
  expect(SURFACE_LIFT_M).toBe(0.02);
  expect(covered).toBeGreaterThan(0);
});

test("no edge between paving, grass, a sidewalk and front steps is open", () => {
  const road: ChunkFeature = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [at(-70, 0), at(0, 0), at(70, 0)] },
    properties: {
      _id: "street",
      "road.surface_width_m": 7,
      "road.sidewalk_left_m": 2,
      "road.sidewalk_right_m": 2,
    },
  } as unknown as ChunkFeature;
  const ways = roadWays([road], { recipe: "ribbon" } as never, frame, steepLand, 0.06);
  // Drives from the sidewalk's edge up the hillside, and a walk that crosses the strip.
  const list: Outline[] = [
    { ring: rect(-30, 3, 3, 12), kind: "driveway" },
    { ring: rect(-24, 2, 1.2, 9), kind: "walk" },
    { ring: curved(-14, 2, 9, 3), kind: "walk" },
    { ring: rect(-30, 9, 8, 3), kind: "patio" },
  ];
  const g = new Ground({ base: steepLand, ways: [...ways.values()], pavings: paved(list, steepLand) });
  const ctx: RecipeContext = {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: steepLand,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways: [list[0]!.ring],
  };
  const strips = ribbon.build([road], { recipe: "ribbon" } as never, ctx);
  const stripTris: Tri[] = [];
  strips.object.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) stripTris.push(...listTriangles(m.geometry.getAttribute("position").array));
  });
  // Front steps at the top of each walk and of the drive, going down over the paving.
  const door = (e: number, n: number, bearing: number) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: at(e, n) },
    properties: {
      _id: `door${e}`,
      "door.positions": [{ position: at(e, n), bearing_deg: bearing, steps: 3, rise_m: 0.6 }],
    },
  });
  const stepTris: Tri[] = [];
  const doors = [door(-23.4, 11, 180), door(-28.5, 15, 180), door(-14, 11, 180)] as unknown as ChunkFeature[];
  for (const [i, f] of doors.entries())
    for (const { mesh } of entranceMeshes([{ f, owner: i }], frame, true, (e, n) => g.height(e, n)))
      stepTris.push(...listTriangles(mesh.geometry.getAttribute("position").array));
  expect(stepTris.length).toBeGreaterThan(0);
  for (const walker of [
    [-20, 8],
    [-20, 90],
  ] as Pt[]) {
    const d = drawn(g, [-64, -64], [64, 64], walker);
    // The road runs on past the block's edge, where there is no ground to meet: only the block itself counts.
    const open = openEdges([d.grass, stripTris, d.paving, stepTris], [0, 2]).filter(
      (o) => Math.abs(o.at[0]) < 63,
    );
    expect(
      open
        .slice(0, 5)
        .map((o) =>
          JSON.stringify([o.group, (o as never as { a: V }).a.map((x) => Math.round(x * 1000) / 1000)]),
        ),
    ).toEqual([]);
  }
});

type V = readonly [number, number, number];

test("the block repeated to about 1,500 outlines stays under 45,000 triangles of ground and paving from every view", () => {
  const all: Outline[] = [];
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) all.push(...block(a * 200, b * 60));
  expect(all.length).toBeGreaterThan(1450);
  expect(all.length).toBeLessThan(1650);
  const g = new Ground({ base: steepLand, pavings: paved(all, steepLand) });
  const min: Pt = [-64, -64];
  const max: Pt = [1280, 400];
  const memo = new Map<string, number>();
  let worst = 0;
  for (const walker of [
    [150, 14],
    [600, 150],
    [1100, 300],
    [-40, -40],
  ] as Pt[]) {
    const leaves = selectLeaves(
      min,
      max,
      walker,
      (m, s, d) =>
        !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
      (m, s, tol) => g.simplifiable(m, [m[0] + s, m[1] + s], tol),
    );
    const shared = sharedNodes(leaves);
    let sum = 0;
    leaves.forEach((l, i) => {
      const key = `${l.min},${l.size},${l.cells},${l.simplify},${JSON.stringify(shared[i])}`;
      if (!memo.has(key)) {
        const m = g.mesh(
          l.min,
          [l.min[0] + l.size, l.min[1] + l.size],
          l.size / l.cells,
          shared[i]!,
          l.simplify ?? 0,
        );
        memo.set(key, (m.ground.length + (m.paving[0]?.length ?? 0)) / 9);
      }
      sum += memo.get(key)!;
    });
    worst = Math.max(worst, sum);
  }
  expect(worst).toBeLessThan(45_000);
});

/** A tiny deterministic hash in [-1, 1]. */
const jitter = (a: number, b: number) => {
  const x = Math.sin(a * 91.7 + b * 17.3) * 24634.6345;
  return 2 * (x - Math.floor(x)) - 1;
};

/** A walk 1.2 m wide, 8 m long, along a gently curving line of `points` points a side, its corners jittered by the scan's few centimetres. */
function winding(e: number, n: number, points: number, id: number): Pt[] {
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let k = 0; k < points; k++) {
    const t = k / (points - 1);
    const c: Pt = [e + 8 * t, n + 0.5 * Math.sin(t * Math.PI + id)];
    const [dx, dy] = [8, 0.5 * Math.PI * Math.cos(t * Math.PI + id)];
    const len = Math.hypot(dx, dy);
    const [nx, ny] = [(-dy / len) * 0.6, (dx / len) * 0.6];
    const j = (s: number): Pt => [0.02 * jitter(id * 100 + k, s), 0.02 * jitter(id * 100 + k, s + 1)];
    left.push([c[0] + nx + j(1)[0], c[1] + ny + j(1)[1]]);
    right.push([c[0] - nx + j(3)[0], c[1] - ny + j(3)[1]]);
  }
  return [...right, ...left.reverse()];
}

/** A block as real as the town's: 1,450 curved outlines of 20 to 60 corners each, on noisy ground. */
function curvedBlock(): Outline[] {
  const out: Outline[] = [];
  for (let a = 0; a < 50; a++)
    for (let b = 0; b < 29; b++) {
      const id = a * 29 + b;
      const points = 10 + (id % 21);
      out.push({ ring: winding(a * 26, b * 13, points, id), kind: id % 3 === 0 ? "driveway" : "walk" });
    }
  return out;
}

test("1,450 curved outlines of 20 to 60 corners on noisy ground stay under 45,000 triangles of grass and paving from three views", () => {
  const all = curvedBlock();
  expect(all.length).toBeGreaterThanOrEqual(1400);
  expect(Math.min(...all.map((o) => o.ring.length))).toBeGreaterThanOrEqual(20);
  expect(Math.max(...all.map((o) => o.ring.length))).toBeLessThanOrEqual(60);
  const g = new Ground({ base: steepLand, pavings: paved(all, steepLand) });
  const min: Pt = [-32, -32];
  const max: Pt = [1300, 400];
  const memo = new Map<string, number>();
  let worst = 0;
  for (const walker of [
    [20, 20],
    [400, 150],
    [1280, 380],
  ] as Pt[]) {
    const leaves = selectLeaves(
      min,
      max,
      walker,
      (m, s, d) =>
        !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
      (m, s, tol) => g.simplifiable(m, [m[0] + s, m[1] + s], tol),
    );
    const shared = sharedNodes(leaves);
    let sum = 0;
    leaves.forEach((l, i) => {
      const key = `${l.min},${l.size},${l.cells},${l.simplify},${JSON.stringify(shared[i])}`;
      if (!memo.has(key)) {
        const m = g.mesh(
          l.min,
          [l.min[0] + l.size, l.min[1] + l.size],
          l.size / l.cells,
          shared[i]!,
          l.simplify ?? 0,
        );
        memo.set(key, (m.ground.length + (m.paving[0]?.length ?? 0)) / 9);
      }
      sum += memo.get(key)!;
    });
    worst = Math.max(worst, sum);
  }
  expect(worst).toBeLessThan(45_000);
});

/** A walk 8 m long, its edges drawn by hand: corners moved across the walk by up to 0.35 m, so simplifying can drop only some and no edge crosses another. */
function handDrawn(e: number, n: number, points: number, id: number): Pt[] {
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let k = 0; k < points; k++) {
    const t = k / (points - 1);
    const c: Pt = [e + 8 * t, n + 0.5 * Math.sin(t * Math.PI + id)];
    const [dx, dy] = [8, 0.5 * Math.PI * Math.cos(t * Math.PI + id)];
    const len = Math.hypot(dx, dy);
    const [nx, ny] = [(-dy / len) * 0.6, (dx / len) * 0.6];
    // Only across the walk, so the corners keep their order along it and no edge can cross another.
    const jl = (0.35 * jitter(id * 100 + k, 1)) / 0.6;
    const jr = (0.35 * jitter(id * 100 + k, 3)) / 0.6;
    left.push([c[0] + nx * (1 + jl), c[1] + ny * (1 + jl)]);
    right.push([c[0] - nx * (1 + jr), c[1] - ny * (1 + jr)]);
  }
  return [...right, ...left.reverse()];
}

/** The distance bands a ground mesh is counted in, metres from the walker: a band is its lower edge up to the next. */
const BANDS = [0, NEAR_M, 90, 250] as const;

/** A block as heavy as the real ones: 27 by 16 hand-drawn walks and drives of 10 to 30 points a side, opened on from its middle. */
function drawnBlock(simplified: boolean) {
  const all: Outline[] = [];
  for (let a = 0; a < 27; a++)
    for (let b = 0; b < 16; b++) {
      const id = a * 16 + b;
      all.push({
        ring: handDrawn(a * 26, b * 13, 10 + (id % 21), id),
        kind: id % 3 === 0 ? "driveway" : "walk",
      });
    }
  expect(all.every((o) => isSimpleRing(o.ring))).toBe(true);
  const g = new Ground({ base: land, pavings: paved(all, land) });
  const [min, max, walker]: [Pt, Pt, Pt] = [
    [-32, -32],
    [742, 248],
    [351, 104],
  ];
  const leaves = selectLeaves(
    min,
    max,
    walker,
    (m, s, d) =>
      !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
    simplified ? (m, s, tol) => g.simplifiable(m, [m[0] + s, m[1] + s], tol) : () => false,
  );
  const shared = sharedNodes(leaves);
  /** Triangles by mesh (grass, paving) and by band of the leaf's distance from the walker. */
  const table = { grass: BANDS.map(() => 0), paving: BANDS.map(() => 0) };
  const meshes = leaves.map((l, i) => {
    const m = g.mesh(
      l.min,
      [l.min[0] + l.size, l.min[1] + l.size],
      l.size / l.cells,
      shared[i]!,
      l.simplify ?? 0,
    );
    const dist = Math.hypot(
      Math.max(l.min[0] - walker[0], 0, walker[0] - (l.min[0] + l.size)),
      Math.max(l.min[1] - walker[1], 0, walker[1] - (l.min[1] + l.size)),
    );
    const band = BANDS.filter((from) => dist >= from).length - 1;
    table.grass[band]! += m.ground.length / 9;
    table.paving[band]! += (m.paving[0]?.length ?? 0) / 9;
    return { leaf: l, dist, ground: m.ground, paving: m.paving[0] ?? [] };
  });
  const total = table.grass.concat(table.paving).reduce((n, v) => n + v, 0);
  return { table, total, meshes };
}

describe("the block of hand-drawn outlines, as heavy as the real ones, from the opening view", () => {
  const whole = drawnBlock(false);
  const simple = drawnBlock(true);
  /** What a failure says: where the triangles are. */
  const report = (d: { table: unknown; total: number }) =>
    JSON.stringify({ bands: BANDS, table: d.table, total: d.total });

  test("costs what the real blocks did: 117,000 to 143,000 triangles of grass and paving with outlines whole", () => {
    expect([report(whole), whole.total >= 117_000 && whole.total <= 143_000]).toEqual([report(whole), true]);
  });

  test("holds grass and paving under 65,000 triangles with outlines simplified, and says which mesh and which band holds them", () => {
    // Each mesh (grass, paving) has a count for every band, so a miss names where it is.
    for (const t of [whole.table, simple.table]) {
      expect(Object.keys(t)).toEqual(["grass", "paving"]);
      expect(t.grass).toHaveLength(BANDS.length);
      expect(t.paving).toHaveLength(BANDS.length);
      expect(t.paving[1]! + t.paving[2]!).toBeGreaterThan(0);
    }
    expect([report(simple), simple.total < 65_000]).toEqual([report(simple), true]);
  });

  test("changes nothing within 30 m of the walker: the near meshes are the same with and without simplifying", () => {
    const nearWhole = whole.meshes.filter((m) => m.dist <= NEAR_M);
    const nearSimple = simple.meshes.filter((m) => m.dist <= NEAR_M);
    expect(nearWhole.length).toBeGreaterThan(0);
    expect(nearWhole.some((m) => m.paving.length > 0)).toBe(true);
    expect(nearSimple.map((m) => m.leaf)).toEqual(nearWhole.map((m) => m.leaf));
    expect(nearSimple.every((m) => !m.leaf.simplify)).toBe(true);
    expect(nearSimple.map((m) => [m.ground, m.paving])).toEqual(nearWhole.map((m) => [m.ground, m.paving]));
    // Farther out the change is real, so the comparison above has something to miss.
    expect(simple.total).toBeLessThan(whole.total);
  });
});

test("simplifying an outline drops corners within the allowance, keeps the rest, and leaves a small paving to the grass far away", () => {
  const ring = winding(0, 0, 30, 7);
  const simple = simplifyRing(ring, 0.1);
  expect(simple.length).toBeLessThan(ring.length);
  // Every corner dropped lies within the allowance of the line kept.
  for (const p of ring)
    expect(
      Math.min(...simple.map((a, i) => segDistance(p, a, simple[(i + 1) % simple.length]!))),
    ).toBeLessThanOrEqual(0.1 + 1e-9);
  expect(simplifyRing(ring, 0)).toEqual(ring);
  expect(simplifyWithin(8)).toBe(0);
  expect(simplifyWithin(512)).toBeGreaterThan(simplifyWithin(64));
  const g = new Ground({
    base: steepLand,
    pavings: [{ polygon: rect(10, 10, 0.5, 0.5), rank: 0, group: 0, tag: 1 }],
  });
  expect(g.mesh([8, 8], [16, 16], 8, {}, 0).paving[0]?.length).toBeGreaterThan(0);
  expect(g.mesh([8, 8], [16, 16], 8, {}, 0.4).paving[0]).toBeUndefined();
  // An outline is the same one a tap names, however it is drawn.
  expect(g.pavingAt(10.2, 10.2)?.tag).toBe(1);
});

test("an outline whose simplification would cross itself is drawn whole, so no paving lands on the grass of a notch", () => {
  const ring: Pt[] = [
    [0, 0],
    [5, -0.6],
    [10, 0],
    [10, 4],
    [5.2, 4],
    [5.2, -0.3],
    [4.8, -0.3],
    [4.8, 4],
    [0, 4],
  ];
  expect(isSimpleRing(ring)).toBe(true);
  expect(isSimpleRing(simplifyRing(ring, 0.8))).toBe(false);
  const g = new Ground({ pavings: [{ polygon: ring, rank: 0, group: 0, tag: 1 }] });
  const tris = g.mesh([-2, -2], [12, 6], 16, {}, 0.8).paving[0] ?? [];
  const covers = (e: number, n: number) => {
    let hits = 0;
    for (let k = 0; k < tris.length; k += 9) {
      const v = (i: number): Pt => [tris[k + 3 * i]!, -tris[k + 3 * i + 2]!];
      const [a, b, c] = [v(0), v(1), v(2)];
      const s = (p: Pt, q: Pt) => (q[0] - p[0]) * (n - p[1]) - (q[1] - p[1]) * (e - p[0]);
      const [x, y, z] = [s(a, b), s(b, c), s(c, a)];
      if ((x >= 0 && y >= 0 && z >= 0) || (x <= 0 && y <= 0 && z <= 0)) hits++;
    }
    return hits;
  };
  // (5, 3) is the grass of the notch; (2, 2) is paving.
  expect(covers(5, 3)).toBe(0);
  expect(covers(2, 2)).toBeGreaterThan(0);
});

test("walking the terrain builds each piece at one level, whatever paving it holds", () => {
  const g = new Ground({
    base: steepLand,
    pavings: [
      { polygon: rect(140, 10, 1, 9), rank: 1, group: 0, tag: 1 },
      { polygon: rect(300, 0, 0.5, 0.5), rank: 0, group: 0, tag: 2 },
      { polygon: winding(60, 0, 12, 3), rank: 0, group: 0, tag: 3 },
    ],
  });
  const levels = new Map<string, Set<number>>();
  const mesh = g.mesh.bind(g);
  g.mesh = (min, max, step, extra, simplify = 0) => {
    const k = `${min},${max[0] - min[0]}`;
    levels.set(k, (levels.get(k) ?? new Set()).add(simplify));
    return mesh(min, max, step, extra, simplify);
  };
  const mat = {} as THREE.Material;
  const terrain = new Terrain(
    { add: () => {} } as unknown as THREE.Scene,
    g,
    [-512, -512],
    [512, 512],
    mat,
    mat,
    [],
    null,
    [],
  );
  for (let e = -44; e <= 100; e += 4) terrain.update(e, 0);
  // A piece of one side is one level for as long as it is drawn: walking rebuilds nothing for the outline alone.
  expect([...levels.values()].every((v) => v.size === 1)).toBe(true);
  // Straight pavings of 9 m and under stay whole in the pieces that hold them; the far one is level 0 near and simplified far.
  expect([...levels.values()].some((v) => [...v].some((x) => x > 0))).toBe(true);
  // A straight paving that the leaf's level does not drop or simplify is not flagged.
  expect(g.simplifiable([128, 0], [192, 64], simplifyWithin(64))).toBe(false);
  expect(g.simplifiable([128, 0], [192, 64], simplifyWithin(256))).toBe(true);
  expect(g.simplifiable([296, 0], [304, 8], 0.08)).toBe(false);
  expect(g.simplifiable([296, 0], [304, 8], 0.1)).toBe(true);
  expect(g.simplifiable([56, -4], [72, 4], 0.05)).toBe(true);
  expect(g.simplifiable([100, 100], [116, 116], 1)).toBe(false);
});

test("pavingAt names the lowest rank where a wide outline and a narrow one overlap", () => {
  const wide: Paving = { polygon: rect(-4000, 0, 8000, 6), rank: 2, group: 0, tag: 20 };
  const drive: Paving = { polygon: rect(0, 0, 3, 3), rank: 0, group: 0, tag: 10 };
  expect(new Ground({ pavings: [wide, drive] }).pavingAt(1, 1)?.tag).toBe(10);
  expect(new Ground({ pavings: [drive, wide] }).pavingAt(1, 1)?.tag).toBe(10);
});

test("one rebuild near a street of 40 outlines clips each outline once against the few pieces beside it, and looks up few heights", () => {
  const g = ground();
  const before = { ...g.work };
  // A piece 8 m across near the walker, as the terrain builds one.
  const m = g.mesh([16, 0], [24, 8], 2);
  const clips = g.work.clips - before.clips;
  // Only the outlines that reach the piece are cut with: a handful, never the whole street.
  expect(clips).toBeGreaterThan(0);
  expect(clips).toBeLessThan(25);
  expect(g.work.lookups - before.lookups).toBeLessThan(600);
  expect(m.paving[0]!.length).toBeGreaterThan(0);
});

test("on flat ground the surface recipe still draws the paving itself, and with groundPaves it draws none", () => {
  const f = {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [[...rect(0, 0, 3, 8), rect(0, 0, 3, 8)[0]!].map(([e, n]) => at(e, n))],
    },
    properties: { _id: "d1" },
  } as unknown as ChunkFeature;
  const ctx = (extra: Partial<RecipeContext>): RecipeContext => ({
    frame,
    settings: {},
    materials: {},
    hash: () => 0,
    lowPower: false,
    groundHeight: () => 0,
    ...extra,
  });
  expect(surface.build([f], { recipe: "surface" } as never, ctx({})).pickables.length).toBe(1);
  expect(
    surface.build([f], { recipe: "surface" } as never, ctx({ groundPaves: true })).pickables.length,
  ).toBe(0);
  // The same outline is what the ground lays.
  expect(pavingsOf([f], { recipe: "surface" } as never, frame)).toHaveLength(1);
  expect(pavingsOf([f], { recipe: "surface", level: true } as never, frame)).toHaveLength(0);
});
