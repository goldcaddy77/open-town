// Which pieces of ground to draw from where the walker stands: small square pieces near, big ones far,
// as a quadtree. Pure; `terrain.ts` turns the pieces into meshes. See docs/ground.md.
import type { Base, Pt } from "./ground";

export interface Leaf {
  /** South-west corner, metres. */
  min: Pt;
  /** Side, metres. */
  size: number;
  /** Cells along a side. */
  cells: number;
  /** How far a paving's outline may move in this piece, metres (0 near the walker): see `simplifyWithin` (by the piece's side). Zero for a piece no simplifying changes. */
  simplify?: number;
}

/** The smallest piece: 8 m across, drawn in 2 m cells. */
export const LEAF_MIN_M = 8;
/** A piece is split while it is wider than this times its distance from the walker. */
const SPLIT = 0.75;
/** The cell near the walker, metres. */
const LEAF_CELL_M = 2;
/** Cells along a piece's side where the land is not flat. */
const CELLS = 4;
/** A piece within this of a plane over its corners is flat, metres: a real scan is never flat to a centimetre, but its noise is a few. */
const FLAT_M = 0.04;
/** Out to this far from the walker a piece keeps `FLAT_M`; beyond it the allowance grows, metres. */
export const NEAR_M = 30;
/** How much more a piece may stray from a plane per metre past `NEAR_M`: far ground need not follow the noise. */
const FLAT_GROWTH = 0.003;
/** Farther than this a piece that is not flat is drawn in 2 cells, not 4, metres. */
const COARSE_M = 90;

/** How far a piece may stray from a plane and still be flat, at a distance from the walker, metres. */
export const flatWithin = (dist: number) => FLAT_M + FLAT_GROWTH * Math.max(0, dist - NEAR_M);

/** One pixel on a phone: the metres across it per metre of distance (a 60 degree view over 800 pixels). */
const PIXEL_PER_M = 0.0014;
/** How many pixels an outline may move, far off. */
const SIMPLIFY_PIXELS = 2;
/** How many times its nearest distance a piece typically reaches: the parent was split, so a piece lies up to about this far. */
const FAR_REACH = 2;
/** The smallest simplification, metres; each level is twice the last, so pieces share levels and their meshes are kept. */
const SIMPLIFY_MIN_M = 0.05;

/**
 * How far an outline may move in a piece of this side, metres: about two pixels on a phone at the distance a piece of that
 * side typically lies (`FAR_REACH` times the nearest it can be: a piece is not split once its side is within `SPLIT` of its distance), in steps. It depends on the side alone, so a piece keeps
 * its level for as long as it is drawn and walking never rebuilds it for the outline. Nothing for a piece too small to
 * reach one step, and none within `NEAR_M`, so up close the outline is the whole one.
 */
export function simplifyWithin(size: number): number {
  if (size / SPLIT <= NEAR_M) return 0;
  const px = ((SIMPLIFY_PIXELS * PIXEL_PER_M * size) / SPLIT) * FAR_REACH;
  if (px < SIMPLIFY_MIN_M) return 0;
  return SIMPLIFY_MIN_M * 2 ** Math.floor(Math.log2(px / SIMPLIFY_MIN_M));
}

const near = (a: Pt, min: Pt, size: number) =>
  Math.hypot(
    Math.max(min[0] - a[0], 0, a[0] - (min[0] + size)),
    Math.max(min[1] - a[1], 0, a[1] - (min[1] + size)),
  );

/**
 * Whether the land over a square is a plane (to `tol`), tested on a lattice at most 2 m apart for a piece up to 16 m
 * across (the scan's own lattice is about that), and on 4 by 4 cells beyond.
 */
export function isFlat(base: Base, min: Pt, size: number, tol = FLAT_M): boolean {
  const n = size <= 16 ? Math.max(4, Math.round(size / 2)) : 4;
  const h = (a: number, b: number) => base(min[0] + (size * a) / n, min[1] + (size * b) / n);
  const [c00, c10, c01, c11] = [h(0, 0), h(n, 0), h(0, n), h(n, n)];
  // The piece as it is drawn when flat: two triangles split corner to corner (as `Ground.mesh` splits a cell).
  for (let a = 0; a <= n; a++)
    for (let b = 0; b <= n; b++) {
      const [u, v] = [a / n, b / n];
      const plane =
        u >= v ? c00 + u * (c10 - c00) + v * (c11 - c10) : c00 + u * (c11 - c01) + v * (c01 - c00);
      if (Math.abs(h(a, b) - plane) > tol) return false;
    }
  return true;
}

/** The smallest cell a far piece is given for a bank beside a road, metres. */
const FINEST_FAR_M = 8;
/** Only a piece this wide or less (drawn up to about 170 m off) gets finer cells for a bank: a wider one is too far to show it, and would cost a cell every 8 m over hundreds. */
const BANK_LEAF_M = 64;
/** The most a far piece with a road in it may stray from the land, metres: more, and its grass stands in front of the road. */
const FAR_STRAY_M = 0.4;

/** Whether cells of `size / cells` miss the land by more than `tol` at the middle of a cell or of its sides. */
export function strays(base: Base, min: Pt, size: number, cells: number, tol = FAR_STRAY_M): boolean {
  const step = size / cells;
  const h: number[][] = [];
  for (let a = 0; a <= 2 * cells; a++) {
    h.push([]);
    for (let b = 0; b <= 2 * cells; b++) h[a]!.push(base(min[0] + (step * a) / 2, min[1] + (step * b) / 2));
  }
  for (let a = 0; a <= 2 * cells; a++)
    for (let b = 0; b <= 2 * cells; b++) {
      if (a % 2 === 0 && b % 2 === 0) continue;
      const [a0, b0] = [a - (a % 2), b - (b % 2)];
      // A cell is split from its south-west to its north-east corner, so its middle lies between those two.
      const drawn = (h[a0]![b0]! + h[a0 + (a % 2) * 2]![b0 + (b % 2) * 2]!) / 2;
      if (Math.abs(h[a]![b]! - drawn) > tol) return true;
    }
  return false;
}

/**
 * The pieces covering `[min, max]` as seen from `at`. `flat` says whether a piece needs no cells (it is a
 * plane and nothing is cut into it), so flat land costs two triangles a piece.
 */
export function selectLeaves(
  min: Pt,
  max: Pt,
  at: Pt,
  flat: (min: Pt, size: number, dist: number) => boolean = () => false,
  /** Whether simplifying an outline can change a piece at that level (it holds a curved or small paving). Default: always. */
  changes: (min: Pt, size: number, simplify: number) => boolean = () => true,
  /** Whether a road, cut or lot is cut into a piece: such a piece is never drawn in the coarse 2 cells, so a road down a bank is not sliced by a far cell's chord. */
  shaped: (min: Pt, size: number) => boolean = () => false,
  /** Whether that many cells miss the land under such a piece by too much (a bank): it then gets more. */
  rough: (min: Pt, size: number, cells: number) => boolean = () => false,
): Leaf[] {
  let root = LEAF_MIN_M;
  while (root < Math.max(max[0] - min[0], max[1] - min[1])) root *= 2;
  const out: Leaf[] = [];
  const walk = (m: Pt, size: number) => {
    if (m[0] >= max[0] || m[1] >= max[1] || m[0] + size <= min[0] || m[1] + size <= min[1]) return;
    if (size > LEAF_MIN_M && size > SPLIT * Math.max(near(at, m, size), 1)) {
      const h = size / 2;
      for (const [a, b] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const)
        walk([m[0] + a * h, m[1] + b * h], h);
      return;
    }
    const dist = near(at, m, size);
    // Near the walker a piece that is not flat has a cell every 2 m (the scan's own lattice), so what stands on it is true to its noise.
    const cut = dist > NEAR_M && shaped(m, size);
    let cells = flat(m, size, dist)
      ? 1
      : dist <= NEAR_M
        ? Math.max(CELLS, size / LEAF_CELL_M)
        : dist > COARSE_M && !cut
          ? 2
          : CELLS;
    while (cut && size <= BANK_LEAF_M && cells > 1 && size / cells > FINEST_FAR_M && rough(m, size, cells))
      cells *= 2;
    // Only a piece with an outline that simplifying changes carries a level: any other is the same mesh at every
    // distance, so walking does not rebuild it for the outline alone.
    const tol = simplifyWithin(size);
    const simplify = tol > 0 && changes(m, size, tol) ? tol : 0;
    out.push({ min: m, size, cells, simplify });
  };
  walk(min, root);
  return out;
}

/**
 * Extra nodes along each side of a piece: the coordinates (east for the south and north sides, north for the
 * east and west) of the nodes of the pieces across that side which fall strictly between this piece's own.
 * A side with no neighbour (the town's outer edge) is left out; one whose neighbour has no extra node is `[]`.
 */
export interface SideNodes {
  s?: number[];
  e?: number[];
  n?: number[];
  w?: number[];
}

const EPS = 1e-6;
const key = (v: number) => Math.round(v * 1e6);

/** A piece's nodes along one side starting at `from`: multiples of its step. */
const nodesAlong = (from: number, l: Leaf) =>
  Array.from({ length: l.cells + 1 }, (_, k) => from + (l.size * k) / l.cells);

/**
 * For each piece, the extra nodes on each side that the pieces across it have, so both sides of a seam hold
 * the same vertices. The real step (`size / cells`) decides, so a flat piece with one cell can be the coarse
 * side, and one big piece can have neighbours of several steps along one side.
 */
export function sharedNodes(leaves: readonly Leaf[]): SideNodes[] {
  // Pieces by the line their south, north, west and east sides lie on.
  const index = (line: (l: Leaf) => number) => {
    const m = new Map<number, number[]>();
    leaves.forEach((l, i) => {
      const k = key(line(l));
      const a = m.get(k);
      if (a) a.push(i);
      else m.set(k, [i]);
    });
    return m;
  };
  const bySouth = index((l) => l.min[1]);
  const byNorth = index((l) => l.min[1] + l.size);
  const byWest = index((l) => l.min[0]);
  const byEast = index((l) => l.min[0] + l.size);
  /** The pieces on a line, looking in the neighbouring buckets too: a 1 ULP difference can cross a rounding boundary. */
  const onLine = (m: Map<number, number[]>, line: number) =>
    [key(line) - 1, key(line), key(line) + 1].flatMap((k) => m.get(k) ?? []);
  const side = (
    l: Leaf,
    axis: 0 | 1,
    across: number[] | undefined,
    line: number,
    lineOf: (o: Leaf) => number,
  ) => {
    across = (across ?? []).filter((j) => Math.abs(lineOf(leaves[j]!) - line) < EPS);
    return sideNodes(l, axis, across);
  };
  const sideNodes = (l: Leaf, axis: 0 | 1, across: number[] | undefined): number[] | undefined => {
    const lo = l.min[axis];
    const hi = lo + l.size;
    const touching = (across ?? [])
      .map((j) => leaves[j]!)
      .filter((o) => o.min[axis] < hi - EPS && o.min[axis] + o.size > lo + EPS);
    if (!touching.length) return undefined;
    const own = nodesAlong(lo, l);
    const extra: number[] = [];
    for (const o of touching)
      for (const v of nodesAlong(o.min[axis], o)) {
        if (v <= lo + EPS || v >= hi - EPS) continue;
        if (own.some((w) => Math.abs(w - v) < EPS) || extra.some((w) => Math.abs(w - v) < EPS)) continue;
        extra.push(v);
      }
    return extra.sort((a, b) => a - b);
  };
  return leaves.map((l) => {
    const out: SideNodes = {};
    const top = l.min[1] + l.size;
    const right = l.min[0] + l.size;
    const south = side(l, 0, onLine(byNorth, l.min[1]), l.min[1], (o) => o.min[1] + o.size);
    const north = side(l, 0, onLine(bySouth, top), top, (o) => o.min[1]);
    const west = side(l, 1, onLine(byEast, l.min[0]), l.min[0], (o) => o.min[0] + o.size);
    const east = side(l, 1, onLine(byWest, right), right, (o) => o.min[0]);
    if (south) out.s = south;
    if (north) out.n = north;
    if (west) out.w = west;
    if (east) out.e = east;
    return out;
  });
}

/** Triangles one piece draws with no cut in it: every extra node on a side adds one. */
export const leafTriangles = (l: Leaf, extra?: SideNodes) =>
  2 * l.cells * l.cells +
  (extra
    ? (extra.s?.length ?? 0) + (extra.n?.length ?? 0) + (extra.e?.length ?? 0) + (extra.w?.length ?? 0)
    : 0);

/** A name for a piece and its extra nodes: the same piece beside a different neighbour is a different mesh. */
export const leafKey = (l: Leaf, extra: SideNodes) =>
  `${l.min[0]},${l.min[1]},${l.size},${l.cells},${l.simplify ?? 0}|${(["s", "e", "n", "w"] as const).map((k) => extra[k]?.map((v) => v.toFixed(6)).join(",") ?? "-").join("|")}`;
