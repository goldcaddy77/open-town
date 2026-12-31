// Where a road's pavement really is, and what stands on it. Pure helpers over local metres (east, north).
//
// A recorded road line is a route, not the middle of the pavement. The drawn place comes, in order, from
// a recorded pavement outline, a recorded pair of pavement edges, or the middle of the land between the
// property lines (estimated); else it stays where the line was recorded. The shift is smooth along the
// road, limited, and zero where roads meet, so a corner, a side street or a missing parcel never throws
// the road sideways. The recorded line itself is never touched: the caller keeps it.
import { TREE_EXCLUSION_M } from "../conflation/algorithm";
import { nearOnLine } from "./entrances";

type Pt = [number, number];

/** Where along a road the drawn place is sampled, metres. */
export const PLACE_STEP_M = 5;
/** How far from the line the property lines or pavement edges are looked for on each side. */
export const PLACE_RAY_M = 30;
/** The farthest the drawn pavement may lie from the recorded line. */
export const MAX_SHIFT_M = 3;
/** Over this distance from a junction or crossing the shift grows from nothing to what was measured. */
export const JOIN_TAPER_M = 15;
/** A measured stretch this far from a valid one counts for nothing: a missing parcel fades the shift out. */
export const FADE_M = 30;
/** Land wider than this between its two sides is not one street's land (a side street opens there). */
export const MAX_LAND_M = 30;
/** Land wider than this many road widths is not the street's own (a parking area, a yard): it says nothing of the pavement. */
export const MAX_LAND_WIDTHS = 2.5;
/** A road needs this share of its stations well measured before the land is trusted at all. */
export const MIN_GOOD_SHARE = 0.3;
/** A shift smaller than this leaves the line as it was recorded. */
export const MIN_SHIFT_M = 0.05;
/** How far a tree, pole or hydrant may be moved to clear the pavement; farther is left out. */
export const MAX_MOVE_M = 2;
/** Clear ground kept between the pavement's edge and a moved trunk, metres. */
export const CLEARANCE_M = 0.4;

/** Where the drawn place came from: a recorded pavement, an estimate from the property lines, or the line as recorded. */
export type PlaceSource = "outline" | "edges" | "land" | "line";

export interface PlaceInput {
  line: Pt[];
  /** Recorded pavement outlines (rings), when a pack has them. */
  outlines?: Pt[][];
  /** Recorded pavement edges (lines), when a pack has them. */
  edges?: Pt[][];
  /** Property lines (rings) of the parcels beside the road. */
  lots?: Pt[][];
  /** Road width, metres; land narrower than it cannot hold the pavement. */
  width_m: number;
  /** Where other roads meet or cross this one (see `junctionsOf`). */
  joins?: Pt[];
}

export interface PlacedRoad {
  line: Pt[];
  source: PlaceSource;
  /** The largest distance any vertex of the drawn line lies from the recorded one. */
  shift_m: number;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The part of a ring or line as segments; rings are closed. */
function segmentsOf(lines: readonly Pt[][], closeRings: boolean): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  for (const l of lines) {
    for (let i = 0; i + 1 < l.length; i++) out.push([l[i]!, l[i + 1]!]);
    if (closeRings && l.length > 2) {
      const a = l.at(-1)!;
      const b = l[0]!;
      if (a[0] !== b[0] || a[1] !== b[1]) out.push([a, b]);
    }
  }
  return out;
}

/** Distance along a ray from `o` in direction `d` to the nearest of the segments; null when none lies within `max`. */
function rayHit(o: Pt, d: Pt, segs: readonly [Pt, Pt][], max: number): number | null {
  let best: number | null = null;
  for (const [a, b] of segs) {
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ox = a[0] - o[0];
    const oy = a[1] - o[1];
    const t = (ox * ey - oy * ex) / den;
    const u = (ox * d[1] - oy * d[0]) / den;
    if (t >= 0 && t <= max && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
  }
  return best;
}

interface Station {
  /** Arc length from the line's start. */
  s: number;
  at: Pt;
  /** Unit left normal. */
  n: Pt;
}

/** Stations along a line every `step` metres, ends included. */
function stationsOf(line: Pt[], step: number): Station[] {
  const lens: number[] = [0];
  for (let i = 0; i + 1 < line.length; i++) lens.push(lens[i]! + dist(line[i]!, line[i + 1]!));
  const total = lens.at(-1)!;
  const count = Math.max(1, Math.ceil(total / step));
  const out: Station[] = [];
  let seg = 0;
  for (let k = 0; k <= count; k++) {
    const s = (total * k) / count;
    while (seg + 2 < line.length && lens[seg + 1]! < s) seg++;
    const a = line[seg]!;
    const b = line[seg + 1]!;
    const len = dist(a, b) || 1;
    const t = Math.max(0, Math.min(1, (s - lens[seg]!) / len));
    out.push({
      s,
      at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      n: [-(b[1] - a[1]) / len, (b[0] - a[0]) / len],
    });
  }
  return out;
}

/** The offset from the line to the middle of what lies between the two sides, left positive; null where either side is missing or the land is no street's. */
function middleAt(st: Station, segs: readonly [Pt, Pt][], width: number): number | null {
  const left = rayHit(st.at, st.n, segs, PLACE_RAY_M);
  const right = rayHit(st.at, [-st.n[0], -st.n[1]], segs, PLACE_RAY_M);
  if (left === null || right === null) return null;
  const land = left + right;
  if (land > MAX_LAND_M || land > width * MAX_LAND_WIDTHS || land < width * 0.9) return null;
  const off = (left - right) / 2;
  // An offset past the limit means the land is not the street's own: drop it, never cut it to the limit.
  return Math.abs(off) > MAX_SHIFT_M ? null : off;
}

/** True when the point lies inside the rings by the even-odd rule: a ring inside another is a hole. */
function insideRings(p: Pt, rings: readonly Pt[][]): boolean {
  let inside = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i]!;
      const b = r[j]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  return inside;
}

/**
 * A recorded pavement's own middle: the offset to halfway between its two sides. A station outside an
 * outline measures nothing, and a pair of sides too far apart or too close for this road's pavement is
 * some other pavement (a side street opening, a neighbouring road).
 */
function outlineMiddleAt(
  st: Station,
  segs: readonly [Pt, Pt][],
  width: number,
  rings?: readonly Pt[][],
): number | null {
  if (rings && !insideRings(st.at, rings)) return null;
  const left = rayHit(st.at, st.n, segs, PLACE_RAY_M);
  const right = rayHit(st.at, [-st.n[0], -st.n[1]], segs, PLACE_RAY_M);
  if (left === null || right === null) return null;
  const span = left + right;
  if (span > MAX_LAND_M || span < width * 0.5) return null;
  return (left - right) / 2;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Offsets by station: median of nearby measures, gaps bridged or faded, then smoothed and limited. */
function smoothOffsets(st: Station[], raw: (number | null)[]): number[] {
  const valid = raw.flatMap((v, i) => (v === null ? [] : [i]));
  if (!valid.length) return raw.map(() => 0);
  // Median of the measures within two stations, so one bad station (a corner, a driveway gap) is outvoted.
  const med = raw.map((v, i) => {
    if (v === null) return null;
    const near = valid.filter((j) => Math.abs(j - i) <= 2).map((j) => raw[j]!);
    return median(near);
  });
  const filled = st.map((p, i) => {
    if (med[i] !== null) return med[i]!;
    let prev = -1;
    let next = -1;
    for (let j = i - 1; j >= 0; j--)
      if (med[j] !== null) {
        prev = j;
        break;
      }
    for (let j = i + 1; j < st.length; j++)
      if (med[j] !== null) {
        next = j;
        break;
      }
    const fade = (j: number) => Math.max(0, 1 - Math.abs(st[j]!.s - p.s) / FADE_M);
    const a = prev >= 0 ? med[prev]! * fade(prev) : null;
    const b = next >= 0 ? med[next]! * fade(next) : null;
    if (a !== null && b !== null) {
      const da = p.s - st[prev]!.s;
      const db = st[next]!.s - p.s;
      return (a * db + b * da) / (da + db);
    }
    return a ?? b ?? 0;
  });
  // Two passes of a three-station average keep the shift smooth along the road.
  let cur = filled;
  for (let pass = 0; pass < 2; pass++)
    cur = cur.map((v, i) => ((cur[i - 1] ?? v) + v + (cur[i + 1] ?? v)) / 3);
  return cur.map((v) => Math.max(-MAX_SHIFT_M, Math.min(MAX_SHIFT_M, v)));
}

/** Arc length from the start of a line to the point on it nearest `p`. */
function arcOf(line: Pt[], p: Pt): number {
  let best = { d: Number.POSITIVE_INFINITY, s: 0 };
  let along = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const len = dist(a, b);
    const near = nearOnLine(p, [a, b]);
    if (near && near.d < best.d) best = { d: near.d, s: along + dist(a, near.pt) };
    along += len;
  }
  return best.s;
}

/** The line's own vertices with a vertex added at each of the given arc lengths, in order along the line. */
function densify(line: Pt[], arcs: readonly number[]): { p: Pt; s: number }[] {
  const out: { p: Pt; s: number }[] = [];
  let along = 0;
  const sorted = [...arcs].sort((x, y) => x - y).filter((x, i, all) => i === 0 || x - all[i - 1]! > 1e-6);
  let k = 0;
  for (let i = 0; i < line.length; i++) {
    const p = line[i]!;
    if (i > 0) {
      const a = line[i - 1]!;
      const len = dist(a, p);
      while (k < sorted.length && sorted[k]! < along + len - 1e-6) {
        const s = sorted[k++]!;
        if (s > along + 1e-6) {
          const t = (s - along) / len;
          out.push({ p: [a[0] + (p[0] - a[0]) * t, a[1] + (p[1] - a[1]) * t], s });
        }
      }
      along += len;
    }
    out.push({ p, s: along });
  }
  return out;
}

/** Weight 0 at a join growing to 1 at `JOIN_TAPER_M` from it. */
function joinWeight(p: Pt, joins: readonly Pt[]): number {
  let w = 1;
  for (const j of joins) w = Math.min(w, dist(p, j) / JOIN_TAPER_M);
  return Math.max(0, Math.min(1, w));
}

/**
 * The drawn place of a road. Tries each source in order and takes the first that measures anything;
 * `line` leaves it where it was recorded.
 */
export function placeRoad(input: PlaceInput): PlacedRoad {
  const { line, width_m } = input;
  const kept: PlacedRoad = { line, source: "line", shift_m: 0 };
  if (line.length < 2) return kept;
  const st = stationsOf(line, PLACE_STEP_M);
  const tries: { source: PlaceSource; measure: (s: Station) => number | null; minShare?: number }[] = [];
  if (input.outlines?.length) {
    const segs = segmentsOf(input.outlines, true);
    tries.push({ source: "outline", measure: (s) => outlineMiddleAt(s, segs, width_m, input.outlines) });
  }
  if (input.edges?.length) {
    const segs = segmentsOf(input.edges, false);
    tries.push({ source: "edges", measure: (s) => outlineMiddleAt(s, segs, width_m) });
  }
  if (input.lots?.length) {
    const segs = segmentsOf(input.lots, true);
    tries.push({ source: "land", measure: (s) => middleAt(s, segs, width_m), minShare: MIN_GOOD_SHARE });
  }
  for (const t of tries) {
    const raw = st.map(t.measure);
    const good = raw.filter((v) => v !== null).length;
    if (!good || good < (t.minShare ?? 0) * st.length) continue;
    const off = smoothOffsets(st, raw);
    const joins = input.joins ?? [];
    const at = (s: number) => {
      // Offset at an arc length: linear between stations.
      let k = 0;
      while (k + 2 < st.length && st[k + 1]!.s < s) k++;
      const a = st[k]!;
      const b = st[k + 1]!;
      const span = b.s - a.s || 1;
      const u = Math.max(0, Math.min(1, (s - a.s) / span));
      return off[k]! * (1 - u) + off[k + 1]! * u;
    };
    // The line's own vertices, plus a vertex at every station and at every join, so the shift has somewhere to land.
    const dense = densify(line, [...st.map((p) => p.s), ...joins.map((j) => arcOf(line, j))]);
    const out: Pt[] = [];
    let shift = 0;
    dense.forEach(({ p, s }, i) => {
      const a = dense[i - 1]?.p;
      const b = dense[i + 1]?.p;
      // The mean of the two segments' unit left normals: a bend keeps its shape.
      const unit = (u: Pt, v: Pt): Pt => {
        const l = dist(u, v) || 1;
        return [-(v[1] - u[1]) / l, (v[0] - u[0]) / l];
      };
      const n1 = a ? unit(a, p) : null;
      const n2 = b ? unit(p, b) : null;
      let mx = (n1?.[0] ?? 0) + (n2?.[0] ?? 0);
      let my = (n1?.[1] ?? 0) + (n2?.[1] ?? 0);
      const ml = Math.hypot(mx, my) || 1;
      mx /= ml;
      my /= ml;
      const o = at(s) * joinWeight(p, joins);
      const q: Pt = [p[0] + mx * o, p[1] + my * o];
      shift = Math.max(shift, dist(p, q));
      out.push(q);
    });
    if (shift < MIN_SHIFT_M) return { line, source: t.source, shift_m: 0 };
    return { line: out, source: t.source, shift_m: shift };
  }
  return kept;
}

function onSegment(p: Pt, a: Pt, b: Pt, tol: number): boolean {
  const l = nearOnLine(p, [a, b]);
  return l !== null && l.d <= tol;
}

function crossing(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** How close an end must lie to another road to count as meeting it. */
const MEET_M = 1;

/**
 * The points where other roads cross a line, touch it with an end, or where its own ends meet another road.
 * A road keeps no shift there, so roads that meet still meet after each is placed.
 */
export function junctionsOf(line: Pt[], others: readonly Pt[][]): Pt[] {
  const out: Pt[] = [];
  if (line.length < 2) return out;
  for (const o of others) {
    if (o === line || o.length < 2) continue;
    for (let i = 0; i + 1 < o.length; i++)
      for (let j = 0; j + 1 < line.length; j++) {
        const x = crossing(o[i]!, o[i + 1]!, line[j]!, line[j + 1]!);
        if (x) out.push(x);
      }
    // The other road's ends on this line, and this line's ends on the other road.
    for (const e of [o[0], o.at(-1)] as Pt[])
      for (let j = 0; j + 1 < line.length; j++) if (onSegment(e, line[j]!, line[j + 1]!, MEET_M)) out.push(e);
    for (const e of [line[0], line.at(-1)] as Pt[])
      for (let i = 0; i + 1 < o.length; i++) if (onSegment(e, o[i]!, o[i + 1]!, MEET_M)) out.push(e);
  }
  return out;
}

/**
 * A road as the things on it see it: the drawn line, the width of its pavement, and what lies beside the curb.
 * Sides are the line's own: left is left of its digitized direction. A sidewalk starts `CURB_M` past the pavement
 * (the curb) and `strip_*_m` farther when a strip of ground lies between curb and walk.
 */
export interface Pavement {
  line: Pt[];
  width_m: number;
  walk_left_m?: number;
  walk_right_m?: number;
  strip_left_m?: number;
  strip_right_m?: number;
}

export type Clearing =
  | { status: "clear" }
  | { status: "moved"; to: Pt; by_m: number }
  | { status: "left_out"; by_m: number };

/** The curb between the pavement and what lies beside it, metres. */
export const CURB_M = 0.15;
/** Clear ground a trunk keeps from the edge of a sidewalk, metres. */
export const WALK_CLEARANCE_M = 0.3;

/** True when the point lies on any pavement: nearer a line than half its width. */
export function onPavement(p: Pt, roads: readonly Pavement[]): boolean {
  return roads.some((r) => {
    const n = nearOnLine(p, r.line);
    return n !== null && n.d < r.width_m / 2;
  });
}

/** Which side of its line a point is on: 1 left, -1 right; a point on the line goes left. */
function sideOf(p: Pt, near: NonNullable<ReturnType<typeof nearOnLine>>): 1 | -1 {
  return near.tangent[0] * (p[1] - near.pt[1]) - near.tangent[1] * (p[0] - near.pt[0]) >= 0 ? 1 : -1;
}

/** True when the point lies beyond an open end of the line, where no sidewalk runs. */
function pastEnd(p: Pt, near: NonNullable<ReturnType<typeof nearOnLine>>, line: Pt[]): boolean {
  const along = (p[0] - near.pt[0]) * near.tangent[0] + (p[1] - near.pt[1]) * near.tangent[1];
  const first = line[0]!;
  const last = line[line.length - 1]!;
  const at = (v: Pt) => Math.hypot(near.pt[0] - v[0], near.pt[1] - v[1]) < 1e-9;
  return (at(first) && along < -1e-6) || (at(last) && along > 1e-6);
}

/** Where a road's sidewalk lies on a side, as distances from the line: its inner and outer edge; null with no sidewalk. */
function walkBand(road: Pavement, side: 1 | -1): { inner: number; outer: number } | null {
  const w = (side === 1 ? road.walk_left_m : road.walk_right_m) ?? 0;
  if (!(w > 0)) return null;
  const strip = Math.max(0, (side === 1 ? road.strip_left_m : road.strip_right_m) ?? 0);
  const inner = road.width_m / 2 + CURB_M + strip;
  return { inner, outer: inner + w };
}

/** True when the point lies on the sidewalk of any road (and not on its pavement). */
export function onSidewalk(p: Pt, roads: readonly Pavement[]): boolean {
  if (onPavement(p, roads)) return false;
  return roads.some((r) => {
    const n = nearOnLine(p, r.line);
    const band = n && walkBand(r, sideOf(p, n));
    return !!n && !!band && n.d >= band.inner && n.d <= band.outer && !pastEnd(p, n, r.line);
  });
}

/**
 * What a tree, pole or hydrant does about the pavement and the sidewalk: nothing when it stands clear; else a
 * move by the shortest way to the strip between curb and sidewalk when there is one wide enough, otherwise to the
 * lawn side of the sidewalk (marked estimated by the caller; the recorded point is kept there) when that is no
 * more than `MAX_MOVE_M` away, and otherwise it is left out. A trunk keeps `CLEARANCE_M` off the pavement and
 * `WALK_CLEARANCE_M` off the sidewalk's edge.
 */
export function clearPavement(
  p: Pt,
  roads: readonly Pavement[],
  opts: { clearance_m?: number; max_move_m?: number; free?: (to: Pt) => boolean } = {},
): Clearing {
  const clearance = opts.clearance_m ?? CLEARANCE_M;
  const maxMove = opts.max_move_m ?? MAX_MOVE_M;
  type Hit = {
    road: Pavement;
    near: NonNullable<ReturnType<typeof nearOnLine>>;
    side: 1 | -1;
    depth: number;
  };
  let best: Hit | null = null;
  for (const road of roads) {
    const near = nearOnLine(p, road.line);
    if (!near) continue;
    const side = sideOf(p, near);
    const band = walkBand(road, side);
    // How far in: past the pavement's edge, or past a sidewalk's near edge (the pavement counts deeper).
    let depth = road.width_m / 2 - near.d;
    if (depth <= 0 && band && near.d >= band.inner && near.d <= band.outer && !pastEnd(p, near, road.line))
      depth = 1e-6;
    if (depth > 0 && (!best || depth > best.depth)) best = { road, near, side, depth };
  }
  if (!best) return { status: "clear" };
  const { road, near, side } = best;
  const half = road.width_m / 2;
  const band = walkBand(road, side);
  // The places to stand, as distances from the line.
  const options: number[] = [];
  if (!band) options.push(half + clearance);
  else {
    // A strip holds a trunk when it leaves room for both clearances.
    const lo = half + clearance;
    const hi = band.inner - WALK_CLEARANCE_M;
    if (hi >= lo) options.push(Math.max(lo, Math.min(hi, near.d)));
    options.push(band.outer + WALK_CLEARANCE_M);
  }
  const at = (off: number): Pt => [
    near.pt[0] + -near.tangent[1] * side * off,
    near.pt[1] + near.tangent[0] * side * off,
  ];
  const tries = options.map((o) => at(o)).sort((a, b) => dist(p, a) - dist(p, b));
  // Another road's pavement or sidewalk under a spot (a junction) leaves nowhere to stand there: take the next.
  for (const to of tries) {
    const by = dist(p, to);
    if (by <= maxMove && !onPavement(to, roads) && !onSidewalk(to, roads) && (opts.free?.(to) ?? true))
      return { status: "moved", to, by_m: by };
  }
  return { status: "left_out", by_m: dist(p, tries[0]!) };
}

/** Whether a layer draws trees, poles or hydrants: the things that must not stand on the pavement. */
export function isStreetThing(render: { recipe?: unknown; model?: unknown } | null | undefined): boolean {
  if (!render) return false;
  if (render.recipe === "tree" || render.recipe === "pole") return true;
  return render.recipe === "prop" && /^kit:(light-)?pole$|^kit:hydrant$/.test(String(render.model));
}

/** One road of the town: its recorded lines and the width of its pavement. */
export interface TownRoad {
  id: string;
  lines: Pt[][];
  width_m: number;
  /** Sidewalk widths on each side of the line, and any strip of ground between curb and sidewalk, metres. */
  walk_left_m?: number | null;
  walk_right_m?: number | null;
  strip_left_m?: number | null;
  strip_right_m?: number | null;
}

export interface TownPlaceInput {
  roads: TownRoad[];
  /** Property lines (rings) of the parcels. */
  lots?: Pt[][];
  /** Recorded pavement outlines (rings) and edges (lines), when a pack has them. */
  outlines?: Pt[][];
  edges?: Pt[][];
  /**
   * Trees, poles and hydrants, by id. Things of one `group` (the trees) never end within `TREE_EXCLUSION_M` of
   * each other; `facts` ranks them (more facts first, then the lower id) as the overlap rule does.
   */
  things?: { id: string; at: Pt; group?: string; facts?: number }[];
  /** Drawn things of a group that this pass never moves (placed by hand): the others keep their distance from them. */
  fixed?: { group: string; at: Pt }[];
}

export interface TownPlaced {
  /** Each road that was drawn somewhere other than its recorded line. */
  roads: Map<string, { lines: Pt[][]; source: PlaceSource; shift_m: number }>;
  /** Each thing that was not already clear of the pavement. */
  things: Map<string, Exclude<Clearing, { status: "clear" }>>;
}

function boxOf(pts: readonly Pt[], pad = 0): [number, number, number, number] {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
const meets = (a: [number, number, number, number], b: [number, number, number, number]) =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/**
 * Place every road of a town, then see what stands on the pavements as drawn: a tree, pole or hydrant
 * on one is moved beside the curb, or left out when that is too far. Pure; a town's worth of boxes is
 * looked up by scanning, which a town's roads and parcels keep affordable.
 */
export function placeTown(input: TownPlaceInput): TownPlaced {
  const near = <T>(
    items: { box: [number, number, number, number]; v: T }[],
    b: [number, number, number, number],
  ) => items.filter((i) => meets(i.box, b)).map((i) => i.v);
  const lines = input.roads.flatMap((r) => r.lines.map((l) => ({ box: boxOf(l, 2), v: l })));
  const lots = (input.lots ?? []).map((l) => ({ box: boxOf(l), v: l }));
  const outlines = (input.outlines ?? []).map((l) => ({ box: boxOf(l), v: l }));
  const edges = (input.edges ?? []).map((l) => ({ box: boxOf(l), v: l }));
  const placed: TownPlaced["roads"] = new Map();
  const drawn: { box: [number, number, number, number]; v: Pavement }[] = [];
  for (const road of input.roads) {
    const parts: Pt[][] = [];
    let source: PlaceSource = "line";
    let shift = 0;
    for (const line of road.lines) {
      const b = boxOf(line, PLACE_RAY_M);
      const p = placeRoad({
        line,
        width_m: road.width_m,
        joins: junctionsOf(line, near(lines, boxOf(line, 2))),
        lots: near(lots, b),
        outlines: near(outlines, b),
        edges: near(edges, b),
      });
      parts.push(p.line);
      if (p.source !== "line" && p.shift_m > 0) {
        if (source === "line") source = p.source;
        shift = Math.max(shift, p.shift_m);
      }
    }
    if (source !== "line") placed.set(road.id, { lines: parts, source, shift_m: shift });
    const beside = (a?: number | null) => (a && a > 0 ? a : 0);
    const reach =
      road.width_m / 2 +
      CURB_M +
      Math.max(
        beside(road.walk_left_m) + beside(road.strip_left_m),
        beside(road.walk_right_m) + beside(road.strip_right_m),
      );
    for (const l of parts)
      drawn.push({
        box: boxOf(l, reach + MAX_MOVE_M),
        v: {
          line: l,
          width_m: road.width_m,
          walk_left_m: beside(road.walk_left_m),
          walk_right_m: beside(road.walk_right_m),
          strip_left_m: beside(road.strip_left_m),
          strip_right_m: beside(road.strip_right_m),
        },
      });
  }
  const things: TownPlaced["things"] = new Map();
  // Best first (more facts, then the lower id), so a thing that loses its spot to a better one is the one left out.
  const standing = new Map<string, Pt[]>();
  for (const f of input.fixed ?? []) {
    const list = standing.get(f.group) ?? [];
    list.push(f.at);
    standing.set(f.group, list);
  }
  const ranked = [...(input.things ?? [])].sort(
    (a, b) => (b.facts ?? 0) - (a.facts ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const t of ranked) {
    const mine = t.group === undefined ? undefined : (standing.get(t.group) ?? []);
    const apart = (to: Pt) => !mine || mine.every((o) => dist(o, to) > TREE_EXCLUSION_M);
    const c = clearPavement(t.at, near(drawn, [t.at[0], t.at[1], t.at[0], t.at[1]]), { free: apart });
    // One that stands clear but within reach of a better thing's final spot gives way to it.
    const result: Clearing = c.status === "clear" && !apart(t.at) ? { status: "left_out", by_m: 0 } : c;
    if (result.status !== "clear") things.set(t.id, result);
    if (mine && result.status !== "left_out") mine.push(result.status === "moved" ? result.to : t.at);
    if (mine && t.group !== undefined) standing.set(t.group, mine);
  }
  return { roads: placed, things };
}
