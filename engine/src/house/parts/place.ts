// Where a small part sits: on the wall, or, when it lies on a bay (its middle inside the bay's width and
// height), on the bay's face. A part on a bay must fit one face; across a facet corner it is refused.
import { type Placed, placeOnWall, sideAxes, type V2 } from "../frame";
import { bayFaces } from "./bay";
import type { BayHost, PartCtx } from "./types";

const TOL_M = 0.005;

export interface Spot {
  side: BayHost["side"];
  u: number;
  v: number;
  w: number;
  h: number;
}

export type Hosted = Extract<Placed, { ok: true }> & { bay?: string };

/** The bay a part on a wall lies on, if any: its centre is within the bay's width and height. */
export function bayOf(ctx: Pick<PartCtx, "bays">, u: number, w: number, y0: number, y1: number) {
  const mid = u + w / 2;
  const ymid = (y0 + y1) / 2;
  return ctx.bays.find(
    (b) => mid >= b.u - TOL_M && mid <= b.u + b.w + TOL_M && ymid >= b.y0 - TOL_M && ymid <= b.y1 + TOL_M,
  );
}

export function placeHosted(ctx: PartCtx, spot: Spot): Hosted | { ok: false; code: string; message: string } {
  const y0 = ctx.first_floor_m + spot.v;
  const host = bayOf(ctx, spot.u, spot.w, y0, y0 + spot.h);
  if (host) {
    const base = placeOnWall(ctx.frame, {
      side: host.side,
      u: host.u,
      v: host.y0,
      w: host.w,
      h: host.y1 - host.y0,
    });
    if (base.ok) {
      const dir = sideAxes(ctx.frame, host.side).dir;
      const t0 = base.tangent;
      const tangent: V2 = t0[0] * dir[0] + t0[1] * dir[1] >= 0 ? t0 : [-t0[0], -t0[1]];
      const s = spot.u + spot.w / 2 - host.u;
      for (const { a, b } of bayFaces(host.form, host.w, host.depth_m)) {
        if (b[0] - a[0] < 1e-6 || s < a[0] - TOL_M || s > b[0] + TOL_M) continue;
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const len = Math.hypot(ex, ey);
        const dist = ((s - a[0]) * len) / ex;
        if (dist - spot.w / 2 < -TOL_M || dist + spot.w / 2 > len + TOL_M)
          return {
            ok: false,
            code: "spans_corner",
            message: `the part crosses a corner of bay ${host.id}`,
          };
        const f = dist / len;
        const sx = a[0] + ex * f - host.w / 2;
        const d = a[1] + ey * f;
        const faceTangent: V2 = [
          (tangent[0] * ex + base.normal[0] * ey) / len,
          (tangent[1] * ex + base.normal[1] * ey) / len,
        ];
        // Turning the face's direction a quarter turn, from `s` toward `d`, points out of the bay.
        const out: V2 = [
          (-tangent[0] * ey + base.normal[0] * ex) / len,
          (-tangent[1] * ey + base.normal[1] * ex) / len,
        ];
        return {
          ok: true,
          centre: [
            base.centre[0] + tangent[0] * sx + base.normal[0] * d,
            y0 + spot.h / 2,
            base.centre[2] + tangent[1] * sx + base.normal[1] * d,
          ],
          normal: out,
          tangent: faceTangent,
          edge: base.edge,
          y0,
          y1: y0 + spot.h,
          bay: host.id,
        };
      }
    }
  }
  return placeOnWall(ctx.frame, { ...spot, first_floor_m: ctx.first_floor_m });
}
