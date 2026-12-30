// The footprint edges a side shows: every edge that faces the side's way, reached first by a ray from
// that side, clipped to the home's share and to what the home owns. Shared by wall and trim.

import type { Side } from "@opentown/contracts";
import { FACING, sideAxes, type V2, wallAt } from "../frame";
import type { PartCtx } from "./types";

export interface SideEdge {
  index: number;
  /** Ring vertex indices at the edge's start and end. */
  p: V2;
  q: V2;
  tan: V2;
  out: V2;
  len: number;
  /** The visible stretch along the edge, metres from `p`. */
  t0: number;
  t1: number;
  /** Whether the stretch starts at the ring vertex `p` / ends at `q` (not cut by a home's share). */
  atP: boolean;
  atQ: boolean;
}

export function sideEdges(ctx: PartCtx, side: Side): SideEdge[] {
  const { frame, span, owns } = ctx;
  const { m, dir, origin } = sideAxes(frame, side);
  const out: SideEdge[] = [];
  const r = frame.ring;
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!;
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    // Either winding: take the normal that points the side's way, and take the edge only if it is that way.
    const n: V2 = [dy / len, -dx / len];
    const facing = n[0] * m[0] + n[1] * m[1];
    if (Math.abs(facing) < FACING) return;
    const o: V2 = facing > 0 ? n : [-n[0], -n[1]];
    const along = (pt: readonly number[]) => (pt[0]! - origin[0]) * dir[0] + (pt[1]! - origin[1]) * dir[1];
    const t: [number, number] = [0, len];
    const tan: V2 = [dx / len, dy / len];
    if (span) {
      const u0 = along(p);
      const rate = tan[0] * dir[0] + tan[1] * dir[1];
      const a = (span[0] - u0) / rate;
      const b = (span[1] - u0) / rate;
      t[0] = Math.max(0, Math.min(a, b));
      t[1] = Math.min(len, Math.max(a, b));
      if (t[1] - t[0] < 1e-3) return;
    }
    const c = (t[0] + t[1]) / 2;
    // Only an edge the ray from this side reaches first: an occluded inner return of a notch is not on the side.
    const cm: V2 = [p[0] + tan[0] * c, p[1] + tan[1] * c];
    if (wallAt(frame, side, along(cm))?.edge !== i) return;
    // A left or right edge may be a neighbour's protruding wing: skip what belongs to another home.
    if (!owns(cm, o)) return;
    out.push({
      index: i,
      p,
      q,
      tan,
      out: o,
      len,
      t0: t[0],
      t1: t[1],
      atP: t[0] <= 1e-9,
      atQ: t[1] >= len - 1e-9,
    });
  });
  return out;
}

/** Whether ring vertex `i` is an outside (convex) corner. */
export function isConvex(ring: readonly V2[], i: number): boolean {
  const n = ring.length;
  let area = 0;
  ring.forEach((p, k) => {
    const q = ring[(k + 1) % n]!;
    area += p[0] * q[1] - q[0] * p[1];
  });
  const a = ring[(i + n - 1) % n]!;
  const b = ring[i]!;
  const c = ring[(i + 1) % n]!;
  const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  return cross * area > 1e-9;
}
