// The background file of one area: the town past its edge, simple and small. Pure: positions in local
// metres in, one file out. The same input gives the same file byte for byte. See docs/backdrop.md.
import { gzipSync } from "node:zlib";
import {
  BACKDROP_LAND_CELL_M,
  BACKDROP_MAX_GZIP_BYTES,
  BACKDROP_NEAR_M,
  BACKDROP_REACH_M,
  BACKDROP_SCHEMA,
  BACKDROP_SECTOR_TRIANGLES,
  BACKDROP_SECTORS,
  BACKDROP_WOOD_CELL_M,
  type Backdrop,
  type BackdropSector,
  farTriangles,
  LAND_CELL_TRIANGLES,
  nearTriangles,
  ROAD_TRIANGLES,
  ROOF_FLAT,
  ROOF_GABLE,
  ROOF_PYRAMID,
  sectorOf,
  sectorTriangles,
  treeTriangles,
} from "@opentown/contracts";
import type { Sql } from "../db";
import { townSettings } from "../resolve";

type Pt = [number, number];

export interface BackdropBuilding {
  id: string;
  /** The outline in local metres, as published. */
  ring: Pt[];
  /** Metres above the datum, as the town records them. */
  base_m: number | null;
  eave_m: number | null;
  top_m: number | null;
  /** A shed or garage: left out past the near distance. */
  outbuilding?: boolean;
}
export interface BackdropTree {
  id: string;
  at: Pt;
  height_m: number | null;
  spread_m: number | null;
  conifer?: boolean;
}
export interface BackdropWood {
  id: string;
  /** Outer rings of the tree cover in local metres. */
  rings: Pt[][];
  mean_height_m: number;
}
export interface BackdropRoad {
  id: string;
  lines: Pt[][];
  width_m: number;
}
export interface BackdropInput {
  /** The area's outline rings, local metres. */
  area: Pt[][];
  buildings: BackdropBuilding[];
  trees: BackdropTree[];
  woods: BackdropWood[];
  roads: BackdropRoad[];
  /** Everything the area itself draws, by id: never drawn again here. */
  drawn: ReadonlySet<string>;
  /** Everything a restriction hides: drawn nowhere. */
  restricted: ReadonlySet<string>;
  /** The stretch zones the area draws for its homes' streets, by street id, as rings in local metres. */
  zones?: ReadonlyMap<string, Pt[][]>;
  /** Set when the release publishes ground heights: the land then stands on them, above this datum height. */
  originH?: number;
}
export interface BackdropResult {
  file: Backdrop;
  /** Who is in the file, so a test (and the publisher's log) can see it; the file itself names no one. */
  kept: { buildings: string[]; trees: string[]; woods: string[]; roads: string[] };
  /** Things left out to fit the budgets, farthest and smallest first. */
  dropped: number;
}

const fnv = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
const dm = (m: number) => Math.round(m * 10) || 0;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function inRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Metres from a point to the area: 0 inside it, else to the nearest edge. */
function distToArea(p: Pt, rings: readonly Pt[][]): number {
  if (rings.some((r) => inRing(p, r))) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (const r of rings)
    for (let i = 0; i < r.length; i++) best = Math.min(best, distToSegment(p, r[i]!, r[(i + 1) % r.length]!));
  return best;
}

/** Douglas-Peucker on a closed ring (no closing vertex) or an open line. */
function simplify(pts: readonly Pt[], tol: number, closed: boolean): Pt[] {
  if (pts.length <= (closed ? 3 : 2)) return [...pts];
  if (closed) {
    // Anchor on the first vertex and the one farthest from it, and simplify the two chains between.
    let f = 1;
    for (let i = 2; i < pts.length; i++)
      if (
        Math.hypot(pts[i]![0] - pts[0]![0], pts[i]![1] - pts[0]![1]) >
        Math.hypot(pts[f]![0] - pts[0]![0], pts[f]![1] - pts[0]![1])
      )
        f = i;
    const first = simplify(pts.slice(0, f + 1), tol, false);
    const second = simplify([...pts.slice(f), pts[0]!], tol, false);
    return [...first, ...second.slice(1, -1)];
  }
  const keep = new Array<boolean>(pts.length).fill(false);
  const run = (lo: number, hi: number) => {
    let far = -1;
    let d = tol;
    for (let i = lo + 1; i < hi; i++) {
      const x = distToSegment(pts[i]!, pts[lo]!, pts[hi]!);
      if (x > d) {
        d = x;
        far = i;
      }
    }
    if (far < 0) return;
    keep[far] = true;
    run(lo, far);
    run(far, hi);
  };
  keep[0] = true;
  keep[pts.length - 1] = true;
  run(0, pts.length - 1);
  return pts.filter((_, i) => keep[i]);
}

const signedArea = (r: readonly Pt[]) => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
};

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function isConvex(r: readonly Pt[]): boolean {
  for (let i = 0; i < r.length; i++)
    if (cross(r[i]!, r[(i + 1) % r.length]!, r[(i + 2) % r.length]!) < -1e-9) return false;
  return true;
}

/** The smallest rectangle round a ring, turned to one of its edges: centre, half sides (u longer), angle of u from east. */
function turnedBox(r: readonly Pt[]): { c: Pt; hu: number; hv: number; angle: number; area: number } {
  let best = { c: [0, 0] as Pt, hu: 0, hv: 0, angle: 0, area: Number.POSITIVE_INFINITY };
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let u0 = Number.POSITIVE_INFINITY;
    let u1 = Number.NEGATIVE_INFINITY;
    let v0 = Number.POSITIVE_INFINITY;
    let v1 = Number.NEGATIVE_INFINITY;
    for (const p of r) {
      const u = p[0] * ux + p[1] * uy;
      const v = -p[0] * uy + p[1] * ux;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < best.area - 1e-9) {
      const cu = (u0 + u1) / 2;
      const cv = (v0 + v1) / 2;
      const long = u1 - u0 >= v1 - v0;
      const angle = (Math.atan2(long ? uy : ux, long ? ux : -uy) * 180) / Math.PI;
      best = {
        c: [cu * ux - cv * uy, cu * uy + cv * ux],
        hu: Math.max(u1 - u0, v1 - v0) / 2,
        hv: Math.min(u1 - u0, v1 - v0) / 2,
        angle: ((Math.round(angle) % 180) + 180) % 180,
        area,
      };
    }
  }
  return best;
}

/** A tiny item to draw or drop. */
interface Item {
  sector: number;
  kind: "near" | "far" | "tree" | "wood" | "road";
  /** Metres from the area's edge. */
  dist: number;
  size: number;
  tris: number;
  /** For a stable order. */
  key: string;
  nums: number[];
}
/** Land cells are items too. */
interface Cell {
  sector: number;
  col: number;
  row: number;
  dist: number;
}

/** Highest first: far and small go before near and big. */
const dropScore = (dist: number, size: number) => dist / (1 + size / 10);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

export function buildBackdrop(input: BackdropInput): BackdropResult {
  const rings = input.area.filter((r) => r.length >= 3);
  const all = rings.flat();
  if (!all.length) throw new Error("the area has no outline");
  const lo: Pt = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))];
  const hi: Pt = [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  // The same centre the page uses for the area's own shadow and ground.
  const at: Pt = [Math.round(((lo[0] + hi[0]) / 2) * 10) / 10, Math.round(((lo[1] + hi[1]) / 2) * 10) / 10];
  const radius = Math.max(...all.map((p) => Math.hypot(p[0] - at[0], p[1] - at[1])));
  const rel = (p: Pt): Pt => [p[0] - at[0], p[1] - at[1]];
  const sectorAt = (p: Pt) => sectorOf(dm(p[0] - at[0]), dm(p[1] - at[1]));
  const away = (p: Pt) => distToArea(p, rings);
  const usable = (id: string) => !input.drawn.has(id) && !input.restricted.has(id);

  // Where the ground stands in the area: the land is measured from it.
  const withBase = input.buildings.filter(
    (b) => b.base_m !== null && b.ring.length >= 3 && !input.restricted.has(b.id),
  );
  const inside = withBase.filter((b) => rings.some((r) => inRing(centre(b.ring), r)));
  const ref = withBase.length
    ? median((inside.length ? inside : withBase).map((b) => b.base_m!))
    : (input.originH ?? 0);

  // --- Land: a grid of heights from building bases, eased to the area's ground at its edge.
  const cell = BACKDROP_LAND_CELL_M;
  // The page's flat ground is an axis-aligned square of this half-width round the area's centre.
  const gmHalf = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 2 + 450;
  const boxDist = (p: Pt) => Math.max(Math.abs(p[0] - at[0]), Math.abs(p[1] - at[1]));
  const extent = Math.max(radius + BACKDROP_REACH_M, gmHalf + 400 + cell);
  const gx0 = -Math.ceil(extent / cell);
  const cols = 2 * Math.ceil(extent / cell) + 1;
  const sum = new Array<number>(cols * cols).fill(0);
  const wt = new Array<number>(cols * cols).fill(0);
  for (const b of input.buildings) {
    if (b.base_m === null || b.ring.length < 3 || input.restricted.has(b.id)) continue;
    const c = rel(centre(b.ring));
    const fx = c[0] / cell - gx0;
    const fy = c[1] / cell - gx0;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    if (ix < 0 || iy < 0 || ix >= cols - 1 || iy >= cols - 1) continue;
    const h = clamp(b.base_m - ref, -150, 150);
    for (const [ox, oy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      const w = (ox ? fx - ix : 1 - (fx - ix)) * (oy ? fy - iy : 1 - (fy - iy));
      const k = (iy + oy) * cols + ix + ox;
      sum[k] = (sum[k] ?? 0) + w * h;
      wt[k] = (wt[k] ?? 0) + w;
    }
  }
  let height = sum.map((s, i) => (wt[i]! > 0.05 ? s / wt[i]! : Number.NaN));
  // Corners with no building near take the mean of their neighbours, outward in rings.
  for (let pass = 0; pass < cols && height.some(Number.isNaN); pass++) {
    const next = [...height];
    for (let r = 0; r < cols; r++)
      for (let c = 0; c < cols; c++) {
        if (!Number.isNaN(height[r * cols + c]!)) continue;
        const near = [
          r > 0 ? height[(r - 1) * cols + c]! : Number.NaN,
          r < cols - 1 ? height[(r + 1) * cols + c]! : Number.NaN,
          c > 0 ? height[r * cols + c - 1]! : Number.NaN,
          c < cols - 1 ? height[r * cols + c + 1]! : Number.NaN,
        ].filter((v) => !Number.isNaN(v));
        if (near.length) next[r * cols + c] = near.reduce((a, v) => a + v, 0) / near.length;
      }
    height = next;
  }
  height = height.map((h) => (Number.isNaN(h) ? 0 : h));
  // One smoothing pass, then ease to the area's ground: flat under the area's own ground, the full rise 400 m beyond.
  height = height.map((h, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    let s = h * 2;
    let n = 2;
    for (const [dr, dc] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      const rr = r + dr;
      const cc = c + dc;
      if (rr >= 0 && rr < cols && cc >= 0 && cc < cols) {
        s += height[rr * cols + cc]!;
        n++;
      }
    }
    const corner: Pt = [at[0] + (c + gx0) * cell, at[1] + (r + gx0) * cell];
    // Flat wherever the page's ground square lies (corners within it plus one cell), then the full rise 400 m on.
    // With ground heights the page's own easing (edge to ref + land over 400 m) is the one transition.
    return input.originH !== undefined
      ? s / n
      : (s / n) * clamp((boxDist(corner) - (gmHalf + cell)) / 400, 0, 1);
  });
  const landH = height.map((h) => dm(h));

  // --- Everything else, as items in wedges.
  const items: Item[] = [];
  const keptBuildings: string[] = [];
  const keptTrees: string[] = [];
  const woodOwners = new Set<string>();
  const roadOwners = new Set<string>();
  const owners = new Map<Item, string>();
  const add = (it: Item, owner: string) => {
    items.push(it);
    owners.set(it, owner);
  };

  for (const b of [...input.buildings].sort((a, z) => (a.id < z.id ? -1 : 1))) {
    if (!usable(b.id) || b.ring.length < 3 || b.top_m === null) continue;
    const c0 = centre(b.ring);
    if (rings.some((r) => inRing(c0, r))) continue;
    const dist = away(c0);
    if (dist > BACKDROP_REACH_M) continue;
    const near = dist <= BACKDROP_NEAR_M;
    const base = b.base_m ?? b.top_m - 7;
    const topH = clamp(b.top_m - base, 2.5, 80);
    const eaveH = clamp((b.eave_m ?? b.top_m - Math.min(2.5, topH * 0.3)) - base, 2, topH);
    const tint = fnv(b.id) & 255;
    const open =
      b.ring.at(-1)![0] === b.ring[0]![0] && b.ring.at(-1)![1] === b.ring[0]![1]
        ? b.ring.slice(0, -1)
        : b.ring;
    const footprint = Math.abs(signedArea(open));
    if (footprint < (near ? 12 : 40) || (!near && b.outbuilding)) continue;
    if (near) {
      let ring = simplify(open, 1, true);
      for (let tol = 2; ring.length > 12 && tol < 16; tol *= 2) ring = simplify(open, tol, true);
      if (ring.length > 12 || ring.length < 3) {
        const box = turnedBox(open);
        const a = (box.angle * Math.PI) / 180;
        const [ux, uy] = [Math.cos(a), Math.sin(a)];
        ring = (
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ] as const
        ).map(([su, sv]) => [
          box.c[0] + su * box.hu * ux - sv * box.hv * uy,
          box.c[1] + su * box.hu * uy + sv * box.hv * ux,
        ]) as Pt[];
      }
      if (signedArea(ring) < 0) ring = [...ring].reverse();
      const mid: Pt = [
        (Math.min(...ring.map((p) => p[0])) + Math.max(...ring.map((p) => p[0]))) / 2,
        (Math.min(...ring.map((p) => p[1])) + Math.max(...ring.map((p) => p[1]))) / 2,
      ];
      // Whole decimetres, with repeats and slivers gone.
      const q: Pt[] = [];
      for (const p of ring) {
        const v: Pt = [dm(p[0] - mid[0]), dm(p[1] - mid[1])];
        const l = q.at(-1);
        if (!l || l[0] !== v[0] || l[1] !== v[1]) q.push(v);
      }
      if (q.length > 1 && q[0]![0] === q.at(-1)![0] && q[0]![1] === q.at(-1)![1]) q.pop();
      if (q.length < 3 || Math.abs(signedArea(q)) < 1200) continue;
      const rise = topH - eaveH;
      const roof =
        rise < 0.8 ? ROOF_FLAT : !isConvex(q) ? ROOF_FLAT : q.length === 4 ? ROOF_GABLE : ROOF_PYRAMID;
      const eave = roof === ROOF_FLAT ? (rise < 0.8 ? topH : eaveH + rise / 2) : eaveH;
      const top = roof === ROOF_FLAT ? eave : topH;
      const at2: Pt = [mid[0] - at[0], mid[1] - at[1]];
      add(
        {
          sector: sectorAt(mid),
          kind: "near",
          dist,
          size: Math.sqrt(footprint),
          tris: nearTriangles(q.length, roof),
          key: b.id,
          nums: [tint, dm(at2[0]), dm(at2[1]), dm(eave), dm(top), roof, q.length, ...q.flat()],
        },
        b.id,
      );
    } else {
      const box = turnedBox(open);
      if (!box.hu || !box.hv) continue;
      const rise = topH - eaveH;
      const gabled = rise >= 1.5 && box.hv >= 2 ? 1 : 0;
      const eave = gabled ? eaveH : topH;
      add(
        {
          sector: sectorAt(box.c),
          kind: "far",
          dist,
          size: Math.sqrt(footprint),
          tris: farTriangles(!!gabled),
          key: b.id,
          nums: [
            tint,
            dm(box.c[0] - at[0]),
            dm(box.c[1] - at[1]),
            dm(Math.max(1, box.hu)),
            dm(Math.max(1, box.hv)),
            box.angle,
            dm(eave),
            dm(topH),
            gabled,
          ],
        },
        b.id,
      );
    }
  }

  for (const t of [...input.trees].sort((a, z) => (a.id < z.id ? -1 : 1))) {
    if (!usable(t.id)) continue;
    const dist = away(t.at);
    if (dist === 0 || dist > BACKDROP_REACH_M) continue;
    const h = clamp(t.height_m ?? 8, 2, 45);
    const r = clamp((t.spread_m ?? h * 0.6) / 2, 1, 15);
    add(
      {
        sector: sectorAt(t.at),
        kind: "tree",
        dist,
        size: 2 * r,
        tris: treeTriangles(!!t.conifer),
        key: t.id,
        nums: [dm(t.at[0] - at[0]), dm(t.at[1] - at[1]), dm(h), dm(r), t.conifer ? 1 : 0],
      },
      t.id,
    );
  }

  // Things a wood block must never cover: roads (with half their width), buildings and the area's outline.
  const blockers: Blocker[] = [];
  for (const r of input.roads)
    for (const line of r.lines)
      for (let i = 0; i + 1 < line.length; i++)
        blockers.push(blocker([line[i]!, line[i + 1]!], false, r.width_m / 2 + WOOD_CLEAR_M));
  for (const b of input.buildings) if (b.ring.length >= 3) blockers.push(blocker(b.ring, true, WOOD_CLEAR_M));
  for (const r of rings) blockers.push(blocker(r, true, 0));

  const woodCells = new Set<string>();
  for (const w of [...input.woods].sort((a, z) => (a.id < z.id ? -1 : 1))) {
    if (!usable(w.id)) continue;
    const ringsOfWood = w.rings.filter((r) => r.length >= 3);
    const pts = ringsOfWood.flat();
    if (!pts.length) continue;
    const g = BACKDROP_WOOD_CELL_M;
    const x0 = Math.floor((Math.min(...pts.map((p) => p[0])) - at[0]) / g);
    const x1 = Math.ceil((Math.max(...pts.map((p) => p[0])) - at[0]) / g);
    const y0 = Math.floor((Math.min(...pts.map((p) => p[1])) - at[1]) / g);
    const y1 = Math.ceil((Math.max(...pts.map((p) => p[1])) - at[1]) / g);
    for (let gx = x0; gx <= x1; gx++)
      for (let gy = y0; gy <= y1; gy++) {
        const p: Pt = [at[0] + gx * g, at[1] + gy * g];
        if (!ringsOfWood.some((r) => inRing(p, r))) continue;
        const dist = away(p);
        if (dist === 0 || dist > BACKDROP_REACH_M) continue;
        // Never on a road, a building or the area's outline, nor in the first stretch past the edge.
        if (squareDist(p, g / 2, rings) < WOOD_EDGE_CLEAR_M) continue;
        if (blockers.some((k) => touchesSquare(k, p, g / 2))) continue;
        // Two overlapping woods give one block a cell: the first by id.
        if (woodCells.has(`${gx},${gy}`)) continue;
        woodCells.add(`${gx},${gy}`);
        // Blocks differ a little in height, from the block's own place, so the canopy is not a table.
        const jitter = 0.85 + 0.3 * ((fnv(`${gx},${gy}`) & 255) / 255);
        add(
          {
            sector: sectorAt(p),
            kind: "wood",
            dist,
            size: g,
            tris: 6,
            key: `${w.id}:${gx},${gy}`,
            nums: [gx, gy, dm(clamp(w.mean_height_m * jitter, 2, 40))],
          },
          w.id,
        );
      }
  }

  for (const r of [...input.roads].sort((a, z) => (a.id < z.id ? -1 : 1))) {
    if (input.restricted.has(r.id)) continue;
    const width = dm(clamp(r.width_m, 2, 30));
    let n = 0;
    // What the area draws of this street (its stretch zones) is cut away too; other roads crossing a zone stay.
    const cutBy = [...rings, ...(input.zones?.get(r.id) ?? [])];
    // With ground heights a strip is a flat quad on sloped land, so strips are short enough to follow it.
    const stripM = input.originH === undefined ? 60 : 6;
    for (const line of r.lines) {
      const pts = simplify(line, 2, false);
      for (let i = 0; i + 1 < pts.length; i++) {
        // Cut where the line crosses the area's outline: what lies inside is the area's own street.
        for (const [a, b] of outsideOf(pts[i]!, pts[i + 1]!, cutBy)) {
          // Strips of at most 60 m (6 m on sloped ground), so each lies in one wedge.
          const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / stripM));
          for (let k = 0; k < parts; k++) {
            const p: Pt = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts];
            const q: Pt = [
              a[0] + ((b[0] - a[0]) * (k + 1)) / parts,
              a[1] + ((b[1] - a[1]) * (k + 1)) / parts,
            ];
            const mid: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
            const dist = away(mid);
            if (dist > BACKDROP_NEAR_M) continue;
            add(
              {
                sector: sectorAt(mid),
                kind: "road",
                dist,
                size: r.width_m,
                tris: ROAD_TRIANGLES,
                key: `${r.id}:${n++}`,
                nums: [dm(p[0] - at[0]), dm(p[1] - at[1]), dm(q[0] - at[0]), dm(q[1] - at[1]), width],
              },
              r.id,
            );
          }
        }
      }
    }
  }

  // --- Land cells the page draws: those the area's own ground does not already cover.
  const cells: Cell[] = [];
  for (let r = 0; r < cols - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const mid: Pt = [at[0] + (c + gx0 + 0.5) * cell, at[1] + (r + gx0 + 0.5) * cell];
      if (boxDist(mid) < gmHalf - cell / 2) continue;
      const dist = away(mid);
      if (dist === 0 || dist > BACKDROP_REACH_M) continue;
      cells.push({ sector: sectorAt(mid), col: c, row: r, dist });
    }

  // --- Budgets: a wedge holds a fixed number of triangles; the farthest and smallest go first.
  const emptyW = (): BackdropSector => ({ near: [], far: [], trees: [], wood: [], roads: [] });
  const assemble = (itemList: Item[], cellList: Cell[]): Backdrop => {
    const sectors = Array.from({ length: BACKDROP_SECTORS }, emptyW);
    const order = [...itemList].sort(
      (a, z) => a.sector - z.sector || (a.key < z.key ? -1 : a.key > z.key ? 1 : 0),
    );
    for (const it of order) {
      const w = sectors[it.sector]!;
      const into = { near: w.near, far: w.far, tree: w.trees, wood: w.wood, road: w.roads }[it.kind];
      into.push(...it.nums);
    }
    const lc = Array.from({ length: BACKDROP_SECTORS }, () => [] as number[]);
    for (const c of [...cellList].sort((a, z) => a.row - z.row || a.col - z.col))
      lc[c.sector]!.push(c.col, c.row);
    return {
      schema: BACKDROP_SCHEMA,
      at,
      radius_m: Math.round(radius * 10) / 10,
      ref_m: input.originH === undefined ? 0 : Math.round((ref - input.originH) * 10) / 10,
      flat_half_m: Math.round(gmHalf * 10) / 10,
      land: { cell_m: cell, x0: dm(gx0 * cell), y0: dm(gx0 * cell), cols, rows: cols, h: landH, cells: lc },
      sectors,
    };
  };

  let liveItems = items;
  let liveCells = cells;
  let dropped = 0;
  /** Takes the worst things of wedge `s` away until about `over` triangles are gone. */
  const shrink = (s: number, over: number): void => {
    const pool: { score: number; key: string; item?: Item; cell?: Cell; tris: number }[] = [];
    for (const it of liveItems)
      if (it.sector === s)
        pool.push({ score: dropScore(it.dist, it.size), key: it.key, item: it, tris: it.tris });
    for (const c of liveCells)
      if (c.sector === s)
        pool.push({
          score: dropScore(c.dist, cell) * 0.6,
          key: `~${String(c.row).padStart(4, "0")}${String(c.col).padStart(4, "0")}`,
          cell: c,
          tris: LAND_CELL_TRIANGLES,
        });
    pool.sort((a, z) => z.score - a.score || (a.key < z.key ? -1 : a.key > z.key ? 1 : 0));
    let gone = 0;
    const dropItems = new Set<Item>();
    const dropCells = new Set<Cell>();
    for (const p of pool) {
      if (gone >= over) break;
      gone += p.tris;
      if (p.item) dropItems.add(p.item);
      if (p.cell) dropCells.add(p.cell);
    }
    dropped += dropItems.size + dropCells.size;
    liveItems = liveItems.filter((x) => !dropItems.has(x));
    liveCells = liveCells.filter((x) => !dropCells.has(x));
  };
  let file = assemble(liveItems, liveCells);
  // Each wedge stays under its triangle cap; dropping a wood block can open new side faces, so this runs again after any drop.
  const fit = () => {
    for (let guard = 0; guard < 200; guard++) {
      let over = false;
      for (let s = 0; s < BACKDROP_SECTORS; s++) {
        const n = sectorTriangles(file, s);
        if (n > BACKDROP_SECTOR_TRIANGLES) {
          shrink(s, n - BACKDROP_SECTOR_TRIANGLES);
          over = true;
        }
      }
      if (!over) break;
      file = assemble(liveItems, liveCells);
    }
  };
  fit();
  // The file itself: gzipped it stays under the cap; the farthest and smallest go first here too.
  for (
    let guard = 0;
    guard < 60 && gzipSync(JSON.stringify(file)).length > BACKDROP_MAX_GZIP_BYTES;
    guard++
  ) {
    const worst = [...liveItems].sort(
      (a, z) => dropScore(z.dist, z.size) - dropScore(a.dist, a.size) || (a.key < z.key ? -1 : 1),
    );
    const cut = new Set(worst.slice(0, Math.max(50, Math.ceil(liveItems.length * 0.05))));
    dropped += cut.size;
    liveItems = liveItems.filter((x) => !cut.has(x));
    file = assemble(liveItems, liveCells);
    fit();
  }
  for (const it of liveItems) {
    const o = owners.get(it)!;
    if (it.kind === "near" || it.kind === "far") keptBuildings.push(o);
    else if (it.kind === "tree") keptTrees.push(o);
    else if (it.kind === "wood") woodOwners.add(o);
    else if (it.kind === "road") roadOwners.add(o);
  }
  const uniq = (v: string[]) => [...new Set(v)].sort();
  return {
    file,
    kept: {
      buildings: uniq(keptBuildings),
      trees: uniq(keptTrees),
      woods: [...woodOwners].sort(),
      roads: [...roadOwners].sort(),
    },
    dropped,
  };
}

/** No wood block stands closer than this to the area's edge. */
export const WOOD_EDGE_CLEAR_M = 150;
/** A wood block keeps this far from a road's side and a building's wall. */
const WOOD_CLEAR_M = 2;

interface Blocker {
  pts: Pt[];
  closed: boolean;
  /** Metres the shape is thickened by. */
  padM: number;
  box: [number, number, number, number];
}
const blocker = (pts: Pt[], closed: boolean, padM: number): Blocker => ({
  pts,
  closed,
  padM,
  box: [
    Math.min(...pts.map((p) => p[0])) - padM,
    Math.min(...pts.map((p) => p[1])) - padM,
    Math.max(...pts.map((p) => p[0])) + padM,
    Math.max(...pts.map((p) => p[1])) + padM,
  ],
});

/** Whether segment a-b crosses or lies in the axis-aligned square [x0,x1] x [y0,y1] (Liang-Barsky). */
function segmentInBox(a: Pt, b: Pt, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const d = [b[0] - a[0], b[1] - a[1]];
  const lim: [number, number][] = [
    [-d[0]!, a[0] - x0],
    [d[0]!, x1 - a[0]],
    [-d[1]!, a[1] - y0],
    [d[1]!, y1 - a[1]],
  ];
  for (const [p, q] of lim) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Whether the shape, thickened by its padM, touches the square of half-side `half` round `c`. */
function touchesSquare(k: Blocker, c: Pt, half: number): boolean {
  const [x0, y0, x1, y1] = [c[0] - half, c[1] - half, c[0] + half, c[1] + half];
  if (k.box[2] < x0 || k.box[0] > x1 || k.box[3] < y0 || k.box[1] > y1) return false;
  const n = k.pts.length;
  const grown = k.padM;
  for (let i = 0; i < (k.closed ? n : n - 1); i++)
    if (segmentInBox(k.pts[i]!, k.pts[(i + 1) % n]!, x0 - grown, y0 - grown, x1 + grown, y1 + grown))
      return true;
  // A square wholly inside a closed shape touches no edge of it.
  return k.closed && inRing(c, k.pts);
}

/** Metres from the area to the nearest point of the square round `c`: 0 when they touch. */
function squareDist(c: Pt, half: number, rings: readonly Pt[][]): number {
  const [x0, y0, x1, y1] = [c[0] - half, c[1] - half, c[0] + half, c[1] + half];
  const corners: Pt[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  let best = distToArea(c, rings);
  for (const p of corners) best = Math.min(best, distToArea(p, rings));
  // An outline vertex inside the square, or an edge crossing it, is a touch.
  for (const r of rings)
    for (let i = 0; i < r.length; i++) {
      if (segmentInBox(r[i]!, r[(i + 1) % r.length]!, x0, y0, x1, y1)) return 0;
      // A vertex facing the middle of a side is nearer than any corner.
      const v = r[i]!;
      best = Math.min(best, Math.hypot(Math.max(0, x0 - v[0], v[0] - x1), Math.max(0, y0 - v[1], v[1] - y1)));
    }
  return best;
}

/** The parts of segment a-b that lie outside every ring, cut exactly where it crosses one. */
function outsideOf(a: Pt, b: Pt, rings: readonly (readonly Pt[])[]): [Pt, Pt][] {
  const ts = [0, 1];
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]!;
      const q = ring[(i + 1) % ring.length]!;
      const [ex, ey] = [q[0] - p[0], q[1] - p[1]];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
    }
  ts.sort((x, y) => x - y);
  const out: [Pt, Pt][] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const [t0, t1] = [ts[i]!, ts[i + 1]!];
    if (t1 - t0 < 1e-6) continue;
    const m = (t0 + t1) / 2;
    const mid: Pt = [a[0] + dx * m, a[1] + dy * m];
    if (rings.some((r) => inRing(mid, r))) continue;
    out.push([
      [a[0] + dx * t0, a[1] + dy * t0],
      [a[0] + dx * t1, a[1] + dy * t1],
    ]);
  }
  return out;
}

function centre(ring: readonly Pt[]): Pt {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** The layer key of a pack's tree-cover outlines: polygons with a mean height. */
export const WOOD_LAYER = "landcover-trees";
/** The key that holds a tree-cover polygon's mean height, metres. */
export const WOOD_HEIGHT_KEY = "tree_cover.mean_height_m";

interface Geo {
  type: string;
  coordinates: unknown;
}

const ringsOf = (g: Geo): number[][][] =>
  g.type === "Polygon"
    ? [(g.coordinates as number[][][])[0]!]
    : g.type === "MultiPolygon"
      ? (g.coordinates as number[][][][]).map((p) => p[0]!)
      : [];

const speciesKey = (s: string): string => s.toLowerCase().replace(/[\s-]+/g, "");
const isConifer = (habit: unknown, species: unknown, table: (readonly [string, unknown])[]): boolean => {
  if (typeof habit === "string" && habit !== "") return habit === "conifer";
  if (typeof species !== "string") return false;
  const key = speciesKey(species);
  return table.some(([k, v]) => k === key && v === "conifer");
};

/**
 * Reads what lies within the background's reach of one area, in local metres. Whatever the area itself publishes
 * (`drawn`) is marked so it is not drawn twice; whatever an active restriction covers, a building recorded as gone,
 * and anything from a source that may not be redistributed, is left out.
 */
export async function backdropInput(
  sql: Sql,
  townId: string,
  areaId: string,
  P: { toLocal(lon: number, lat: number, h?: number): [number, number, number] },
  layers: { key: string; entity_kind: string; render: { recipe?: string } | null }[],
  forbidden: ReadonlySet<string>,
  drawn: ReadonlySet<string>,
  zoneGeoms?: ReadonlyMap<string, string[]>,
  hidden: ReadonlySet<string> = new Set(),
): Promise<BackdropInput> {
  const [area] = await sql<
    { g: string }[]
  >`SELECT ST_AsGeoJSON(area) AS g FROM coverage_areas WHERE id = ${areaId}`;
  const outline = JSON.parse(area!.g) as Geo;
  const local = (c: number[][]) => c.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as Pt);
  const kinds = (recipe: string) => [
    ...new Set(layers.filter((l) => l.render?.recipe === recipe).map((l) => l.entity_kind)),
  ];
  const near = async (kindList: string[], m: number) =>
    kindList.length
      ? await sql<{ id: string; geom: string; source_key: string | null; suppressed_by: string | null }[]>`
          SELECT e.id::text AS id, e.suppressed_by::text AS suppressed_by, rg.source_key, ST_AsGeoJSON(rg.geom) AS geom
          FROM resolved_geometry rg
          JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(kindList)}
          JOIN coverage_areas ca ON ca.id = ${areaId}
          WHERE ST_DWithin(rg.geom::geography, ca.area::geography, ${m})
          ORDER BY e.stable_key`
      : [];
  const buildings = await near(kinds("building"), BACKDROP_REACH_M);
  const trees = await near(kinds("tree"), BACKDROP_REACH_M);
  // Roads out as far as woods stand (and a block more), so a wood block never covers one; only the near ones are drawn.
  const roads = await near(kinds("ribbon"), BACKDROP_REACH_M + BACKDROP_WOOD_CELL_M);
  const woodKinds = [...new Set(layers.filter((l) => l.key === WOOD_LAYER).map((l) => l.entity_kind))];
  const woods = await near(woodKinds, BACKDROP_REACH_M);
  const everyone = [...buildings, ...trees, ...roads, ...woods].map((r) => r.id);
  const buildingIds = new Set(buildings.map((r) => r.id));
  const values = new Map<string, Record<string, unknown>>();
  const restricted = new Set<string>();
  const gone = new Set<string>();
  /** Things a pack says are not there; the survivor of a record joined to one of them is gone too. */
  const spokenGone = new Set<string>();
  for (let i = 0; i < everyone.length; i += 5000) {
    const part = everyone.slice(i, i + 5000);
    for (const v of await sql<{ id: string; key: string; value: unknown; source_key: string | null }[]>`
      SELECT entity_id::text AS id, key, value, source_key FROM resolved WHERE entity_id IN ${sql(part)} AND key IN ${sql(
        [
          "height.base_elevation_m",
          "height.eave_elevation_m",
          "height.top_elevation_m",
          "structure.kind",
          "building.standing",
          "tree.standing",
          "thing.present",
          "thing.offset_m",
          "tree.height_m",
          "tree.crown_spread_m",
          "tree.habit",
          "tree.species",
          "road.surface_width_m",
          WOOD_HEIGHT_KEY,
        ],
      )}`) {
      // A demolished thing stays gone whatever source said so; any other value from a source that may not be redistributed is not read.
      // A building is marked gone by its own key only: `thing.present` is never read for one.
      if (
        (v.key === "building.standing" ||
          v.key === "tree.standing" ||
          (v.key === "thing.present" && !buildingIds.has(v.id))) &&
        v.value === false
      ) {
        // A word from a source that may not be redistributed is not heard: the release itself ignores it.
        if (v.key !== "thing.present" || !(v.source_key && forbidden.has(v.source_key))) {
          gone.add(v.id);
          if (v.key === "thing.present") spokenGone.add(v.id);
        }
      }
      if (v.source_key && forbidden.has(v.source_key)) continue;
      const m = values.get(v.id) ?? {};
      m[v.key] = v.value;
      values.set(v.id, m);
    }
    for (const r of await sql<{ id: string }[]>`
      SELECT entity_id::text AS id FROM entity_restrictions WHERE active AND entity_id IN ${sql(part)}`)
      restricted.add(r.id);
  }
  // Removing a tree joined from two records removes both: the survivor goes with the record a pack took out.
  for (const r of trees) if (r.suppressed_by && spokenGone.has(r.id)) gone.add(r.suppressed_by);
  // A pack may name only the species and map it to a habit in a town setting, as the page does.
  const table = ((await townSettings(sql, townId))["tree.habit_table"] ?? {}) as Record<string, unknown>;
  const habitTable = Object.entries(table).map(([k, v]) => [speciesKey(k), v] as const);
  const num = (id: string, k: string) => {
    const v = values.get(id)?.[k];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const allowed = (r: { id: string; source_key: string | null }) =>
    !(r.source_key && forbidden.has(r.source_key));
  const out: BackdropInput = {
    area: ringsOf(outline).map(local),
    buildings: [],
    trees: [],
    woods: [],
    roads: [],
    drawn,
    restricted: new Set([...restricted, ...gone, ...hidden]),
  };
  if (zoneGeoms?.size)
    out.zones = new Map(
      [...zoneGeoms].map(([id, gs]) => [id, gs.flatMap((g) => ringsOf(JSON.parse(g)).map(local))]),
    );
  for (const r of buildings.filter(allowed)) {
    // One of two outlines of one building is drawn: the weaker is marked by the one that stands.
    if (r.suppressed_by) continue;
    const rings = ringsOf(JSON.parse(r.geom));
    // The largest outline stands for the building.
    const ring = rings.map(local).sort((a, z) => Math.abs(signedArea(z)) - Math.abs(signedArea(a)))[0];
    if (!ring) continue;
    out.buildings.push({
      id: r.id,
      ring,
      base_m: num(r.id, "height.base_elevation_m"),
      eave_m: num(r.id, "height.eave_elevation_m"),
      top_m: num(r.id, "height.top_elevation_m"),
      outbuilding: values.get(r.id)?.["structure.kind"] === "outbuilding",
    });
  }
  for (const r of trees.filter(allowed)) {
    // A record joined to another is not drawn, unless a pack placed it by hand, as the release itself decides.
    if (r.suppressed_by && values.get(r.id)?.["thing.offset_m"] === undefined) continue;
    const g = JSON.parse(r.geom) as Geo;
    if (g.type !== "Point") continue;
    const [lon, lat] = g.coordinates as number[];
    out.trees.push({
      id: r.id,
      at: P.toLocal(lon!, lat!, 0).slice(0, 2) as Pt,
      height_m: num(r.id, "tree.height_m"),
      spread_m: num(r.id, "tree.crown_spread_m"),
      conifer: isConifer(values.get(r.id)?.["tree.habit"], values.get(r.id)?.["tree.species"], habitTable),
    });
  }
  for (const r of woods.filter(allowed)) {
    const rings = ringsOf(JSON.parse(r.geom)).map(local);
    const h = num(r.id, WOOD_HEIGHT_KEY);
    if (rings.length && h !== null) out.woods.push({ id: r.id, rings, mean_height_m: h });
  }
  for (const r of roads.filter(allowed)) {
    const g = JSON.parse(r.geom) as { type: string; coordinates?: unknown; geometries?: unknown[] };
    const lines =
      g.type === "LineString"
        ? [g.coordinates as number[][]]
        : g.type === "MultiLineString"
          ? (g.coordinates as number[][][])
          : [];
    out.roads.push({ id: r.id, lines: lines.map(local), width_m: num(r.id, "road.surface_width_m") ?? 7 });
  }
  return out;
}
