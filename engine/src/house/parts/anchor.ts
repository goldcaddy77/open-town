// Shared by the parts that sit on a wall and reach into the roof: a point on the real wall, and a way to
// walk inward from it until the main roof is met.

import type { Side } from "@opentown/contracts";
import { placeOnWall, type V2 } from "../frame";
import type { P3 } from "../mesh";
import type { PartCtx } from "./types";

/** The wall point at a part's centre, the wall's outward normal and the way `u` grows. */
export interface Axis {
  B: V2;
  n: V2;
  t: V2;
}

export function anchor(
  ctx: PartCtx,
  part: { id: string; kind: string; side: Side; u: number; w: number },
): Axis | null {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: 0,
    w: part.w,
    h: 1,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) {
    ctx.issue(`${part.kind}_${placed.code}`, `${part.kind} ${part.id}: ${placed.message}`);
    return null;
  }
  return { B: [placed.centre[0], placed.centre[2]], n: placed.normal, t: placed.tangent };
}

/** `s` metres outward from the wall plane, `l` metres along the wall from the centre. */
export const planAt = (a: Axis, s: number, l: number): V2 => [
  a.B[0] + a.n[0] * s + a.t[0] * l,
  a.B[1] + a.n[1] * s + a.t[1] * l,
];
export const pointAt = (a: Axis, s: number, l: number, y: number): P3 => {
  const p = planAt(a, s, l);
  return [p[0], y, p[1]];
};

/**
 * How far inward from the wall plane, along lateral `l`, the main roof first reaches `y(s)`; 0 when it
 * already does at the wall; null when it never does within `max` metres. The crossing is bisected, so
 * what is drawn from it touches the roof.
 */
export function meet(ctx: PartCtx, a: Axis, l: number, y: (s: number) => number, max: number): number | null {
  const gap = (s: number) => ctx.roof.height(planAt(a, -s, l)) - y(s);
  const EPS = 1e-6;
  if (gap(0) >= -EPS) return 0;
  const STEP = 0.05;
  // Sample points: a fixed step plus the exact roof breaks (ridge, hip and valley creases), so a sharp peak between steps is not skipped.
  const pts: number[] = [];
  for (let s = STEP; s < max; s += STEP) pts.push(s);
  pts.push(max);
  for (const r of ctx.roof.breaks(planAt(a, 0, l), planAt(a, -max, l))) pts.push(r * max);
  pts.sort((x, y) => x - y);
  let prev = 0;
  for (const hi of pts) {
    if (gap(hi) >= -EPS) {
      let lo = prev;
      let top = hi;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + top) / 2;
        if (gap(mid) >= -EPS) top = mid;
        else lo = mid;
      }
      return top;
    }
    prev = hi;
  }
  return null;
}
