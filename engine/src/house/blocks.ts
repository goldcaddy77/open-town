// A house as a few overlapping blocks (`form.blocks`): each block is a whole small building with its own walls,
// height and roof, drawn by `buildingSolid`; where two overlap the taller one hides the other. This file reads and
// refuses blocks, merges their solids without the triangles another block hides, and gives the roof height at a
// point as the tallest block there. Pure: no scene, no database.
import { BLOCK_ROOFS, type BlockRoof } from "@opentown/contracts";
import { toMetres } from "../adapters/frame";
import { buildingSolid, type Solid } from "../recipes/building-form";
import type { V2 } from "./frame";
import { type RoofModel, roofModel } from "./roof";

/** A block in local metres (east, north), after refusals and snapping. */
export interface LocalBlock {
  ring: V2[];
  eave_m: number;
  top_m: number;
  roof: BlockRoof;
  ridge_bearing_deg: number | null;
}

export interface BlockIssue {
  code: string;
  id: string;
  message: string;
}

/** A block may stand this far outside the building's outline, metres. */
export const OUTSIDE_M = 0.3;
/** A block's edge this close to a wall of the outline is moved onto that wall, metres. */
export const SNAP_M = 0.1;
/** Two surfaces this close are the same surface, metres. */
const EPS_M = 0.02;

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function area(ring: readonly V2[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [p, q] = [ring[i]!, ring[(i + 1) % ring.length]!];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/** The nearest point on a segment to a point, and how far it is. */
function onSegment(p: V2, a: V2, b: V2): { at: V2; d: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  const at: V2 = [a[0] + dx * t, a[1] + dy * t];
  return { at, d: Math.hypot(p[0] - at[0], p[1] - at[1]) };
}

/** The nearest point of a ring's edges to a point, and how far it is. */
function nearestEdge(ring: readonly V2[], p: V2): { at: V2; d: number } {
  let best = { at: ring[0]!, d: Infinity };
  for (let i = 0; i < ring.length; i++) {
    const hit = onSegment(p, ring[i]!, ring[(i + 1) % ring.length]!);
    if (hit.d < best.d) best = hit;
  }
  return best;
}

/** Strictly inside by the even-odd rule; a point on an edge may go either way, so callers pair this with `nearestEdge`. */
function within(ring: readonly V2[], p: V2): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/** How far outside a ring a point is: 0 inside or on it. */
const outsideBy = (ring: readonly V2[], p: V2): number => (within(ring, p) ? 0 : nearestEdge(ring, p).d);

/** Whether two segments cross at a point inside both (shared ends do not count). */
function crosses(a: V2, b: V2, c: V2, d: V2): boolean {
  const side = (p: V2, q: V2, r: V2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const [d1, d2, d3, d4] = [side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d)];
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** The infinite line through a wall edge: a point on it and its unit direction. Null for a zero-length edge. */
function lineOf(a: V2, b: V2): { a: V2; dir: V2 } | null {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return len === 0 ? null : { a, dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] };
}

/** How far a point stands from a line, and how far along it (from the line's point). */
const alongLine = (l: { a: V2; dir: V2 }, p: V2): { off: number; t: number } => {
  const [dx, dy] = [p[0] - l.a[0], p[1] - l.a[1]];
  return { off: dx * -l.dir[1] + dy * l.dir[0], t: dx * l.dir[0] + dy * l.dir[1] };
};

/**
 * The ring with every edge that runs along a wall of `walls` (both ends within `SNAP_M` of the wall's line, the edge and
 * the wall overlapping) moved onto that wall's line; a corner between two moved edges goes to where their lines meet.
 * A vertex that no edge moved but that is within `SNAP_M` of a wall goes to the nearest point on it.
 */
function snapToWalls(ring: readonly V2[], walls: readonly V2[]): V2[] {
  const n = ring.length;
  // The wall line each edge (i to i + 1) lies along, when it lies along one.
  const along = ring.map((p, i) => {
    const q = ring[(i + 1) % n]!;
    let best: { a: V2; dir: V2 } | null = null;
    let bestOff = Infinity;
    for (let k = 0; k < walls.length; k++) {
      const [a, b] = [walls[k]!, walls[(k + 1) % walls.length]!];
      const line = lineOf(a, b);
      if (!line) continue;
      const [pa, qa] = [alongLine(line, p), alongLine(line, q)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const overlap = Math.min(len, Math.max(pa.t, qa.t)) - Math.max(0, Math.min(pa.t, qa.t));
      const off = Math.max(Math.abs(pa.off), Math.abs(qa.off));
      if (off <= SNAP_M && overlap > EPS_M && off < bestOff) {
        best = line;
        bestOff = off;
      }
    }
    return best;
  });
  return ring.map((p, i): V2 => {
    const [before, after] = [along[(i + n - 1) % n]!, along[i]!];
    const lines = [before, after].filter((l): l is { a: V2; dir: V2 } => l !== null);
    if (lines.length === 2) {
      const [l1, l2] = [lines[0]!, lines[1]!];
      const det = l1.dir[0] * l2.dir[1] - l1.dir[1] * l2.dir[0];
      if (Math.abs(det) > 1e-6) {
        const t = ((l2.a[0] - l1.a[0]) * l2.dir[1] - (l2.a[1] - l1.a[1]) * l2.dir[0]) / det;
        const hit: V2 = [l1.a[0] + l1.dir[0] * t, l1.a[1] + l1.dir[1] * t];
        if (Math.hypot(hit[0] - p[0], hit[1] - p[1]) <= 2 * SNAP_M) return hit;
      }
    }
    if (lines.length) {
      const l = lines[0]!;
      const { t } = alongLine(l, p);
      return [l.a[0] + l.dir[0] * t, l.a[1] + l.dir[1] * t];
    }
    const hit = nearestEdge(walls, p);
    return hit.d <= SNAP_M ? hit.at : p;
  });
}

/** A ring that crosses itself. */
function tangled(ring: readonly V2[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!)) return true;
    }
  return false;
}

/**
 * The blocks of a `form.blocks` value, in local metres. A block outside the outline by more than `OUTSIDE_M`, with a
 * top under its eave, or with a broken ring (too few points, no area, crossing itself, not a coordinate) is dropped
 * and listed. An edge within `SNAP_M` of an outline wall is moved onto that wall, so a block's wall and the outline's wall are
 * one wall and no window on the outline's wall is buried. `outline` is where the building's town outline is checked
 * against; `walls` is the outline its walls stand on (the town's, less the porch notches), where vertices snap to.
 */
export function readBlocks(
  raw: unknown,
  toLocal: (lon: number, lat: number) => V2,
  outline: readonly V2[],
  walls: readonly V2[] = outline,
): { blocks: LocalBlock[]; issues: BlockIssue[] } {
  const blocks: LocalBlock[] = [];
  const issues: BlockIssue[] = [];
  const list = Array.isArray(raw) ? raw : [];
  for (const [i, entry] of list.entries()) {
    const id = `block ${i}`;
    const drop = (code: string, why: string): void => {
      issues.push({ code, id, message: `${id} ${why}` });
    };
    const b = entry as Record<string, unknown> | null;
    if (!b || typeof b !== "object") {
      drop("block_invalid", "is not a block");
      continue;
    }
    const pts = Array.isArray(b.ring) ? (b.ring as unknown[]) : [];
    const ring: V2[] = [];
    const isPoint = (q: unknown): q is [number, number] =>
      Array.isArray(q) && finite(q[0]) && finite(q[1]) && Math.abs(q[0]) <= 180 && Math.abs(q[1]) <= 90;
    if (!pts.every(isPoint)) {
      drop("block_ring", "has a point that is not a longitude and latitude");
      continue;
    }
    for (const q of pts) ring.push(toLocal(q[0], q[1]));
    if (ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]) ring.pop();
    if (ring.length < 3 || area(ring) < 0.01 || tangled(ring)) {
      drop("block_ring", "has a ring that is not a simple shape");
      continue;
    }
    if (!finite(b.eave_m) || !finite(b.top_m) || b.eave_m <= 0) {
      drop("block_height", "has no height");
      continue;
    }
    if (b.top_m < b.eave_m) {
      drop("block_top_under_eave", "has a top under its eave");
      continue;
    }
    if (!BLOCK_ROOFS.includes(b.roof as BlockRoof)) {
      drop("block_roof", "has a roof that is not drawn");
      continue;
    }
    const ridge = b.ridge_bearing_deg;
    if (ridge !== null && ridge !== undefined && !finite(ridge)) {
      drop("block_ridge", "has no ridge bearing");
      continue;
    }
    const far = ring.some(
      (p, k) =>
        outsideBy(outline, p) > OUTSIDE_M ||
        outsideBy(outline, mid(p, ring[(k + 1) % ring.length]!)) > OUTSIDE_M,
    );
    if (far) {
      drop("block_outside", `stands more than ${OUTSIDE_M} m outside the outline`);
      continue;
    }
    const snapped = snapToWalls(ring, walls);
    if (area(snapped) < 0.01 || tangled(snapped)) {
      drop("block_ring", "has a ring that is not a simple shape");
      continue;
    }
    blocks.push({
      ring: snapped,
      eave_m: b.eave_m,
      top_m: b.top_m,
      roof: b.roof as BlockRoof,
      ridge_bearing_deg: finite(ridge) ? ridge : null,
    });
  }
  return { blocks, issues };
}

const mid = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** The largest block by footprint: the one whose eave gets the shaded band, and whose roof stands for the house. */
export function largestBlock(blocks: readonly LocalBlock[]): LocalBlock {
  return blocks.reduce((best, b) => (area(b.ring) > area(best.ring) ? b : best));
}

/** One block built: its solid, and its roof as a height function (flat when a pitched roof fell back to a box). */
interface Built {
  block: LocalBlock;
  solid: Solid;
  roof: RoofModel;
}

function buildBlock(block: LocalBlock): Built {
  const solid = buildingSolid(block);
  const form = solid.fellBack ? "flat" : block.roof;
  return {
    block,
    solid,
    roof: roofModel(block.ring, form, block.eave_m, block.top_m, block.ridge_bearing_deg),
  };
}

/** Whether a point is in the block's ground plan or within `EPS_M` of its edge. */
const covers = (b: LocalBlock, p: V2): boolean => within(b.ring, p) || nearestEdge(b.ring, p).d <= EPS_M;

/**
 * Where a point (metres, `z` up) stands against a block's volume: 2 well inside, 1 on its surface (a wall, or the roof,
 * within `EPS_M`), 0 outside. The ground under a block is not a surface: nothing is drawn there.
 */
function against(b: Built, x: number, y: number, z: number): 0 | 1 | 2 {
  const p: V2 = [x, y];
  const edge = nearestEdge(b.block.ring, p).d;
  const inside = within(b.block.ring, p);
  if (!inside && edge > EPS_M) return 0;
  const top = b.roof.height(p);
  if (z > top + EPS_M) return 0;
  return inside && edge > EPS_M && z < top - EPS_M ? 2 : 1;
}

/**
 * Where a point stands against a block, as `against` says (2 well inside, 1 on its surface, 0 outside), with the block
 * built once. Exported so a test can hold the culling to it.
 */
export function blockProbe(block: LocalBlock): (x: number, y: number, z: number) => 0 | 1 | 2 {
  const built = buildBlock(block);
  return (x, y, z) => against(built, x, y, z);
}

/** Whether a block's volume holds the point strictly inside it. */
export function insideBlock(block: LocalBlock, x: number, y: number, z: number): boolean {
  return blockProbe(block)(x, y, z) === 2;
}

/** A block hides another where it is taller, and where they are as tall the earlier one. */
const hides = (a: number, b: number, tops: readonly number[]): boolean =>
  tops[a]! > tops[b]! + 1e-9 || (Math.abs(tops[a]! - tops[b]!) <= 1e-9 && a < b);

export interface BlocksSolid {
  solid: Solid;
  /** Triangles each block would draw alone, then the number actually kept in the merged solid. */
  alone: number;
  kept: number;
}

/**
 * The blocks as one solid, in engine units. A triangle that lies wholly inside another block is left out; one that
 * lies on another block's surface (two walls on the outline, a roof on a roof) is left out when the other block
 * hides it, so no two surfaces share a place and none flickers.
 */
export function blocksSolid(blocks: readonly LocalBlock[]): BlocksSolid {
  const built = blocks.map(buildBlock);
  const tops = blocks.map((b) => b.top_m);
  const vertices: number[] = [];
  const index: number[] = [];
  let alone = 0;
  built.forEach((a, ai) => {
    const v = a.solid.vertices;
    for (let t = 0; t < a.solid.index.length; t += 3) {
      alone++;
      const pts = [0, 1, 2].map((k) => {
        const o = a.solid.index[t + k]! * 3;
        return [v[o]!, v[o + 1]!, v[o + 2]!] as const;
      });
      const m = pts.map(([x, y, z]) => [toMetres(x), toMetres(y), toMetres(z)] as const);
      const centre = [0, 1, 2].map((k) => (m[0]![k]! + m[1]![k]! + m[2]![k]!) / 3);
      const hidden = built.some((b, bi) => {
        if (bi === ai) return false;
        const at = [
          ...m.map(([x, y, z]) => against(b, x, y, z)),
          against(b, centre[0]!, centre[1]!, centre[2]!),
        ];
        if (at.some((s) => s === 0)) return false;
        // The centre strictly inside, no corner outside: the triangle lies in the block, though its corners sit on its walls.
        return at[3] === 2 || hides(bi, ai, tops);
      });
      if (hidden) continue;
      const base = vertices.length / 3;
      for (const [x, y, z] of pts) vertices.push(x, y, z);
      index.push(base, base + 1, base + 2);
    }
  });
  return { solid: { vertices, index, floor: 0 }, alone, kept: index.length / 3 };
}

/** The roof of a house with blocks, as one height function: the tallest block over each point. */
export function blocksRoof(blocks: readonly LocalBlock[]): RoofModel {
  const built = blocks.map(buildBlock);
  const dist = (b: Built, p: V2) => (within(b.block.ring, p) ? 0 : nearestEdge(b.block.ring, p).d);
  /** The block that has the say at a point: the tallest roof over it, else the nearest block. */
  const at = (p: V2): Built => {
    const over = built.filter((b) => covers(b.block, p));
    if (over.length) return over.reduce((m, b) => (b.roof.height(p) > m.roof.height(p) ? b : m));
    return built.reduce((m, b) => (dist(b, p) < dist(m, p) ? b : m));
  };
  const main = built.reduce((m, b) => (b.block.top_m > m.block.top_m ? b : m));
  const centre = (poly: readonly V2[]): V2 => [
    poly.reduce((s, q) => s + q[0], 0) / poly.length,
    poly.reduce((s, q) => s + q[1], 0) / poly.length,
  ];
  return {
    form: main.roof.form,
    eave_m: main.roof.eave_m,
    top_m: Math.max(...built.map((b) => b.roof.top_m)),
    pitched: built.some((b) => b.roof.pitched),
    height: (p) => at(p).roof.height(p),
    clip: (poly) => at(centre(poly)).roof.clip(poly),
    breaks: (p, q) => at(mid(p, q)).roof.breaks(p, q),
  };
}

/** The eave of the wall that stands behind a point of the outline's wall: the tallest eave among blocks holding it. */
export function eaveBehind(blocks: readonly LocalBlock[], p: V2): number | null {
  const over = blocks.filter((b) => covers(b, p));
  return over.length ? Math.max(...over.map((b) => b.eave_m)) : null;
}
