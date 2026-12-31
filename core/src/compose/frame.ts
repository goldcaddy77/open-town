// A copy of the engine's wall finder (engine/src/house/frame.ts), kept in core so the estimator can place a
// composed door in the world without depending on the engine. A test holds the two together.
// The frame of a described house: a side, `u` and `v` to a point and normal on the real wall.
// Pure functions in metres, local east/north. A part names a side and `u`, never a footprint edge:
// the wall is found by casting a ray inward at `u`, and the first footprint edge it hits is the wall.
// `u` runs from the side's left end as seen by someone outside facing that wall, so on the front
// (seen from the street) it runs west to east when the front faces south, and so on turned to the bearing.
import type { Side } from "@opentown/contracts";

export type V2 = [number, number];
const RAD = Math.PI / 180;
const EPS = 1e-9;
/** Off the box, in metres, where a ray starts. */
const OUTSIDE_M = 1;

const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const open = (ring: readonly V2[]): V2[] => {
  const last = ring.at(-1);
  const first = ring[0];
  return ring.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]
    ? ring.slice(0, -1)
    : [...ring];
};

function area2(r: readonly V2[]): number {
  let s = 0;
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!;
    s += p[0] * q[1] - q[0] * p[1];
  });
  return s;
}

/** The outward unit normal of edge `i` of an open ring. */
function edgeNormal(r: readonly V2[], i: number, ccw: boolean): V2 {
  const p = r[i]!;
  const q = r[(i + 1) % r.length]!;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const len = Math.hypot(dx, dy) || 1;
  return ccw ? [dy / len, -dx / len] : [-dy / len, dx / len];
}

/**
 * The bearing toward the road, snapped to the wall that faces the street: the footprint edge whose
 * outward normal is closest to it (the longer edge when two are as close).
 */
export function snapBearing(ring: readonly V2[], bearing_deg: number): number {
  const r = open(ring);
  const want: V2 = [Math.sin(bearing_deg * RAD), Math.cos(bearing_deg * RAD)];
  const ccw = area2(r) > 0;
  let best: { n: V2; d: number; len: number } | null = null;
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < EPS) return;
    const n = edgeNormal(r, i, ccw);
    const d = dot(n, want);
    if (!best || d > best.d + 0.02 || (d > best.d - 0.02 && len > best.len)) best = { n, d, len };
  });
  if (!best) return bearing_deg;
  const n = (best as { n: V2 }).n;
  return (((Math.atan2(n[0], n[1]) / RAD) % 360) + 360) % 360;
}

/** How closely a footprint edge must face a side to be on it (cosine, about 8 degrees). */
export const FACING = 0.99;

export interface BuildingFrame {
  ring: V2[];
  /** The snapped bearing of the front, degrees. */
  bearing_deg: number;
  /** Outward unit normal of the front, and the unit axis that runs across it, 90 degrees clockwise from `n`
   * (to the viewer's left in the street facing the house). */
  n: V2;
  a: V2;
  amin: number;
  amax: number;
  cmin: number;
  cmax: number;
  /** Box width (front and back) and depth (left and right), metres. */
  W: number;
  D: number;
}

/** The footprint's bounding rectangle, turned to the snapped front bearing. */
export function buildingFrame(ring: readonly V2[], bearing_deg: number): BuildingFrame {
  const r = open(ring);
  const b = snapBearing(r, bearing_deg);
  const n: V2 = [Math.sin(b * RAD), Math.cos(b * RAD)];
  const a: V2 = [n[1], -n[0]];
  let amin = Infinity;
  let amax = -Infinity;
  let cmin = Infinity;
  let cmax = -Infinity;
  for (const p of r) {
    const A = dot(p, a);
    const C = dot(p, n);
    amin = Math.min(amin, A);
    amax = Math.max(amax, A);
    cmin = Math.min(cmin, C);
    cmax = Math.max(cmax, C);
  }
  return { ring: r, bearing_deg: b, n, a, amin, amax, cmin, cmax, W: amax - amin, D: cmax - cmin };
}

const at = (f: BuildingFrame, A: number, C: number): V2 => [A * f.a[0] + C * f.n[0], A * f.a[1] + C * f.n[1]];

/** A side of the box: outward normal, the direction `u` grows, the point where `u` is 0, its length. */
export function sideAxes(f: BuildingFrame, side: Side) {
  const neg = (v: V2): V2 => [-v[0], -v[1]];
  switch (side) {
    case "front":
      return { m: f.n, dir: neg(f.a), origin: at(f, f.amax, f.cmax), length: f.W };
    case "back":
      return { m: neg(f.n), dir: f.a, origin: at(f, f.amin, f.cmin), length: f.W };
    case "right":
      return { m: neg(f.a), dir: neg(f.n), origin: at(f, f.amin, f.cmax), length: f.D };
    case "left":
      return { m: f.a, dir: f.n, origin: at(f, f.amax, f.cmin), length: f.D };
  }
}

export interface WallHit {
  /** The point on the wall, local metres. */
  p: V2;
  /** Outward unit normal of the wall, and its unit direction in which `u` grows. */
  normal: V2;
  tangent: V2;
  /** Index of the footprint edge, in the ring as given (without a closing point). */
  edge: number;
}

/** Cast a ray inward at `u` on `side`: the first footprint edge it hits is the wall. */
export function wallAt(f: BuildingFrame, side: Side, u: number): WallHit | null {
  const { m, dir, origin } = sideAxes(f, side);
  const o: V2 = [origin[0] + dir[0] * u + m[0] * OUTSIDE_M, origin[1] + dir[1] * u + m[1] * OUTSIDE_M];
  const d: V2 = [-m[0], -m[1]];
  const r = f.ring;
  const ccw = area2(r) > 0;
  let best: { t: number; edge: number } | null = null;
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!;
    const e: V2 = [q[0] - p[0], q[1] - p[1]];
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < EPS) return;
    const w: V2 = [p[0] - o[0], p[1] - o[1]];
    const t = (w[0] * e[1] - w[1] * e[0]) / den;
    const s = (w[0] * d[1] - w[1] * d[0]) / den;
    if (t < -EPS || s < -1e-9 || s > 1 + 1e-9) return;
    if (!best || t < best.t) best = { t, edge: i };
  });
  if (!best) return null;
  const { t, edge } = best as { t: number; edge: number };
  let normal = edgeNormal(r, edge, ccw);
  // Face the ray's origin, so a ring of either winding gives the outward normal.
  if (dot(normal, m) < 0) normal = [-normal[0], -normal[1]];
  return {
    p: [o[0] + d[0] * t, o[1] + d[1] * t],
    normal,
    tangent: [-normal[1], normal[0]],
    edge,
  };
}

/** How far, in metres, a wall may stray from straight and still be one wall: published points are rounded. */
export const STRAIGHT_M = 0.03;
const END_M = 1e-4;

/** How closely a wall must face a side for a part to hang on it (cosine): canted bays pass, side walls do not. */
const FACING_PLACE = 0.5;

/**
 * Whether the wall seen from `side` between `u0` and `u1` is one straight wall: every point the ray reaches
 * there lies within STRAIGHT_M of the wall at `ref` (default: the middle) and faces the same way. Extra
 * footprint points along a straight wall do not matter; a corner, a jog or a notch does.
 */
export function straightWall(
  f: BuildingFrame,
  side: Side,
  u0: number,
  u1: number,
  ref?: WallHit | null,
): boolean {
  const lo = Math.min(u0, u1);
  const hi = Math.max(u0, u1);
  const base = ref ?? wallAt(f, side, (lo + hi) / 2);
  if (!base) return false;
  const { dir, origin } = sideAxes(f, side);
  // A wall edge on the span's own end is not part of it: step in a hair so a notch beside it is not crossed.
  const inset = Math.min(END_M, (hi - lo) / 4);
  const cuts = [lo + inset, hi - inset];
  for (const p of f.ring) {
    const u = (p[0] - origin[0]) * dir[0] + (p[1] - origin[1]) * dir[1];
    if (u > lo + 1e-6 && u < hi - 1e-6) cuts.push(u - 1e-6, u, u + 1e-6);
  }
  cuts.sort((a, b) => a - b);
  const samples = [...cuts];
  for (let i = 1; i < cuts.length; i++) samples.push((cuts[i - 1]! + cuts[i]!) / 2);
  for (const u of samples) {
    const hit = wallAt(f, side, u);
    if (!hit || dot(hit.normal, base.normal) < FACING) return false;
    if (Math.abs(dot([hit.p[0] - base.p[0], hit.p[1] - base.p[1]], base.normal)) > STRAIGHT_M) return false;
  }
  return true;
}

/** Whether the engine's `placeOnWall` accepts a part spanning `u0`..`u1` on `side` (it ignores party walls here). */
export function fitsWall(f: BuildingFrame, side: Side, u0: number, u1: number): boolean {
  const mid = wallAt(f, side, (u0 + u1) / 2);
  if (!mid) return false;
  if (dot(mid.normal, sideAxes(f, side).m) < FACING_PLACE) return false;
  return straightWall(f, side, u0, u1, mid);
}

/** The `u` of each footprint point along `side`, for placing a part flush against a corner. */
export function cornerUs(f: BuildingFrame, side: Side): number[] {
  const { dir, origin } = sideAxes(f, side);
  return f.ring.map((p) => (p[0] - origin[0]) * dir[0] + (p[1] - origin[1]) * dir[1]);
}
