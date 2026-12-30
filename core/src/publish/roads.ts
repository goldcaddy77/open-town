// Road centrelines for the town pyramid: densified against the terrain and carved to a drivable grade, so a
// road never cuts through a hill or floats over a dip, and a bridge or tunnel keeps its own straight profile.
// The binary format stores one elevation per feature, so a draped line becomes a run of parts, each at one
// elevation, that share their end points. Pure.
import type { Cm } from "@opentown/contracts";

/** Metres between terrain samples along a road. */
export const ROAD_STEP_M = 8;
/** The steepest a carved road may climb or fall, metres per metre. */
export const MAX_GRADE = 0.12;

export type GroundAt = (e: number, n: number) => number;

export interface ProfilePoint {
  e: number;
  n: number;
  z: number;
  /** Metres along the line. */
  s: number;
}

/** The line cut into pieces no longer than `step`, with the terrain's elevation at each point. */
export function densify(
  line: readonly [number, number][],
  groundAt: GroundAt,
  step = ROAD_STEP_M,
): ProfilePoint[] {
  const out: ProfilePoint[] = [];
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [e0, n0] = line[i]!;
    const [e1, n1] = line[i + 1]!;
    const len = Math.hypot(e1 - e0, n1 - n0);
    const k = Math.max(1, Math.ceil(len / step));
    for (let j = i === 0 ? 0 : 1; j <= k; j++) {
      const t = j / k;
      const e = e0 + (e1 - e0) * t;
      const n = n0 + (n1 - n0) * t;
      out.push({ e, n, z: groundAt(e, n), s: s + len * t });
    }
    s += len;
  }
  return out;
}

/**
 * Carve the profile: no climb or fall steeper than `MAX_GRADE`, found by a forward pass and a backward pass
 * that only ever lower a high point or raise a low one to its neighbour's reach. A hill is cut to the road's
 * grade, and a dip is filled to it.
 */
export function carve(points: readonly ProfilePoint[], maxGrade = MAX_GRADE): ProfilePoint[] {
  const z = points.map((p) => p.z);
  const reach = (i: number, j: number) => maxGrade * Math.abs(points[j]!.s - points[i]!.s);
  for (let i = 1; i < z.length; i++)
    z[i] = Math.min(Math.max(z[i]!, z[i - 1]! - reach(i, i - 1)), z[i - 1]! + reach(i, i - 1));
  for (let i = z.length - 2; i >= 0; i--)
    z[i] = Math.min(Math.max(z[i]!, z[i + 1]! - reach(i, i + 1)), z[i + 1]! + reach(i, i + 1));
  return points.map((p, i) => ({ ...p, z: z[i]! }));
}

/** A bridge or tunnel does not follow the ground: a straight run between its two ends. */
export function gradeSeparated(points: readonly ProfilePoint[]): ProfilePoint[] {
  if (points.length < 2) return [...points];
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const total = b.s - a.s || 1;
  return points.map((p) => ({ ...p, z: a.z + ((b.z - a.z) * (p.s - a.s)) / total }));
}

/** The elevation of a finished profile at a point on or beside the line: along its nearest stretch. */
export function profileZ(profile: readonly ProfilePoint[]): GroundAt {
  return (e, n) => {
    if (profile.length === 1) return profile[0]!.z;
    let best = Number.POSITIVE_INFINITY;
    let z = profile[0]!.z;
    for (let i = 0; i + 1 < profile.length; i++) {
      const a = profile[i]!;
      const b = profile[i + 1]!;
      const dx = b.e - a.e;
      const dy = b.n - a.n;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((e - a.e) * dx + (n - a.n) * dy) / len2));
      const d = Math.hypot(e - (a.e + dx * t), n - (a.n + dy * t));
      if (d < best) {
        best = d;
        z = a.z + (b.z - a.z) * t;
      }
    }
    return z;
  };
}

/** The elevation function of a whole road: terrain-carved, or straight between its ends when it is grade separated. */
export function roadElevation(
  line: readonly [number, number][],
  groundAt: GroundAt,
  gradeSeparatedRoad: boolean,
): GroundAt {
  const dense = densify(line, groundAt);
  return profileZ(gradeSeparatedRoad ? gradeSeparated(dense) : carve(dense));
}

export interface DrapedPart {
  points_cm: Cm[];
  /** Elevation of the part, metres: the mean of its end points. */
  z: number;
}

/**
 * Split a centimetre-grid piece of road into parts that each stay within `tolM` of one elevation. Points are
 * added along long segments so a slope is followed, and a part starts on the last point of the one before it,
 * so the run stays whole.
 */
export function drapeLine(
  points: readonly Cm[],
  zAt: GroundAt,
  tolM: number,
  stepM = ROAD_STEP_M,
): DrapedPart[] {
  const dense: { p: Cm; z: number }[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 100 / stepM));
    for (let j = i === 0 ? 0 : 1; j <= k; j++) {
      const p: Cm =
        j === k
          ? b
          : [Math.round(a[0] + ((b[0] - a[0]) * j) / k), Math.round(a[1] + ((b[1] - a[1]) * j) / k)];
      if (dense.length && dense[dense.length - 1]!.p[0] === p[0] && dense[dense.length - 1]!.p[1] === p[1])
        continue;
      dense.push({ p, z: zAt(p[0] / 100, p[1] / 100) });
    }
  }
  if (dense.length < 2) return [];
  const parts: DrapedPart[] = [];
  let from = 0;
  for (let i = 1; i < dense.length; i++) {
    const run = dense.slice(from, i + 1);
    const lo = Math.min(...run.map((r) => r.z));
    const hi = Math.max(...run.map((r) => r.z));
    if (hi - lo > tolM * 2 && i - from >= 1 && run.length > 2) {
      const done = dense.slice(from, i);
      parts.push({ points_cm: done.map((d) => d.p), z: mean(done.map((d) => d.z)) });
      from = i - 1;
    }
  }
  const rest = dense.slice(from);
  if (rest.length >= 2) parts.push({ points_cm: rest.map((d) => d.p), z: mean(rest.map((d) => d.z)) });
  return parts;
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
