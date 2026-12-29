// A garage door: trim around a sectional door in the garage finish, a groove between sections and,
// when asked, a row of glass in the top section. `v` may be negative: a garage under the house sits below
// the first floor.
import { placeOnWall, wallAt } from "../frame";
import { rgb } from "../materials";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const GLASS = rgb("#34414f");
const FRAME_M = 0.08;
const GROOVE_M = 0.02;
/** How far the foundation wall reaches past each jamb, down to the sill. */
export const SKIRT_M = 0.6;

export const garage_door: Builder<"garage_door"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`garage_door_${placed.code}`, `garage door ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const half = part.w / 2;
  const trim = rgb(ctx.finishes.trim.color);
  const slab = rgb(ctx.finishes[part.finish].color);
  const off = WALL_OFFSET_M * 4;
  const rect = (a: number, b: number, ya: number, yb: number, color: [number, number, number], o = off) => {
    if (b - a < 1e-6 || yb - ya < 1e-6) return;
    ctx.mesh.rect(
      [at[0] + tangent[0] * ((a + b) / 2), at[1] + tangent[1] * ((a + b) / 2)],
      tangent,
      normal,
      o,
      (b - a) / 2,
      ya,
      yb,
      color,
    );
  };
  // A garage under the house: the shell starts at the base, so the foundation wall is carried down
  // to the sill beside and above the door, as far as the wall runs straight.
  if (y0 < 0) {
    const foundation = rgb(ctx.finishes.foundation.color);
    const edge = wallAt(ctx.frame, part.side, part.u + part.w / 2)?.edge;
    const reach = (u: number, sign: 1 | -1) => {
      const hit = wallAt(ctx.frame, part.side, u + sign * SKIRT_M);
      return hit && hit.edge === edge ? SKIRT_M : 0;
    };
    const left = reach(part.u, -1);
    const right = reach(part.u + part.w, 1);
    rect(-half - left, -half, y0, 0, foundation, WALL_OFFSET_M * 2);
    rect(half, half + right, y0, 0, foundation, WALL_OFFSET_M * 2);
    if (y1 < 0) rect(-half, half, y1, 0, foundation, WALL_OFFSET_M * 2);
  }
  const inset = Math.min(FRAME_M, half / 3, part.h / 3);
  rect(-half, half, y1 - inset, y1, trim);
  rect(-half, -half + inset, y0, y1 - inset, trim);
  rect(half - inset, half, y0, y1 - inset, trim);
  rect(-half + inset, half - inset, y0, y1 - inset, slab);
  const body = y1 - inset - y0;
  for (let i = 1; i < part.panels; i++) {
    const y = y0 + (body * i) / part.panels;
    rect(-half + inset, half - inset, y - GROOVE_M / 2, y + GROOVE_M / 2, trim, off * 2);
  }
  if (part.glass_row) {
    const row = body / part.panels;
    const m = Math.min(0.1, row / 4, (half - inset) / 2);
    rect(-half + inset + m, half - inset - m, y1 - inset - row + m, y1 - inset - m, GLASS, off * 2);
  }
};
