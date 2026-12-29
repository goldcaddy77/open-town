// A window: trim, glass and, when mulled, a bar between each unit. It is drawn in the wall plane found by
// `placeOnWall`, so it sits on the real wall wherever the footprint turns.
import { placeOnWall } from "../frame";
import { rgb } from "../materials";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const GLASS = rgb("#34414f");
const FRAME_M = 0.07;
const SILL_M = 0.04;

export const window: Builder<"window"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`window_${placed.code}`, `window ${part.id}: ${placed.message}`);
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const { normal, tangent, y0, y1 } = placed;
  const half = part.w / 2;
  const trim = rgb(ctx.finishes[part.finish].color);
  // Parts do not stack behind one another: trim is four border strips around the glass, all in one plane.
  const off = WALL_OFFSET_M * 4;
  const inset = part.trim ? Math.min(FRAME_M, half / 3, part.h / 3) : 0;
  if (inset > 0) {
    const mk = (s: number, hw: number, a: number, b: number) => {
      const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
      ctx.mesh.rect(c, tangent, normal, off, hw, a, b, trim);
    };
    mk(0, half, y1 - inset, y1);
    mk(0, half, y0, y0 + inset);
    mk(-(half - inset / 2), inset / 2, y0 + inset, y1 - inset);
    mk(half - inset / 2, inset / 2, y0 + inset, y1 - inset);
  }
  ctx.mesh.rect(at, tangent, normal, off, half - inset, y0 + inset, y1 - inset, GLASS);
  for (let i = 1; i < part.units; i++) {
    const s = -half + (part.w * i) / part.units;
    const centre: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
    ctx.mesh.rect(centre, tangent, normal, off * 2, 0.015, y0 + inset, y1 - inset, trim);
  }
  if (part.sill) ctx.mesh.rect(at, tangent, normal, off, half + 0.03, y0 - SILL_M, y0, trim);
};
