// The street on real ground, on an invented block made harder on purpose: a pond in land that is higher than its
// shore in places, 3 to 5 cm of repeatable scan noise, a road on a bank 2 m high running into a junction, and a street
// with several dropped curbs, two of them close together and one at the end of the line. The ground has no gap and no
// crack, the pond shows, sidewalks stand 15 cm above the road, and the ground is cheap to draw.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { Ground, type Pt } from "../src/ground";
import { prop } from "../src/recipes/prop";
import { ribbon, roadWays } from "../src/recipes/ribbon";
import { surface } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { healSeams } from "../src/seams";
import {
  flatWithin,
  isFlat,
  type Leaf,
  leafKey,
  NEAR_M,
  selectLeaves,
  sharedNodes,
} from "../src/terrain-lod";
import { CURB_HEIGHT_M, WAY_SINK_M } from "../src/way";
import { openEdges, type Tri, type V } from "./open-edges";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

const step = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** One scan node's noise: up to 4 cm, the same every time. */
const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};

/** Scan noise: 3 to 5 cm on the scan's own 2 m lattice (the published nodes), bilinear between, as the real ground is. */
export const noise = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 2), Math.floor(n / 2)];
  const [u, v] = [e / 2 - i, n / 2 - j];
  return (
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v
  );
};

const POND: Pt = [38, 18];
const POND_R = 9;
/** The pond's outline, a rough circle. */
const pondRing: [number, number][] = Array.from({ length: 14 }, (_, k) => {
  const a = (k / 14) * 2 * Math.PI;
  const r = POND_R * (1 + 0.12 * Math.sin(3 * a));
  return [POND[0] + r * Math.cos(a), POND[1] + r * Math.sin(a)];
});

/** The scan: a slope, swells, noise; a bank 2 m high south of the west road; a mound inside the pond's east side. */
export const land = (e: number, n: number) =>
  0.03 * e +
  0.02 * n +
  0.3 * Math.sin(e / 9) +
  noise(e, n) -
  2 * step((-n - 4) / 3) * step((-e - 4) / 6) +
  1.6 * Math.exp(-((e - POND[0] - 4) ** 2 + (n - POND[1]) ** 2) / 20);

const line = (id: string, pts: [number, number][], extra: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => at(e, n)) },
    properties: {
      _id: id,
      "road.surface_width_m": 7,
      "road.sidewalk_left_m": 2,
      "road.sidewalk_right_m": 2,
      ...extra,
    },
  }) as unknown as ChunkFeature;

const polygon = (id: string, ring: readonly Pt[]): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!].map(([e, n]) => at(e, n))] },
    properties: { _id: id },
  }) as unknown as ChunkFeature;

/** Roads: the one on the bank into the junction, the cross road, and the street of drives. */
const roads = [
  line("bank", [
    [-60, 0],
    [-30, 0],
    [-0.7, 0],
  ]),
  line("cross", [
    [0, -34],
    [0, 0],
    [0, 34],
  ]),
  line("drives", [
    [12, -28],
    [64, -28],
  ]),
];
/** Driveways across the north curb of the street of drives: two close together, one alone, one at the line's end. */
const drive = (e0: number, e1: number): [number, number][] => [
  [e0, -25],
  [e1, -25],
  [e1, -16],
  [e0, -16],
];
const drives = [drive(20, 23), drive(26, 29), drive(44, 47), drive(61.5, 66)];

const roadSpec = { recipe: "ribbon" } as never;
const ways = roadWays(roads, roadSpec, frame, land, 0.06);
const wayList = [...ways.values()];
// The water look, named without `level`: the pond is level and skirted because the look says it is water.
const waterSpec = { recipe: "surface", look: "water" } as never;
const pond = polygon("pond", pondRing);

/** The pond's level from the scan, as the viewer works it out. */
const waterOf = () => {
  const ctx = recipeContext(new Ground({ base: land }));
  return surface.build([pond], waterSpec, ctx);
};

function recipeContext(g: Ground, extra: Partial<RecipeContext> = {}): RecipeContext {
  return {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: land,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways: drives,
    ...extra,
  };
}

/** The ground the way the viewer builds it: the pond's own level, found on the scan, set into the ground. */
function worldGround(): { g: Ground; level: number } {
  const probe = new Ground({ base: land });
  const lvl = surfaceLevel(probe);
  const g = new Ground({ base: land, ways: wayList, waters: [{ polygon: pondRing, level: lvl }] });
  return { g, level: lvl };
}

/** The height the pond is drawn at, from the triangles `surface` draws on the scan. */
function surfaceLevel(probe: Ground): number {
  const pos = (waterOf().object.children[0] as THREE.Mesh).geometry.getAttribute("position");
  void probe;
  return pos.getY(0) - 0.02;
}

const meshTriangles = (o: THREE.Object3D): Tri[] => {
  const out: Tri[] = [];
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const a = m.geometry.getAttribute("position").array;
    for (let k = 0; k + 8 < a.length; k += 9) out.push(Array.from({ length: 9 }, (_, i) => a[k + i]!));
  });
  return out;
};

const listTriangles = (a: ArrayLike<number>): Tri[] => {
  const out: Tri[] = [];
  for (let k = 0; k + 8 < a.length; k += 9) out.push(Array.from({ length: 9 }, (_, i) => a[k + i]!));
  return out;
};

/** The pieces of ground from where a walker stands, as the terrain draws them. */
function groundFrom(g: Ground, min: Pt, max: Pt, walker: Pt): { leaves: Leaf[]; tris: Tri[] } {
  const leaves = selectLeaves(
    min,
    max,
    walker,
    (m, s, d) =>
      !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
    undefined,
    (m, s) => g.touches(m, [m[0] + s, m[1] + s]),
  );
  const shared = sharedNodes(leaves);
  const joined: number[] = [];
  leaves.forEach((l, i) => {
    const m = g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!);
    for (const v of m.ground) joined.push(v);
  });
  // As the terrain joins them: a vertex of one piece on the edge of another is held by both.
  return { leaves, tris: listTriangles(healSeams(joined)) };
}

/** Height of the highest triangle among `tris` over a point (east, north), or null. */
function topOver(tris: readonly Tri[], e: number, n: number): number | null {
  let top: number | null = null;
  for (const t of tris) {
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
    const d = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / d;
    const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / d;
    const w = 1 - u - v;
    if (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) top = Math.max(top ?? -Infinity, u * ay + v * by + w * cy);
  }
  return top;
}

const REGION_MIN: Pt = [-64, -64];
const REGION_MAX: Pt = [64, 64];

/** Everything the town draws in the block: the ground, the strips, the faces, the water. */
function block(walker: Pt) {
  const { g, level } = worldGround();
  const ctx = recipeContext(g);
  const { tris: groundTris } = groundFrom(g, REGION_MIN, REGION_MAX, walker);
  const strips = ribbon.build(roads, roadSpec, ctx);
  const water = surface.build([pond], waterSpec, ctx);
  return {
    g,
    level,
    ground: groundTris,
    ribbon: meshTriangles(strips.object),
    water: meshTriangles(water.object),
    built: strips,
  };
}

// --- the closed surface --------------------------------------------------------------------------------------------

// --- the tests -------------------------------------------------------------------------------------------------------

test("the invented block is hard: a pond in higher land, 3 to 5 cm of noise, a bank 2 m high, close drops", () => {
  const probe = new Ground({ base: land });
  void probe;
  const shore = pondRing.map(([e, n]) => land(e, n));
  const inside = land(POND[0] + 4, POND[1]);
  // Land inside the outline is higher than the low shore.
  expect(inside).toBeGreaterThan(Math.min(...shore) + 0.5);
  // Noise: a few centimetres, and the same every time.
  let top = 0;
  for (let e = -60; e < 60; e += 0.37)
    for (let n = -60; n < 60; n += 0.41) top = Math.max(top, Math.abs(noise(e, n)));
  expect(top).toBeGreaterThan(0.03);
  expect(top).toBeLessThanOrEqual(0.05);
  expect(noise(3.3, 4.4)).toBe(noise(3.3, 4.4));
  // The west road runs on a bank: the land beside it, a few metres south, is about 2 m lower.
  expect(land(-40, 0) - land(-40, -9)).toBeGreaterThan(1.8);
  // The street of drives has a drop at each of four places, two of them within 3 m.
  expect(drives).toHaveLength(4);
  expect(drives[1]![0]![0] - drives[0]![1]![0]).toBeLessThan(4);
});

test("the pond shows: no ground above the water inside its outline, none at the shore above it, no gap", () => {
  const { g, level, ground } = block([30, 8]);
  // The pond was set from the low shore of the scan.
  const shore = pondRing.map(([e, n]) => land(e, n)).sort((a, b) => a - b);
  expect(Math.abs(level - shore[Math.floor((shore.length - 1) * 0.1)]!)).toBeLessThan(1e-5);
  let inside = 0;
  for (let e = POND[0] - 12; e <= POND[0] + 12; e += 0.5)
    for (let n = POND[1] - 12; n <= POND[1] + 12; n += 0.5) {
      const within = g.waters[0]!.ring.length > 0 && insideRing(g.waters[0]!.ring, e, n);
      if (!within) continue;
      inside++;
      const top = topOver(ground, e, n);
      // Open (no ground there) or below the water.
      if (top !== null) expect(top).toBeLessThanOrEqual(level);
      // And the walker agrees: the land inside the outline is below the water.
      expect(g.height(e, n)).toBeLessThan(level);
    }
  expect(inside).toBeGreaterThan(200);
  // At the shore the ground lies just under the water, all the way round the outline.
  for (let k = 0; k < 140; k++) {
    const [a, b] = [pondRing[k % 14]!, pondRing[(k + 1) % 14]!];
    const f = (k % 10) / 10;
    const [e, n] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    const out = g.landHeight(e, n);
    expect(out).toBeLessThanOrEqual(level);
    expect(out).toBeGreaterThan(level - 0.2);
  }
});

function insideRing(ring: readonly Pt[], e: number, n: number): boolean {
  let inn = false;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
    if (a[1] > n !== b[1] > n && e < a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inn = !inn;
  }
  return inn;
}

test("every edge of ground, road, curb, skirt and water near the walker is shut, except the town's outer edge", () => {
  // Three places to stand: at the junction, by the pond, along the street of drives.
  for (const walker of [
    [0, 4],
    [28, 10],
    [36, -22],
  ] as Pt[]) {
    const b = block(walker);
    const open = openEdges([b.ground, b.ribbon, b.water]);
    // Name what is open, if anything is, so a failure says where.
    expect(
      open
        .slice(0, 6)
        .map((o) =>
          JSON.stringify([
            o.group,
            (o as never as { a: V }).a.map((x) => Math.round(x * 1000) / 1000),
            (o as never as { b: V }).b.map((x) => Math.round(x * 1000) / 1000),
          ]),
        ),
    ).toEqual([]);
  }
});

test("the water look's shore stays shut and the ground stays under it from overhead and from far away", () => {
  // The terrain picks coarser pieces for a walker far off; the shore must still close, and no ground rise above the water.
  for (const walker of [
    [POND[0], POND[1]],
    [600, 400],
    [-900, 300],
  ] as Pt[]) {
    const b = block(walker);
    // Only the shore is held to this from far away: a coarse far piece may leave a gap at a road, which is not the water's.
    const shore = openEdges([b.ground, b.ribbon, b.water]).filter((o) => {
      const [e, , z] = (o as never as { at: V }).at;
      return Math.hypot(e - POND[0], -z - POND[1]) < 40;
    });
    expect(shore.map((o) => JSON.stringify([walker, o]))).toEqual([]);
    for (let k = 0; k < 140; k++) {
      const [p, q] = [pondRing[k % 14]!, pondRing[(k + 1) % 14]!];
      const f = (k % 10) / 10;
      const top = topOver(b.ground, p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f);
      // Ground at the shore lies under the water by a margin the depth buffer can tell apart (the lift is 2 cm).
      if (top !== null) expect(top).toBeLessThanOrEqual(b.level + 1e-6);
    }
  }
});

test("both ends of every curb drop are closed: two drives close together, one alone, one at the end of the line", () => {
  const b = block([36, -22]);
  const curbMesh = b.built.object.children[2] as THREE.Mesh;
  const tris = meshTriangles(curbMesh);
  // An upright face across the curb at each end of each drop: its east-west extent is nil, and it is as tall as the step.
  const steps = tris.filter((t) => {
    const ys = [t[1]!, t[4]!, t[7]!];
    const zs = [t[2]!, t[5]!, t[8]!];
    const xs = [t[0]!, t[3]!, t[6]!];
    const tall = Math.max(...ys) - Math.min(...ys);
    const along = Math.max(...xs) - Math.min(...xs);
    const across = Math.max(...zs) - Math.min(...zs);
    return tall > 0.1 && tall < 0.2 && along < 1e-6 && across > 0.1 && across < 0.2;
  });
  // Four drops, the last at the line's end: seven ends have a step, the eighth is the line's end, which is capped.
  const xsOfSteps = [...new Set(steps.map((t) => Math.round(t[0]! * 100) / 100))].sort((p, q) => p - q);
  expect(xsOfSteps.length).toBeGreaterThanOrEqual(7);
  for (const e of [20, 23, 26, 29, 44, 47, 61.5])
    expect(xsOfSteps.some((x) => Math.abs(x - e) < 0.05)).toBe(true);
});

test("the sidewalk stands 15 cm above the road at its edge, on flat ground, on a slope, and 2 cm at a drop", () => {
  for (const [, base] of [
    ["flat", () => 0],
    ["slope", (e: number, n: number) => 0.12 * e + 0.05 * n],
  ] as const) {
    const flatWays = roadWays([roads[2]!], roadSpec, frame, base, 0);
    const g = new Ground({ base, ways: [...flatWays.values()] });
    const built = ribbon.build(
      [roads[2]!],
      roadSpec,
      recipeContext(g, { ways: flatWays, scanHeight: base, driveways: [drive(26, 29)] }),
    );
    const [road, walk, curb] = built.object.children as THREE.Mesh[];
    const way = [...flatWays.values()][0]!;
    // The curb's face: the upright triangles along the road's edge. Their height is the step from the road to the curb.
    const faces = meshTriangles(curb!).filter((t) => {
      const zs = [t[2]!, t[5]!, t[8]!];
      const xs = [t[0]!, t[3]!, t[6]!];
      const ys = [t[1]!, t[4]!, t[7]!];
      // Along the road, close to the road's edge, upright.
      return (
        Math.max(...zs) - Math.min(...zs) < 1e-9 &&
        Math.max(...xs) - Math.min(...xs) > 0.5 &&
        Math.abs(zs[0]! - 24.5) < 0.01 &&
        Math.max(...ys) - Math.min(...ys) > 0.01
      );
    });
    // A riser is a rectangle on a sloping road: its height is the gap between two corners one above the other.
    const heights = faces.flatMap((t) => {
      const v = [0, 3, 6].map((o) => [t[o]!, t[o + 1]!] as const);
      const out: number[] = [];
      for (const [i, j] of [
        [0, 1],
        [1, 2],
        [0, 2],
      ] as const)
        if (Math.abs(v[i]![0] - v[j]![0]) < 1e-5) out.push(Math.abs(v[i]![1] - v[j]![1]));
      return out;
    });
    // Every riser on the north side is either the 15 cm step or the 2 cm of a drop.
    expect(heights.some((h) => Math.abs(h - CURB_HEIGHT_M) < 1e-3)).toBe(true);
    expect(heights.some((h) => Math.abs(h - 0.02) < 1e-3)).toBe(true);
    for (const h of heights)
      expect(Math.abs(h - CURB_HEIGHT_M) < 1e-3 || Math.abs(h - 0.02) < 1e-3).toBe(true);
    // And the walk's top is that much above the road's own surface under it, wherever it is measured.
    for (const e of [16, 33, 50]) {
      const n = -28 + 3.5 + 0.15 + 1;
      const top = topOver(meshTriangles(walk!), e, n)!;
      const s = e - way.line[0]![0];
      const surfaceHere = way.surface(s, 3.5 + 0.15 + 1);
      expect(top - surfaceHere - 0.01).toBeCloseTo(CURB_HEIGHT_M, 3);
      const edge = topOver(meshTriangles(road!), e, -28 + 3.4)!;
      const edgeSurface = way.surface(s, 3.4);
      expect(edge - edgeSurface - 0.01).toBeCloseTo(0, 3);
    }
  }
});

test("a pole, a hydrant or a sign stands on the sidewalk's top, and the walker's eye with it", () => {
  const { g } = worldGround();
  const e = 33;
  const n = -28 + 3.5 + 0.15 + 1;
  const walkTop = topOver(
    meshTriangles(ribbon.build(roads, roadSpec, recipeContext(g)).object.children[1]!),
    e,
    n,
  )!;
  expect(Math.abs(g.standHeight(e, n) - walkTop)).toBeLessThan(0.02);
  // The land under the strip is a few centimetres under its surface; the sidewalk stands above it.
  expect(g.standHeight(e, n) - g.height(e, n)).toBeGreaterThan(CURB_HEIGHT_M);
  expect(g.standHeight(e, n) - g.height(e, n)).toBeLessThan(CURB_HEIGHT_M + WAY_SINK_M + 0.05);
  // Off the strips the walker stands on the land.
  expect(g.standHeight(-30, 30)).toBe(g.height(-30, 30));
  // A pole is set at the height it is given.
  const [lon, lat] = at(e, n);
  const feature = {
    id: "p",
    geometry: { type: "Point", coordinates: [lon, lat] },
    properties: { _id: "p" },
  } as never;
  const built = prop.build([feature], { recipe: "prop", model: "kit:pole" } as never, recipeContext(g));
  const low = Math.min(...meshTriangles(built.object).flatMap((t) => [t[1]!, t[4]!, t[7]!]));
  expect(Math.abs(low - g.standHeight(e, n))).toBeLessThan(0.02);
});

test("the ground is under 25,000 triangles from several views of the noisy block, and nothing near the walker is off by 5 cm", () => {
  // A wide town of noisy land, with the block's roads and pond in it.
  const { g } = worldGround();
  const min: Pt = [-1024, -1024];
  const max: Pt = [1024, 1024];
  const memo = new Map<string, number>();
  const count = (leaves: Leaf[]) => {
    const shared = sharedNodes(leaves);
    let sum = 0;
    leaves.forEach((l, i) => {
      const k = leafKey(l, shared[i]!);
      if (!memo.has(k))
        memo.set(
          k,
          g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!).ground.length /
            9,
        );
      sum += memo.get(k)!;
    });
    return sum;
  };
  const flat = (m: Pt, s: number, d: number) =>
    !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d));
  let worst = 0;
  for (const walker of [
    [0, 0],
    [30, 10],
    [-40, -4],
    [40, -22],
    [700, 500],
    [-900, 300],
  ] as Pt[])
    worst = Math.max(
      worst,
      count(selectLeaves(min, max, walker, flat, undefined, (m, s) => g.touches(m, [m[0] + s, m[1] + s]))),
    );
  expect(worst).toBeLessThan(25_000);
  // Near the walker the ground stays true to 5 cm: the mesh and the land agree on open lawn.
  const walker: Pt = [-30, 24];
  const { tris } = groundFrom(g, [-256, -256], [256, 256], walker);
  let checked = 0;
  for (let e = walker[0] - NEAR_M; e <= walker[0] + NEAR_M; e += 1.3)
    for (let n = walker[1] - NEAR_M; n <= walker[1] + NEAR_M; n += 1.3) {
      if (Math.hypot(e - walker[0], n - walker[1]) > NEAR_M || g.touches([e - 3, n - 3], [e + 3, n + 3]))
        continue;
      const top = topOver(tris, e, n);
      if (top === null) continue;
      checked++;
      expect(Math.abs(top - g.height(e, n))).toBeLessThan(0.05);
    }
  expect(checked).toBeGreaterThan(300);
});
