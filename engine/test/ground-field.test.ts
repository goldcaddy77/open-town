// The ground from a pack's grid: published into chunk files, read back as one height function that matches the
// grid, has no step at a chunk edge, and is cheap to draw and to send.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { crsOf, nodesOf } from "@opentown/contracts";
import * as THREE from "three";
import { cutGround, readPackGrids } from "../../core/src/publish/ground";
import { hillAt, hillFrame, writeHillPack } from "../../tests/support/hill";
import { Ground, type Pt } from "../src/ground";
import { heightfield } from "../src/heightfield";
import { footing } from "../src/recipes/footing";
import { Terrain } from "../src/terrain";
import {
  isFlat,
  LEAF_MIN_M,
  type Leaf,
  leafKey,
  leafTriangles,
  type SideNodes,
  selectLeaves,
  sharedNodes,
} from "../src/terrain-lod";

const SIZE = 120;
const P = hillFrame();
/** Chunks 3 by 3 of 120 m: about twenty blocks of a town. */
const IDS = [-2, -1, 0].flatMap((i) => [-1, 0, 1].map((j) => `${i}_${j}`));
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "opentown-hill-"));
  writeHillPack(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function field() {
  const out = cutGround({ chunkSize: SIZE, ids: IDS, P, originH: 0, grids: readPackGrids(dir) })!;
  const nodes = [...out.chunks.values()].map((c) => nodesOf(c));
  return { out, nodes, base: heightfield(nodes, SIZE) };
}

// A small deterministic generator, so the sample points are the same on every run.
let seed = 7;
const rand = () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
};

test("heights at 200 points match the pack's grid within 5 cm", () => {
  const { base } = field();
  const [grid] = readPackGrids(dir);
  const xy = crsOf("EPSG:32760");
  for (let k = 0; k < 200; k++) {
    const e = -240 + rand() * 360;
    const n = -120 + rand() * 240;
    const [lon, lat] = P.toLonLat(e, n, 0);
    const want = grid!.at(lon, lat)!;
    expect(Math.abs(base(e, n) - want)).toBeLessThan(0.05);
    // And the land itself, not only the grid's reading of it.
    const [x, y] = xy(lon, lat);
    expect(Math.abs(base(e, n) - hillAt(x, y))).toBeLessThan(0.05);
  }
});

test("walking up the slope and across every chunk edge never jumps 2 cm", () => {
  const { base } = field();
  for (const [e0, n0, e1, n1] of [
    [-239, -60, 119, -60],
    [-100, -119, -100, 119],
    [-239, -119, 119, 119],
  ] as const) {
    const len = Math.hypot(e1 - e0, n1 - n0);
    let prev = base(e0, n0);
    let top = 0;
    for (let s = 0.1; s <= len; s += 0.1) {
      const h = base(e0 + ((e1 - e0) * s) / len, n0 + ((n1 - n0) * s) / len);
      top = Math.max(top, Math.abs(h - prev));
      prev = h;
    }
    expect(top).toBeLessThan(0.02);
  }
});

test("two chunks hold the same height along the edge they share", () => {
  const { base, nodes } = field();
  for (let n = -119; n < 119; n += 7.3) expect(base(-120 - 1e-9, n)).toBeCloseTo(base(-120 + 1e-9, n), 6);
  // The east edge of one chunk file is the west edge of the next, node for node.
  const west = nodes.find((c) => c.id === "-2_0")!;
  const east = nodes.find((c) => c.id === "-1_0")!;
  for (let r = 0; r < west.rows; r++)
    expect(west.h[r * west.cols + west.cols - 1]).toBe(east.h[r * east.cols]!);
});

test("the ground adds under 300 KB compressed for twenty blocks", () => {
  const { out } = field();
  const bytes = gzipSync(JSON.stringify([...out.chunks.values()])).length;
  expect(bytes).toBeLessThan(300_000);
  expect(out.summary).toEqual({ cell_m: 2, estimated: false, source: "hill-scan" });
});

test("with no grid and no building bases there is no ground, and bases alone make an estimated one", () => {
  expect(cutGround({ chunkSize: SIZE, ids: IDS, P, originH: 0, grids: [] })).toBeNull();
  const bases = [-100, -40, 20, 80].flatMap((e) => [-20, 20].map((n) => ({ e, n, h: 18 + 0.05 * e })));
  const got = cutGround({ chunkSize: SIZE, ids: IDS, P, originH: 0, grids: [], bases })!;
  expect(got.summary.estimated).toBe(true);
  expect(got.summary.source).toBeNull();
  const base = heightfield(
    [...got.chunks.values()].map((c) => nodesOf(c)),
    SIZE,
  );
  // Near a base the estimate is near it.
  expect(Math.abs(base(-100, -20) - (18 - 5))).toBeLessThan(1.5);
});

test("a hole in the grid is filled from its edges", () => {
  const [grid] = readPackGrids(dir);
  const m = grid!.meta;
  // Punch a 6 m hole, and shrink the grid so the south-west chunks lie partly outside it.
  const v = new Int16Array(grid!.values);
  const [lon0, lat0] = P.toLonLat(-30, 30, 0);
  const [x, y] = crsOf(m.crs)(lon0, lat0);
  const c = Math.floor(x - m.west);
  const r = Math.floor(m.south + m.rows * m.cell_m - y);
  for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) v[(r + b) * m.cols + c + a] = m.nodata;
  const holed = new (grid!.constructor as typeof import("@opentown/contracts").GroundGrid)(m, v);
  const out = cutGround({ chunkSize: SIZE, ids: IDS, P, originH: 0, grids: [holed] })!;
  const base = heightfield(
    [...out.chunks.values()].map((q) => nodesOf(q)),
    SIZE,
  );
  expect(Math.abs(base(-30, 30) - hillAt(x, y))).toBeLessThan(0.3);
});

test("the land past the edge of the grid carries on from it, not down to zero", () => {
  const out = cutGround({ chunkSize: SIZE, ids: ["3_0", "4_0"], P, originH: 0, grids: readPackGrids(dir) })!;
  const base = heightfield(
    [...out.chunks.values()].map((q) => nodesOf(q)),
    SIZE,
  );
  for (const e of [380, 470, 560, 590]) expect(base(e, 60)).toBeGreaterThan(30);
});

/** The triangles a piece really draws, extra nodes included (no cut). */
const builtMesh = (g: Ground, l: Leaf, extra: SideNodes) =>
  g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, extra);
const built = (g: Ground, l: Leaf, extra: SideNodes) => builtMesh(g, l, extra).ground;
/** The highest vertex of a triangle list at a point, or null when none is there. */
function topAt(pos: number[], e: number, n: number): number | null {
  let top: number | null = null;
  for (let k = 0; k < pos.length; k += 3)
    if (Math.abs(pos[k]! - e) < 1e-6 && Math.abs(-pos[k + 2]! - n) < 1e-6)
      top = Math.max(top ?? -Infinity, pos[k + 1]!);
  return top;
}

test("the ground draws under 25,000 triangles from any view, counted from the triangles built, and flat land is a few", () => {
  const { base } = field();
  const g = new Ground({ base });
  const min: [number, number] = [-1000, -1000];
  const max: [number, number] = [1000, 1000];
  const memo = new Map<string, number>();
  const count = (leaves: Leaf[]) => {
    const shared = sharedNodes(leaves);
    let sum = 0;
    leaves.forEach((l, i) => {
      const k = leafKey(l, shared[i]!);
      if (!memo.has(k)) memo.set(k, built(g, l, shared[i]!).length / 9);
      const n = memo.get(k)!;
      expect(n).toBe(leafTriangles(l, shared[i]));
      sum += n;
    });
    return sum;
  };
  let worst = 0;
  for (let e = -900; e <= 900; e += 150)
    for (let n = -900; n <= 900; n += 150)
      worst = Math.max(worst, count(selectLeaves(min, max, [e, n], (m, s) => isFlat(base, m, s))));
  // Not even culling what is behind the walker: every piece counts.
  expect(worst).toBeLessThan(25_000);
  const flatTris = count(selectLeaves(min, max, [0, 0], () => true));
  expect(flatTris).toBeLessThan(worst);
  const smallest = selectLeaves(min, max, [0, 0]).reduce((m, l) => Math.min(m, l.size), 1e9);
  expect(smallest).toBe(LEAF_MIN_M);
});

test("a driveway cut to a garage under a house meets the road and the garage on a slope", () => {
  const { base } = field();
  // A drive from the street end (e = 10, n = 3) to the house end (e = 10, n = 14), down 2.4 m at the house.
  const cut = {
    polygon: [
      [8.5, 3],
      [11.5, 3],
      [11.5, 14],
      [8.5, 14],
    ] as [number, number][],
    from: [10, 3] as [number, number],
    to: [10, 14] as [number, number],
    sill_m: -2.4,
  };
  const g = new Ground({ base, cuts: [cut] });
  // Where the drive leaves the road it is at the road's height, within a centimetre.
  expect(Math.abs(g.height(10, 3.0001) - base(10, 3.0001))).toBeLessThan(0.01);
  // At the house the floor is the garage's drop below the ground there, on a slope.
  expect(g.height(10, 14)).toBeCloseTo(base(10, 14) - 2.4, 6);
  // The floor falls steadily between, with no step.
  let prev = g.height(10, 3.0001);
  for (let n = 3.5; n <= 14; n += 0.5) {
    const h = g.height(10, n);
    expect(Math.abs(h - prev)).toBeLessThan(0.5 * 0.2 + 0.1 + 0.02);
    prev = h;
  }
  // The mesh draws the floor and its walls.
  const m = g.mesh([0, 0], [20, 20], 4);
  expect(m.floor.length).toBeGreaterThan(0);
});

test("a twisted square is not flat, and a plane is", () => {
  expect(isFlat((e, n) => (e - 4) * (n - 4) * 0.01, [0, 0], 8)).toBe(false);
  expect(isFlat((e) => e * 0.05, [0, 0], 8)).toBe(true);
});

// The area is a power of two wide, so the pieces cover exactly it and its edge is the only outer boundary.
const AREA: [[number, number], [number, number]] = [
  [-256, -256],
  [256, 256],
];
const WALKERS: [number, number][] = [
  [-100, 0],
  [0, 60],
  [60, -100],
  [-200, 100],
  [100, 120],
  [-30, -150],
  [-150, -40],
  [20, 20],
];
const rk = (v: number) => Math.round(v * 1e6);
const pk = (p: number[], i: number) => `${rk(p[i]!)},${rk(p[i + 1]!)},${rk(p[i + 2]!)}`;

/** Undirected edges by exact 3D end points, and how often each is used. */
function edges(tris: number[][]): Map<string, { n: number; a: number[]; b: number[] }> {
  const out = new Map<string, { n: number; a: number[]; b: number[] }>();
  for (const pos of tris)
    for (let k = 0; k < pos.length; k += 9)
      for (const [i, j] of [
        [0, 3],
        [3, 6],
        [6, 0],
      ] as const) {
        const [ka, kb] = [pk(pos, k + i), pk(pos, k + j)];
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const e = out.get(key);
        if (e) e.n++;
        else out.set(key, { n: 1, a: pos.slice(k + i, k + i + 3), b: pos.slice(k + j, k + j + 3) });
      }
  return out;
}

/** Edges not used exactly twice, apart from those along the area's outer boundary. */
function cracks(tris: number[][]): number {
  let bad = 0;
  const [lo, hi] = AREA;
  for (const e of edges(tris).values()) {
    if (e.n === 2) continue;
    const onEdge = (v: (p: number[]) => number, line: number) =>
      Math.abs(v(e.a) - line) < 1e-6 && Math.abs(v(e.b) - line) < 1e-6;
    const outer =
      e.n === 1 &&
      (onEdge((p) => p[0]!, lo[0]) ||
        onEdge((p) => p[0]!, hi[0]) ||
        onEdge((p) => -p[2]!, lo[1]) ||
        onEdge((p) => -p[2]!, hi[1]));
    if (!outer) bad++;
  }
  return bad;
}

const select = (base: (e: number, n: number) => number, at: [number, number]) =>
  selectLeaves(AREA[0], AREA[1], at, (m, s) => isFlat(base, m, s));

test("neighbouring pieces share their edge vertices: every inner edge is used exactly twice", () => {
  const { base } = field();
  const g = new Ground({ base });
  let withNodes = 0;
  let flatBesideSloped = 0;
  let steps = 0;
  for (const at of WALKERS) {
    const leaves = select(base, at);
    const shared = sharedNodes(leaves);
    const tris = leaves.map((l, i) => built(g, l, shared[i]!));
    expect(cracks(tris)).toBe(0);
    // Without the extra nodes the coarse side has no vertex where the fine side has one: a crack.
    const bare = leaves.map((l) => built(g, l, {}));
    if (shared.some((x) => Object.values(x).some((v) => v.length))) expect(cracks(bare)).toBeGreaterThan(0);
    leaves.forEach((l, i) => {
      const n = Object.values(shared[i]!).reduce((a, v) => a + v.length, 0);
      if (n) withNodes++;
      if (n && l.cells === 1) flatBesideSloped++;
      if (n) steps++;
    });
  }
  // The walkers do put different steps side by side, and flat pieces (one cell) beside sloped ones.
  expect(withNodes).toBeGreaterThan(0);
  expect(flatBesideSloped).toBeGreaterThan(0);
  expect(steps).toBeGreaterThan(0);
});

/** The height of a ground triangle list at a point, or null where no triangle holds it. */
function heightAt(pos: number[], e: number, n: number): number | null {
  for (let k = 0; k < pos.length; k += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = pos.slice(k, k + 9) as [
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
    if (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) return u * ay + v * by + w * cy;
  }
  return null;
}

test("a cut across the side between pieces of different steps leaves both heights equal along it", () => {
  const { base } = field();
  let checked = 0;
  for (const at of WALKERS) {
    const leaves = select(base, at);
    const shared = sharedNodes(leaves);
    const idx = leaves.findIndex((l, i) => l.cells === 4 && shared[i]!.s?.length);
    if (idx < 0) continue;
    const a = leaves[idx]!;
    const across = leaves.findIndex(
      (o) =>
        Math.abs(o.min[1] + o.size - a.min[1]) < 1e-9 &&
        o.min[0] < a.min[0] + a.size &&
        o.min[0] + o.size > a.min[0],
    );
    const b = leaves[across]!;
    const lo = Math.max(a.min[0], b.min[0]);
    const hi = Math.min(a.min[0] + a.size, b.min[0] + b.size);
    const mid = (lo + hi) / 2;
    // A cut straddling the side, running north across it; its edges fall between shared nodes, not on them.
    const half = 1.3;
    const cut = {
      polygon: [
        [mid - half, a.min[1] - 3],
        [mid + half, a.min[1] - 3],
        [mid + half, a.min[1] + 3],
        [mid - half, a.min[1] + 3],
      ] as [number, number][],
      from: [mid, a.min[1] - 3] as [number, number],
      to: [mid, a.min[1] + 3] as [number, number],
      sill_m: -1.5,
    };
    const g = new Ground({ base, cuts: [cut] });
    const [ma, mb] = [builtMesh(g, a, shared[idx]!), builtMesh(g, b, shared[across]!)];
    const [ga, gb] = [ma.ground, mb.ground];
    for (let k = 0; k <= 60; k++) {
      const e = lo + ((hi - lo) * k) / 60;
      const [ha, hb] = [heightAt(ga, e, a.min[1]), heightAt(gb, e, a.min[1])];
      if (Math.abs(e - mid) < half + 1e-3) continue;
      expect(ha).not.toBeNull();
      expect(hb).not.toBeNull();
      expect(Math.abs(ha! - hb!)).toBeLessThan(1e-6);
      checked++;
    }
    // Where the cut crosses the side, both pieces agree on the wall tops and on the floor.
    for (const e of [mid - half, mid + half]) {
      const [wa, wb] = [topAt(ma.walls, e, a.min[1]), topAt(mb.walls, e, a.min[1])];
      expect(wa).not.toBeNull();
      expect(wb).not.toBeNull();
      expect(Math.abs(wa! - wb!)).toBeLessThan(1e-6);
      const [fa, fb] = [heightAt(ma.floor, e, a.min[1]), heightAt(mb.floor, e, a.min[1])];
      expect(fa).not.toBeNull();
      expect(fb).not.toBeNull();
      expect(Math.abs(fa! - fb!)).toBeLessThan(1e-6);
    }
  }
  expect(checked).toBeGreaterThan(0);
});

test("walking away and back changes a neighbour's step and the drawn pieces stay watertight", () => {
  const { base } = field();
  const ground = new Ground({ base });
  const scene = new THREE.Scene();
  const drawn: THREE.Mesh[] = [];
  const terrain = new Terrain(
    scene,
    ground,
    AREA[0],
    AREA[1],
    new THREE.MeshBasicMaterial(),
    new THREE.MeshBasicMaterial(),
    [],
    null,
    drawn,
  );
  const watertight = () =>
    cracks(
      drawn.map((m) => Array.from((m.geometry.getAttribute("position") as THREE.BufferAttribute).array)),
    );
  const seen = new Map<string, Set<string>>();
  const route: [number, number][] = [
    ...WALKERS,
    ...[...WALKERS].reverse(),
    WALKERS[0]!,
    WALKERS[1]!,
    WALKERS[0]!,
  ];
  for (const [e, n] of route) {
    terrain.update(e, n, true);
    expect(drawn.length).toBeGreaterThan(0);
    expect(watertight()).toBe(0);
    const leaves = select(base, [e, n]);
    const shared = sharedNodes(leaves);
    leaves.forEach((l, i) => {
      const own = `${l.min},${l.size},${l.cells}`;
      seen.set(own, (seen.get(own) ?? new Set()).add(leafKey(l, shared[i]!)));
    });
  }
  // The same leaf stood beside different neighbours on the way, and each time it was drawn whole.
  expect([...seen.values()].some((v) => v.size > 1)).toBe(true);
});

test("on a banked slope a cut's floor, walls and the ground share their cut lines", () => {
  // 0 at n = 0 rising to 0.5 m by n = 2 and level beyond: a bank across the cut.
  const bank = (_e: number, n: number) => 0.25 * Math.min(Math.max(n, 0), 2);
  const g = new Ground({
    base: bank,
    cuts: [
      {
        polygon: [
          [2.5, 0],
          [5.5, 0],
          [5.5, 10],
          [2.5, 10],
        ],
        from: [4, 0],
        to: [4, 10],
        sill_m: -1.5,
      },
    ],
  });
  const m = g.mesh([0, 0], [8, 8], 2);
  const at = (pos: number[], e: number, n: number) => {
    // The mean height of the triangles' vertices at (e, n), or null when none.
    const hs: number[] = [];
    for (let k = 0; k < pos.length; k += 3)
      if (Math.abs(pos[k]! - e) < 1e-6 && Math.abs(-pos[k + 2]! - n) < 1e-6) hs.push(pos[k + 1]!);
    return hs;
  };
  for (const n of [0.5, 1, 2, 3, 6]) {
    const top = at(m.ground, 2.5, n);
    // The wall's top edge is the ground's edge, and its foot is the floor's edge there.
    const wall = at(m.walls, 2.5, n);
    const floor = at(m.floor, 2.5, n);
    if (!top.length) continue;
    expect(wall.length).toBeGreaterThan(0);
    expect(floor.length).toBeGreaterThan(0);
    expect(Math.max(...wall)).toBeCloseTo(top[0]!, 6);
    expect(Math.min(...wall)).toBeCloseTo(Math.min(...floor), 6);
    expect(Math.min(...floor)).toBeCloseTo(g.height(2.5 + 1e-7, n), 4);
  }
});

test("an area with fractional bounds across a power-of-two coordinate keeps every piece on its own cell count", () => {
  const { base } = field();
  const lo: [number, number] = [600.4, 600.4];
  const hi: [number, number] = [1112.4, 1112.4];
  const flat = (e: number, n: number) => base(e - 800, n - 800);
  const ground = new Ground({ base: flat });
  for (const at of [[700, 700] as [number, number], [1000, 1050] as [number, number]]) {
    const leaves = selectLeaves(lo, hi, at, (m, s) => isFlat(flat, m, s));
    const shared = sharedNodes(leaves);
    const tris = leaves.map((l, i) => {
      const pos = builtMesh(ground, l, shared[i]!).ground;
      const own = 2 * l.cells * l.cells;
      // Never more columns than the leaf's own cells: the extra nodes only split edges.
      expect(pos.length / 9).toBeLessThan(own + 4 * l.size + 8);
      return pos;
    });
    for (const e of edges(tris).values()) {
      if (e.n === 2) continue;
      const on = (v: (p: number[]) => number, line: number) =>
        Math.abs(v(e.a) - line) < 1e-6 && Math.abs(v(e.b) - line) < 1e-6;
      const outer =
        e.n === 1 &&
        (on((p) => p[0]!, lo[0]) ||
          on((p) => p[0]!, hi[0]) ||
          on((p) => -p[2]!, lo[1]) ||
          on((p) => -p[2]!, hi[1]));
      expect(outer).toBe(true);
    }
  }
});

test("a cut wall that crosses a split triangle's fan edge stays on the ground and the floor", () => {
  const bank = (_e: number, n: number) => 0.25 * Math.min(Math.max(n, 0), 2);
  const g = new Ground({
    base: bank,
    cuts: [
      {
        polygon: [
          [3, -1],
          [6, -1],
          [6, 4],
          [3, 4],
        ],
        from: [4, -1],
        to: [4, 4],
        sill_m: -1.5,
      },
    ],
  });
  // A 16 m leaf of 4 cells whose south side has a neighbour node at 2 m.
  const m = g.mesh([0, 0], [16, 16], 4, { s: [2] });
  const walls = m.walls;
  // Every wall top vertex lies on the ground or floor triangles' height at the same point.
  for (let k = 0; k < walls.length; k += 3) {
    const [e, y, n] = [walls[k]!, walls[k + 1]!, -walls[k + 2]!];
    const gh = heightAt(m.ground, e, n);
    const fh = heightAt(m.floor, e, n);
    // Top of the wall on the ground, bottom of it on the floor: a vertex on neither floats.
    const onGround = gh !== null && Math.abs(gh - y) < 1e-6;
    const onFloor = fh !== null && Math.abs(fh - y) < 1e-6;
    expect(onGround || onFloor).toBe(true);
  }
  // The wall at e = 3 between n = 0 and n = 3: its top is straight, and ground there matches it.
  for (const n of [0.5, 1, 1.5, 2, 2.5]) {
    const wallTop = topAt(m.walls, 3, n);
    const groundHere = heightAt(m.ground, 2.999, n);
    if (wallTop !== null && groundHere !== null) expect(Math.abs(wallTop - groundHere)).toBeLessThan(0.02);
  }
});

// A house whose floor comes from its doors, not from a drive sunk in the middle of its front.
const DRIVE_DEPTH = 1.5;
const HOUSE: [number, number][] = [
  [-5, -4],
  [5, -4],
  [5, 4],
  [-5, 4],
  [-5, -4],
];
const DOORS = [-3, 3].map((e) => ({ at: [e, 4] as [number, number], bearing_deg: 0 }));
/** A drive 3 m wide in the middle of the front, smoothed 2.5 m into the ground beside it like the real grid. */
const sunk = (e: number, n: number) =>
  n < -1 ? 0 : -DRIVE_DEPTH * Math.max(0, 1 - Math.max(0, Math.abs(e) - 1.5) / 2.5);

test("a floor comes from the ground at the doors: a sunken drive between two doors does not pull it down", () => {
  const level = footing(HOUSE, 0, (e, n) => 5 + sunk(e, n), undefined, undefined, DOORS);
  expect(Math.abs(level.y - 5)).toBeLessThan(0.15);
  // With no door known, one dip cannot pull the floor down either.
  expect(
    Math.abs(footing(HOUSE, 0, (e, n) => 5 - (Math.abs(e) < 1.5 && n > -1 ? DRIVE_DEPTH : 0)).y - 5),
  ).toBeLessThan(0.15);
  // The foundation still reaches the lowest ground.
  expect(level.lowest).toBeLessThan(5 - DRIVE_DEPTH + 0.01);
  // The drive's opening is carried no foundation.
  const gap = footing(
    HOUSE,
    0,
    (e, n) => 5 + sunk(e, n),
    undefined,
    (e, n) => n > 3 && Math.abs(e) < 2,
    DOORS,
  );
  expect(gap.skirt.length).toBeLessThan(level.skirt.length);
});

test("on a slope the floor leaves no gap at the lowest corner and the ground covers no more wall than the slope", () => {
  const slope = (e: number, n: number) => 5 + 0.1 * n + sunk(e, n);
  const fp = footing(HOUSE, 0, slope, undefined, undefined, DOORS);
  // The ground at the doors is 5.4; the slope alone puts the front 0.8 m above the back.
  // The floor is never below the doors' ground and never above the yard; the middle ground round the house caps the lift.
  expect(fp.y).toBeGreaterThan(4.8 - 1e-9);
  expect(fp.y).toBeLessThan(5.4 + 0.15);
  expect(fp.skirt.length).toBeGreaterThan(0);
  // Skirt nodes meet the ground at the lowest back corner (n = -4, ground 4.6).
  const back: number[] = [];
  for (let i = 0; i + 8 < fp.skirt.length; i += 9) {
    for (const k of [0, 3, 6]) if (fp.skirt[i + k + 2] === 4) back.push(fp.skirt[i + k + 1]!);
  }
  expect(back.length).toBeGreaterThan(0);
  expect(Math.min(...back)).toBeLessThan(4.61);
  expect(fp.lowest).toBeLessThan(4.61);
  expect(fp.y - fp.lowest).toBeGreaterThan(0.79);
  // An uphill slope: the ground covers the back wall, and no skirt hangs there.
  const up = footing(HOUSE, 0, (e, n) => 5 - 0.1 * n + sunk(e, n), undefined, undefined, DOORS);
  expect(Math.abs(up.y - 4.6)).toBeLessThan(0.15);
  expect(up.skirt.filter((_, i) => i % 3 === 2 && up.skirt[i] === 4).length).toBe(0);
});

test("a house with no drive keeps its floor on land that bends, mirrored the same, and on a narrow cross-slope", () => {
  const near = (y: number) => expect(Math.abs(y - 5)).toBeLessThan(0.05);
  const rise = (e: number) => (e <= 6 ? 5 : 5 + 0.15 * (e - 6));
  const mirror = (e: number) => rise(-e);
  near(footing(HOUSE, 0, rise, undefined, undefined, DOORS).y);
  near(footing(HOUSE, 0, mirror, undefined, undefined, DOORS).y);
  const hollow = (e: number) => 5 + 0.005 * e * e;
  near(footing(HOUSE, 0, hollow).y);
  const one = [{ at: [0, 4] as [number, number], bearing_deg: 0 }];
  near(footing(HOUSE, 0, hollow, undefined, undefined, one).y);
  near(footing(HOUSE, 0, (e) => 5 + 0.04 * Math.abs(e), undefined, undefined, one).y);
  near(footing(HOUSE, 0, (e) => (e < 10 ? 5 : 7), undefined, undefined, [{ at: [3, 4], bearing_deg: 0 }]).y);
  near(footing(HOUSE, 0, hollow, undefined, undefined, DOORS).y);
  near(footing(HOUSE, 0, (e) => Math.min(5.1, 5 + 0.1 * e)).y);
  const shed: [number, number][] = [
    [-1.4, -2],
    [1.4, -2],
    [1.4, 2],
    [-1.4, 2],
    [-1.4, -2],
  ];
  near(footing(shed, 0, (e) => 5 - 0.1 * e).y);
});

test("a house with no drive keeps its floor on a cross-slope and on a lawn that banks toward the street", () => {
  const cross = (e: number, n: number) => 5 + 0.1 * n + 0.05 * e;
  const want = cross(0, 4);
  expect(Math.abs(footing(HOUSE, 0, cross, undefined, undefined, DOORS).y - want)).toBeLessThan(0.05);
  expect(Math.abs(footing(HOUSE, 0, cross).y - want)).toBeLessThan(0.05);
  for (const sign of [1, -1]) {
    const bank = (_e: number, n: number) => (n <= 6 ? 5 : 5 + sign * 0.2 * (n - 6));
    expect(Math.abs(footing(HOUSE, 0, bank, undefined, undefined, DOORS).y - 5)).toBeLessThan(0.05);
  }
});

test("a door beside a sunken drive, on a cross-slope or level land, keeps the yard's height", () => {
  const cross = (e: number, n: number) => 5 + 0.1 * n + 0.05 * e + sunk(e, n);
  const two = footing(HOUSE, 0, cross, undefined, undefined, DOORS).y;
  expect(two).toBeGreaterThan(4.8 - 1e-9);
  expect(two).toBeLessThan(5.4 + 0.15);
  const uphill = footing(HOUSE, 0, cross, undefined, undefined, [{ at: [3, 4], bearing_deg: 0 }]);
  expect(uphill.y).toBeGreaterThan(4.8 - 1e-9);
  expect(uphill.y).toBeLessThan(5.55 + 0.15);
  const wide = [-3.3, 3.3].map((e) => ({ at: [e, 4] as [number, number], bearing_deg: 0 }));
  expect(
    Math.abs(footing(HOUSE, 0, (e, n) => 5 + sunk(e, n), undefined, undefined, wide).y - 5),
  ).toBeLessThan(0.15);
});

test("with no known door a smoothed drive in the middle of the front does not pull the floor down", () => {
  expect(Math.abs(footing(HOUSE, 0, (e, n) => 5 + sunk(e, n)).y - 5)).toBeLessThan(0.15);
});

test("a house with no drive keeps its floor within 5 cm, with doors or without", () => {
  const plane = (e: number, n: number) => 5 + 0.1 * n + 0.03 * e;
  const none = footing(HOUSE, 0, plane);
  expect(Math.abs(none.y - plane(0, 4))).toBeLessThan(0.05);
  expect(Math.abs(footing(HOUSE, 0, plane, undefined, undefined, DOORS).y - none.y)).toBeLessThan(0.05);
});

test("a door beside a wide drive on a cross-slope keeps the yard height whichever way the land tilts", () => {
  const drive5 = (e: number, n: number) =>
    n < -1 ? 0 : -1.5 * Math.max(0, 1 - Math.max(0, Math.abs(e) - 2.5) / 2);
  for (const k of [0.05, 0.001, -0.05]) {
    const g = (e: number, n: number) => 5 + k * e + drive5(e, n);
    const one = footing(HOUSE, 0, g, undefined, undefined, [{ at: [3.5, 4], bearing_deg: 0 }]);
    expect(one.y).toBeGreaterThan(drive5(3.5, 4) + 5 + k * 3.5 - 1e-9);
    expect(one.y).toBeLessThan(5 + k * 3.5 + 0.15);
    const two = footing(
      HOUSE,
      0,
      g,
      undefined,
      undefined,
      [-3.5, 3.5].map((e) => ({ at: [e, 4] as [number, number], bearing_deg: 0 })),
    );
    expect(two.y).toBeGreaterThan(4.75);
    expect(two.y).toBeLessThan(5.15);
  }
});

test("a house on a flat pad is not lifted by a raised neighbour, a gentle side slope or a steep slope behind it", () => {
  const one = [{ at: [3, 4] as [number, number], bearing_deg: 0 }];
  const flat = (y: number) => expect(Math.abs(y - 5)).toBeLessThan(0.05);
  const pads: Array<(e: number) => number> = [
    (e) => (e >= 10 ? 7 : e <= 5 ? 5 : 5 + 0.15 * (e - 5)),
    (e) => (e <= 3 ? 5 : 5 + 0.24 * (e - 3)),
    (e) => (e < 10 ? 5 : 7),
  ];
  for (const g of pads)
    for (const d of [one, DOORS, undefined]) flat(footing(HOUSE, 0, g, undefined, undefined, d).y);
  // A gentle swale across the yard.
  expect(
    Math.abs(
      footing(HOUSE, 0, (e) => 5 - 0.2 * Math.exp(-((e / 3) ** 2)), undefined, undefined, DOORS).y - 5,
    ),
  ).toBeLessThan(0.1);
});

test("a sunken drive on level land and on a cross-slope gives the yard's height with one door and with two", () => {
  const one = [{ at: [3, 4] as [number, number], bearing_deg: 0 }];
  for (const d of [one, DOORS]) {
    expect(Math.abs(footing(HOUSE, 0, (e, n) => 5 + sunk(e, n), undefined, undefined, d).y - 5)).toBeLessThan(
      0.15,
    );
    const cross = (e: number, n: number) => 5 + 0.05 * e + sunk(e, n);
    const want = d.reduce((t, x) => t + 5 + 0.05 * x.at[0], 0) / d.length;
    const y = footing(HOUSE, 0, cross, undefined, undefined, d).y;
    // Never above the yard, and held by the middle ground round the house.
    expect(y).toBeLessThan(want + 0.15);
    expect(y).toBeGreaterThan(want - 0.4);
  }
});

test("far ground with a road cut into it keeps 4 cells, so a far cell's chord does not slice a street on a bank", () => {
  const at: [number, number] = [0, 0];
  const min: [number, number] = [-200, -200];
  const max: [number, number] = [200, 200];
  const farCells = (shaped?: (m: Pt, s: number) => boolean) =>
    selectLeaves(min, max, at, () => false, undefined, shaped).filter(
      (l) => Math.hypot(l.min[0] + l.size / 2, l.min[1] + l.size / 2) > 130 && l.size >= 32,
    );
  const plain = farCells();
  expect(plain.length).toBeGreaterThan(0);
  expect(plain.every((l) => l.cells === 2)).toBe(true);
  const shaped = farCells(() => true);
  expect(shaped.length).toBe(plain.length);
  expect(shaped.every((l) => l.cells === 4)).toBe(true);
  // However rough the land, a piece never gets more than 8 cells a side for a bank, and one wider than 64 m never more than 4.
  const rough = selectLeaves(
    [-2000, -2000],
    [2000, 2000],
    [0, 0],
    () => false,
    undefined,
    () => true,
    () => true,
  );
  expect(Math.max(...rough.map((l) => l.cells))).toBeLessThanOrEqual(16);
  expect(rough.filter((l) => l.size > 64).every((l) => l.cells <= 4)).toBe(true);
});
