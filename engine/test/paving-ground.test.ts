// Paving as part of the ground, on an invented sloping, noisy block with 44 driveways, walks and patios: narrow, curved,
// overlapping, and one running down the steepest yard. Paving is the top surface inside every outline and grass is the
// top just outside, from near and from 100 m away; no edge between paving, grass and sidewalk is open; the triangles
// stay under the cap on the block repeated to about 1,500 outlines; and one rebuild's work is counted.
// Takes about 6 s: it builds the block's ground and paving from three views, and the block repeated, as the terrain does.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { insideSimple, ringCcw } from "../src/driveway";
import { Ground, type Paving, type Pt } from "../src/ground";
import { PAVING_RANK, pavingsOf, SURFACE_LIFT_M, surface, surfaceTriangles } from "../src/recipes/surface";
import { entranceMeshes } from "../src/recipes/entrances";
import { ribbon, roadWays } from "../src/recipes/ribbon";
import type { RecipeContext } from "../src/recipes/types";
import { healSeams } from "../src/seams";
import { flatWithin, isFlat, type Leaf, selectLeaves, sharedNodes } from "../src/terrain-lod";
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
    const m = g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!);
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
    );
    const shared = sharedNodes(leaves);
    let sum = 0;
    leaves.forEach((l, i) => {
      const key = `${l.min},${l.size},${l.cells},${JSON.stringify(shared[i])}`;
      if (!memo.has(key)) {
        const m = g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!);
        memo.set(key, (m.ground.length + (m.paving[0]?.length ?? 0)) / 9);
      }
      sum += memo.get(key)!;
    });
    worst = Math.max(worst, sum);
  }
  expect(worst).toBeLessThan(45_000);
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
