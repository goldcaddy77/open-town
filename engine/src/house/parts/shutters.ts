// A pair of shutters beside a window, outside its trim. Each is a flat panel in the shutter finish, 0.4 of
// the window's width unless the description gives `shutter_w`. A shutter never reaches over a neighbour: another window, a door or a bay
// on the same wall (where both have shutters the gap between them is shared), the end of the home's share
// of the side, or a corner or jog in the wall. What does not fit is narrowed; under `MIN_M` it is dropped
// and listed as `shutter_no_room`.
import { sideAxes, straightWall, wallAt } from "../frame";
import { rgb } from "../materials";
import { bayOf, type Hosted } from "./place";
import type { PartCtx } from "./types";
import { WALL_OFFSET_M } from "./wall";

/** Clear space between a shutter and the trim or the next thing. */
export const GAP_M = 0.03;
export const MIN_M = 0.12;
export const MAX_M = 0.6;

interface Obstacle {
  u0: number;
  u1: number;
  shutters: boolean;
}

export function drawShutters(
  part: {
    id: string;
    side: Parameters<typeof wallAt>[1];
    u: number;
    w: number;
    h: number;
    shutter_w?: number | undefined;
  },
  placed: Hosted,
  ctx: PartCtx,
) {
  // A window on a bay gets none.
  if (placed.bay) return;
  const { normal, tangent, y0, y1 } = placed;
  const want = part.shutter_w ?? Math.min(part.w * 0.4, MAX_M);
  const near = (o: { y0: number; y1: number }) => o.y0 < y1 - 1e-6 && o.y1 > y0 + 1e-6;
  // A window that lies on a bay is on the bay's face, not on this wall: it is no neighbour here.
  const bayed = (w: { u0: number; u1: number; y0: number; y1: number }) =>
    bayOf(ctx, w.u0, w.u1 - w.u0, w.y0, w.y1) !== undefined;
  const others: Obstacle[] = [
    ...ctx.windows
      .filter((o) => !o.self && near(o) && !bayed(o))
      .map((o) => ({ u0: o.u0, u1: o.u1, shutters: o.shutters })),
    ...ctx.doors.filter((o) => near(o)).map((o) => ({ u0: o.u0, u1: o.u1, shutters: false })),
    ...ctx.bays.filter((o) => near(o)).map((o) => ({ u0: o.u, u1: o.u + o.w, shutters: false })),
  ];
  const edge = ctx.span ?? [0, Number.POSITIVE_INFINITY];
  const u0 = part.u;
  const u1 = part.u + part.w;
  const color = rgb(ctx.finishes.shutter.color);
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  // `u` grows along the tangent or against it: `sign` turns a distance in `u` into one along the tangent.
  const dir = sideAxes(ctx.frame, part.side).dir;
  const sign: 1 | -1 = tangent[0] * dir[0] + tangent[1] * dir[1] >= 0 ? 1 : -1;
  const mid = wallAt(ctx.frame, part.side, u0 + part.w / 2);
  for (const dirU of [-1, 1] as const) {
    // Room from this side of the trim to the nearest thing on that side.
    const from = dirU < 0 ? u0 : u1;
    let room = dirU < 0 ? from - edge[0] - GAP_M : edge[1] - from - GAP_M;
    for (const o of others) {
      const gap = dirU < 0 ? from - o.u1 : o.u0 - from;
      if (gap < -1e-6) continue;
      room = Math.min(room, o.shutters ? gap / 2 - GAP_M * 1.5 : gap - GAP_M * 2);
    }
    let width = Math.min(want, room);
    // Narrow it to the stretch of wall that runs straight from the trim: a corner or jog ends it.
    if (width >= MIN_M && mid) {
      const same = (d: number) =>
        straightWall(ctx.frame, part.side, from + dirU * GAP_M, from + dirU * (GAP_M + d), mid);
      if (!same(width)) {
        let lo = 0;
        let hi = width;
        if (!same(0)) hi = 0;
        else
          for (let i = 0; i < 24; i++) {
            const m = (lo + hi) / 2;
            if (same(m)) lo = m;
            else hi = m;
          }
        width = hi === 0 ? 0 : lo;
      }
    }
    if (width < MIN_M) {
      ctx.issue(
        "shutter_no_room",
        `shutters on ${part.id}: no room for one on the ${dirU < 0 ? "lower" : "upper"} side of u`,
      );
      continue;
    }
    const centreU = from + dirU * (GAP_M + width / 2);
    const s = (centreU - (u0 + part.w / 2)) * sign;
    ctx.mesh.rect(
      [at[0] + tangent[0] * s, at[1] + tangent[1] * s],
      tangent,
      normal,
      WALL_OFFSET_M * 4,
      width / 2,
      y0,
      y1,
      color,
    );
  }
}
