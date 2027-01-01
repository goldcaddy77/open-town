// Driveways: pure rules. A driveway is a polygon entity with `driveway.kind` (`flat` or `cut`),
// `driveway.garage_drop_m` and `driveway.home`. A flat one is paving; a cut one is a Ground cut
// that slopes down to a garage under the house. The curb helpers split a road's curb where a
// driveway crosses it. No three.js here: same input, same output.
import earcut from "earcut";
import type { Cut, Pt } from "./ground";
import { polygonArea } from "./ground";

export const DRIVEWAY_KINDS = ["flat", "cut"] as const;
export type DrivewayKind = (typeof DRIVEWAY_KINDS)[number];

export interface DrivewayPlan {
  kind: DrivewayKind;
  /** The outline, counter-clockwise, without a closing vertex. */
  ring: Pt[];
  /** The ground cut, for a `cut` driveway whose outline allows one. */
  cut: Cut | null;
  /** Why a `cut` driveway was drawn flat. */
  problem?: string;
}

export function ringCcw(ring: readonly Pt[]): Pt[] {
  const q = ring.filter((p, i) => i === 0 || p[0] !== ring[i - 1]![0] || p[1] !== ring[i - 1]![1]);
  while (q.length > 1 && q[0]![0] === q.at(-1)![0] && q[0]![1] === q.at(-1)![1]) q.pop();
  let s = 0;
  for (let i = 0; i < q.length; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % q.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s < 0 ? q.reverse() : q;
}

export function isConvex(ring: readonly Pt[]): boolean {
  const q = ringCcw(ring);
  for (let i = 0; i < q.length; i++) {
    const o = q[i]!;
    const a = q[(i + 1) % q.length]!;
    const b = q[(i + 2) % q.length]!;
    if ((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]) < -1e-9) return false;
  }
  return q.length >= 3;
}

function distToLine(p: Pt, line: readonly Pt[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const dx = b[0] - a[0];
    const dn = b[1] - a[1];
    const len2 = dx * dx + dn * dn;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dn) / len2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dn * t)));
  }
  return best;
}

/**
 * Reads one driveway. The axis runs along the edge direction that climbs away from the nearest road
 * (the longest edge when no road is given); its street end is the end nearer a road centreline.
 * `garage_drop_m` is the depth of the garage floor below the base ground at the house end. A `cut` driveway needs a convex outline and a drop of at least 15 cm; otherwise it is
 * drawn flat and says why. A drop is never guessed: a missing one gives a flat driveway.
 */
export function planDriveway(
  ringIn: readonly Pt[],
  props: { kind?: unknown; garage_drop_m?: unknown },
  roads: readonly (readonly Pt[])[] = [],
): DrivewayPlan {
  const ring = ringCcw(ringIn);
  const kind: DrivewayKind = props.kind === "cut" ? "cut" : "flat";
  if (kind === "flat") return { kind, ring, cut: null };
  const drop = props.garage_drop_m;
  if (typeof drop !== "number" || !Number.isFinite(drop) || drop < 0.15)
    return { kind: "flat", ring, cut: null, problem: "no garage drop recorded" };
  if (ring.length < 3 || polygonArea(ring) < 1e-6)
    return { kind: "flat", ring, cut: null, problem: "outline too small" };
  if (!isConvex(ring)) return { kind: "flat", ring, cut: null, problem: "outline is not convex" };
  const axisOf = (d: Pt) => {
    const nrm: Pt = [-d[1], d[0]];
    const ts = ring.map((p) => p[0] * d[0] + p[1] * d[1]);
    const ss = ring.map((p) => p[0] * nrm[0] + p[1] * nrm[1]);
    const s = (Math.min(...ss) + Math.max(...ss)) / 2;
    const at = (t: number): Pt => [d[0] * t + nrm[0] * s, d[1] * t + nrm[1] * s];
    return { from: at(Math.min(...ts)), to: at(Math.max(...ts)) };
  };
  const dirs = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { d: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] as Pt, len };
  });
  const near = (p: Pt) => Math.min(...roads.map((r) => distToLine(p, r)));
  // With roads known the axis is the edge direction along which the outline's ends differ most in
  // distance to a road (street to garage); with none, the longest edge.
  let best = dirs[0]!;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const c of dirs) {
    if (c.len < 1e-9) continue;
    const ax = axisOf(c.d);
    const score = roads.length ? Math.abs(near(ax.to) - near(ax.from)) * 1e3 + c.len : c.len;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = c;
    }
  }
  let { from, to } = axisOf(best.d);
  if (roads.length && near(to) < near(from)) [from, to] = [to, from];
  return { kind, ring, cut: { polygon: ring, from, to, sill_m: -drop } };
}

/**
 * Triangles of a simple polygon, by ear clipping. The indices point into `ringCcw(ringIn)` (the
 * outline made counter-clockwise, without a closing vertex), not into `ringIn`. Same ring, same
 * triangles.
 */
export function triangulate(ringIn: readonly Pt[]): [number, number, number][] {
  const ring = ringCcw(ringIn);
  const idx = ring.map((_, i) => i);
  const out: [number, number, number][] = [];
  const cr = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  let guard = ring.length * ring.length;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length]!;
      const ib = idx[k]!;
      const ic = idx[(k + 1) % idx.length]!;
      const [a, b, c] = [ring[ia]!, ring[ib]!, ring[ic]!];
      if (cr(a, b, c) <= 1e-12) continue;
      const blocked = idx.some((j) => {
        if (j === ia || j === ib || j === ic) return false;
        const p = ring[j]!;
        return cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0;
      });
      if (blocked) continue;
      out.push([ia, ib, ic]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push([idx[0]!, idx[1]!, idx[2]!]);
  return out;
}

/**
 * Triangles of a polygon with holes (a pond with islands), as corner triples, each counter-clockwise. The outline
 * and each hole are made simple rings without a closing vertex first.
 */
export function triangulateWithHoles(
  outline: readonly Pt[],
  holes: readonly (readonly Pt[])[],
): [Pt, Pt, Pt][] {
  const outer = ringCcw(outline);
  if (outer.length < 3) return [];
  const inner = holes.map((h) => ringCcw(h)).filter((h) => h.length >= 3);
  const all: Pt[] = [...outer];
  const starts: number[] = [];
  for (const h of inner) {
    starts.push(all.length);
    all.push(...h);
  }
  const ix = earcut(
    all.flatMap((p) => [p[0], p[1]]),
    starts,
  );
  const out: [Pt, Pt, Pt][] = [];
  for (let k = 0; k + 2 < ix.length; k += 3) {
    const [a, b, c] = [all[ix[k]!]!, all[ix[k + 1]!]!, all[ix[k + 2]!]!];
    const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    out.push(cr < 0 ? [a, c, b] : [a, b, c]);
  }
  return out;
}

/** Unit left normals at each vertex of a polyline: the mean direction of the two segments meeting there. */
export function vertexNormals(line: readonly Pt[]): Pt[] {
  return line.map((_, i) => {
    const a = line[Math.max(0, i - 1)]!;
    const b = line[Math.min(line.length - 1, i + 1)]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    return [-dy / len, dx / len] as Pt;
  });
}

/** Segments shorter than this carry no strip, metres. */
export const MIN_SEGMENT_M = 0.01;

/** Point in any simple polygon (convex or not), by ray casting. */
export function insideSimple(ring: readonly Pt[], e: number, n: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > n !== b[1] > n && e < ((b[0] - a[0]) * (n - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export interface CurbPiece {
  /** The segment of the centreline this piece lies on (line[segment] to line[segment + 1]). */
  segment: number;
  /** The stretch of that segment, as fractions of its length, t0 < t1. */
  t0: number;
  t1: number;
  /** The driveway crosses the curb here: it drops. */
  dropped: boolean;
}

/**
 * Splits a road's curb, `offset` metres to the side (left positive), where it runs through a driveway
 * outline. The curb follows the same mitered offset the road and sidewalk strips use, so a piece is
 * a stretch of one segment and the pieces tile every segment once. Only a stretch inside a driveway
 * is dropped: the drop is the driveway's width where it meets the curb.
 */
export function splitCurb(
  line: readonly Pt[],
  offset: number,
  rings: readonly (readonly Pt[])[],
  /** The line's normals when its ends are mitered to another piece (`Way.normals`); else the mean of each vertex's two segments. */
  normals: readonly Pt[] = vertexNormals(line),
): CurbPiece[] {
  const pieces: CurbPiece[] = [];
  const simple = rings.map((r) => ringCcw(r));
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < MIN_SEGMENT_M) continue;
    const np = normals[i]!;
    const nq = normals[i + 1]!;
    const op: Pt = [p[0] + np[0] * offset, p[1] + np[1] * offset];
    const oq: Pt = [q[0] + nq[0] * offset, q[1] + nq[1] * offset];
    const ts = [0, 1];
    for (const w of simple) {
      for (let k = 0; k < w.length; k++) {
        const a = w[k]!;
        const b = w[(k + 1) % w.length]!;
        const rx = oq[0] - op[0];
        const ry = oq[1] - op[1];
        const sx = b[0] - a[0];
        const sy = b[1] - a[1];
        const den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((a[0] - op[0]) * sy - (a[1] - op[1]) * sx) / den;
        const u = ((a[0] - op[0]) * ry - (a[1] - op[1]) * rx) / den;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
      }
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k]!;
      const t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-9) continue;
      const mid = (t0 + t1) / 2;
      const mx = op[0] + (oq[0] - op[0]) * mid;
      const my = op[1] + (oq[1] - op[1]) * mid;
      const dropped = simple.some((w) => insideSimple(w, mx, my));
      const last = pieces.at(-1);
      if (last && last.segment === i && last.dropped === dropped && Math.abs(last.t1 - t0) < 1e-12)
        last.t1 = t1;
      else pieces.push({ segment: i, t0, t1, dropped });
    }
  }
  return pieces;
}
