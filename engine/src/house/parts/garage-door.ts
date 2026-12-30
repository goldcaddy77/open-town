// A garage door: trim around a sectional door in the garage finish, a groove between sections and,
// when asked, a row of glass in the top section. `v` may be negative: a garage under the house sits below
// the first floor.
import type { Part } from "@opentown/contracts";
import { placeOnWall, sideAxes, straightWall } from "../frame";
import { glassAt, rgb } from "../materials";
import type { Builder, PartCtx } from "./types";
import { WALL_OFFSET_M } from "./wall";

const GLASS = glassAt(0.6);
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
  skirt(part, ctx, placed, rect);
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

/** A garage under the house: the shell starts at the base, so the foundation wall is carried down
 * to the sill beside and above the door, as far as the wall runs straight. `rect` draws a slice of the door's wall. */
export function skirt(
  part: Part & { kind: "garage_door" },
  ctx: PartCtx,
  placed: Extract<ReturnType<typeof placeOnWall>, { ok: true }>,
  rect: (a: number, b: number, ya: number, yb: number, color: [number, number, number], o?: number) => void,
) {
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const half = part.w / 2;
  if (!(y0 < 0)) return;
  const foundation = rgb(ctx.finishes.foundation.color);
  // How far, in `u`, the wall beside the jamb runs on the door's own straight wall, up to SKIRT_M,
  // and no further than the home's own share of the side.
  const ref = { p: at, normal, tangent, edge: placed.edge };
  const reach = (from: number, sign: 1 | -1, room: number) => {
    const limit = Math.max(0, Math.min(SKIRT_M, room));
    const same = (d: number) => {
      const end = from + sign * d;
      return straightWall(ctx.frame, part.side, Math.min(part.u, end), Math.max(part.u + part.w, end), ref);
    };
    const STEP = 0.02;
    let good = 0;
    for (let d = STEP; d < limit + STEP; d += STEP) {
      const next = Math.min(d, limit);
      if (!same(next)) {
        let lo = good;
        let hi = next;
        for (let i = 0; i < 20; i++) {
          const mid = (lo + hi) / 2;
          if (same(mid)) lo = mid;
          else hi = mid;
        }
        return lo;
      }
      good = next;
      if (next >= limit) break;
    }
    return good;
  };
  const lower = reach(part.u, -1, ctx.span ? part.u - ctx.span[0] : SKIRT_M);
  const upper = reach(part.u + part.w, 1, ctx.span ? ctx.span[1] - (part.u + part.w) : SKIRT_M);
  // `u` may grow against the tangent: put each reach on the side of the door it belongs to.
  const along =
    tangent[0] * sideAxes(ctx.frame, part.side).dir[0] + tangent[1] * sideAxes(ctx.frame, part.side).dir[1];
  const left = along >= 0 ? lower : upper;
  const right = along >= 0 ? upper : lower;
  rect(-half - left, -half, y0, 0, foundation, WALL_OFFSET_M * 2);
  rect(half, half + right, y0, 0, foundation, WALL_OFFSET_M * 2);
  if (y1 < 0) rect(-half, half, y1, 0, foundation, WALL_OFFSET_M * 2);
}
