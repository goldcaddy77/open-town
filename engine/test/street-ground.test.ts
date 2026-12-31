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
const waterSpec = { recipe: "surface", level: true } as never;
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

type Tri = number[];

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

const EPS = 1e-3;

type V = readonly [number, number, number];

function closestDistance(p: V, t: readonly V[]): number {
  // Closest point on a triangle (Ericson, Real-Time Collision Detection).
  const [a, b, c] = t as [V, V, V];
  const sub = (u: V, v: V): V => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: V, v: V) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const add = (u: V, v: V, s: number): V => [u[0] + v[0] * s, u[1] + v[1] * s, u[2] + v[2] * s];
  const [ab, ac, ap] = [sub(b, a), sub(c, a), sub(p, a)];
  const [d1, d2] = [dot(ab, ap), dot(ac, ap)];
  let q: V;
  const bp = sub(p, b);
  const [d3, d4] = [dot(ab, bp), dot(ac, bp)];
  const cp = sub(p, c);
  const [d5, d6] = [dot(ab, cp), dot(ac, cp)];
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) q = a;
  else if (d3 >= 0 && d4 <= d3) q = b;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = add(a, ab, d1 / (d1 - d3));
  else if (d6 >= 0 && d5 <= d6) q = c;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = add(a, ac, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) q = add(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  else {
    const den = 1 / (va + vb + vc);
    q = add(add(a, ab, vb * den), ac, vc * den);
  }
  return Math.hypot(...sub(p, q));
}

/**
 * The edges that are left open to the sky: the sub-edges (cut at any vertex that lies on them) used by one triangle
 * only, which do not lie on the region's outer edge and are neither on another surface nor hidden under one.
 */
export function openEdges(groups: readonly (readonly Tri[])[]): { at: V; owner: number; group: number }[] {
  const tris: V[][] = [];
  const groupOf: number[] = [];
  for (const [gi, group] of groups.entries())
    for (const t of group) {
      const v = [0, 3, 6].map((o) => [t[o]!, t[o + 1]!, t[o + 2]!] as V);
      const area = Math.hypot(
        (v[1]![1] - v[0]![1]) * (v[2]![2] - v[0]![2]) - (v[1]![2] - v[0]![2]) * (v[2]![1] - v[0]![1]),
        (v[1]![2] - v[0]![2]) * (v[2]![0] - v[0]![0]) - (v[1]![0] - v[0]![0]) * (v[2]![2] - v[0]![2]),
        (v[1]![0] - v[0]![0]) * (v[2]![1] - v[0]![1]) - (v[1]![1] - v[0]![1]) * (v[2]![0] - v[0]![0]),
      );
      if (area > 1e-7) {
        tris.push(v);
        groupOf.push(gi);
      }
    }
  // Vertices welded within a millimetre (a rounded key splits two points that lie either side of a rounding step),
  // and found by cell for the search of those on an edge.
  const cells = new Map<string, V[]>();
  const ids = new Map<V, number>();
  const cellOf = (x: number, z: number) => `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
  const weld = (v: V): V => {
    const [cx, cz] = [Math.floor(v[0] / 2), Math.floor(v[2] / 2)];
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++)
        for (const w of cells.get(`${i},${j}`) ?? []) if (dist(v, w) < EPS) return w;
    const bucket = cells.get(cellOf(v[0], v[2]));
    if (bucket) bucket.push(v);
    else cells.set(cellOf(v[0], v[2]), [v]);
    ids.set(v, ids.size);
    return v;
  };
  for (const t of tris) for (let i = 0; i < 3; i++) t[i] = weld(t[i]!);
  const onEdge = (a: V, b: V): V[] => {
    const out: V[] = [];
    const [lx, hx] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [lz, hz] = [Math.min(a[2], b[2]), Math.max(a[2], b[2])];
    for (let cx = Math.floor((lx - 0.01) / 2); cx <= Math.floor((hx + 0.01) / 2); cx++)
      for (let cz = Math.floor((lz - 0.01) / 2); cz <= Math.floor((hz + 0.01) / 2); cz++)
        for (const v of cells.get(`${cx},${cz}`) ?? []) {
          const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const len2 = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2;
          const s = ((v[0] - a[0]) * ab[0]! + (v[1] - a[1]) * ab[1]! + (v[2] - a[2]) * ab[2]!) / len2;
          if (s <= 1e-6 || s >= 1 - 1e-6) continue;
          const d = Math.hypot(a[0] + ab[0]! * s - v[0], a[1] + ab[1]! * s - v[1], a[2] + ab[2]! * s - v[2]);
          if (d < 2 * EPS) out.push(v);
        }
    return out;
  };
  const count = new Map<string, { a: V; b: V; owner: number; n: number }>();
  tris.forEach((t, owner) => {
    for (let k = 0; k < 3; k++) {
      const [a, b] = [t[k]!, t[(k + 1) % 3]!];
      const chain = [a, ...onEdge(a, b).sort((p, q) => dist(a, p) - dist(a, q)), b];
      for (let j = 0; j + 1 < chain.length; j++) {
        const [p, q] = [chain[j]!, chain[j + 1]!];
        const [kp, kq] = [ids.get(p)!, ids.get(q)!];
        if (kp === kq) continue;
        const id = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
        const seen = count.get(id);
        if (seen) seen.n++;
        else count.set(id, { a: p, b: q, owner, n: 1 });
      }
    }
  });
  const bucketsOfTri = new Map<string, number[]>();
  tris.forEach((t, i) => {
    const xs = t.map((v) => v[0]);
    const zs = t.map((v) => v[2]);
    for (let cx = Math.floor(Math.min(...xs) / 4); cx <= Math.floor(Math.max(...xs) / 4); cx++)
      for (let cz = Math.floor(Math.min(...zs) / 4); cz <= Math.floor(Math.max(...zs) / 4); cz++) {
        const k = `${cx},${cz}`;
        const b = bucketsOfTri.get(k);
        if (b) b.push(i);
        else bucketsOfTri.set(k, [i]);
      }
  });
  const open: { at: V; owner: number; group: number }[] = [];
  for (const { a, b, owner, n } of count.values()) {
    if (n > 1) continue;
    const m: V = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    // The town's outer edge is not open: the block ends there.
    const outer =
      [a, b].every((v) => Math.abs(Math.abs(v[0]) - 64) < EPS) ||
      [a, b].every((v) => Math.abs(Math.abs(v[2]) - 64) < EPS);
    if (outer) continue;
    let closed = false;
    for (const i of bucketsOfTri.get(`${Math.floor(m[0] / 4)},${Math.floor(m[2] / 4)}`) ?? []) {
      if (i === owner) continue;
      const t = tris[i]!;
      // On another surface: the edge touches it.
      if (closestDistance(m, t) < 2 * EPS) {
        closed = true;
        break;
      }
      // Hidden: another surface passes over it, strictly across the edge's own place.
      const [an, bn, cn] = [-t[0]![2], -t[1]![2], -t[2]![2]];
      const d = (bn - cn) * (t[0]![0] - t[2]![0]) + (t[2]![0] - t[1]![0]) * (an - cn);
      if (Math.abs(d) < 1e-12) continue;
      const u = ((bn - cn) * (m[0] - t[2]![0]) + (t[2]![0] - t[1]![0]) * (-m[2] - cn)) / d;
      const v = ((cn - an) * (m[0] - t[2]![0]) + (t[0]![0] - t[2]![0]) * (-m[2] - cn)) / d;
      const w = 1 - u - v;
      // Ground meets what hangs under its open edge exactly there: it hides the edge from its own edge inward.
      const slack = groupOf[i] === 0 ? -1e-4 : 1e-4;
      if (
        u > slack &&
        v > slack &&
        w > slack &&
        u * t[0]![1] + v * t[1]![1] + w * t[2]![1] > m[1] + 2 * EPS
      ) {
        closed = true;
        break;
      }
    }
    if (!closed) open.push({ at: m, owner, group: groupOf[owner]!, a, b } as never);
  }
  return open;
}

const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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
    for (const h of heights) expect(Math.abs(h - CURB_HEIGHT_M) < 1e-3 || Math.abs(h - 0.02) < 1e-3).toBe(true);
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
    worst = Math.max(worst, count(selectLeaves(min, max, walker, flat)));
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
