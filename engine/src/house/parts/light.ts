// A wall light: a small dark housing standing out from the wall, `w` by `h` metres, with a lit lens on
// its face. It hangs where the part says (`u`, `v`); on a bay it hangs on the bay's face.
import { rgb } from "../materials";
import { wallBox } from "./box";
import { placeHosted } from "./place";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const HOUSING = rgb("#2a2c30");
const LENS = rgb("#f3e3a8");
/** How far a light stands out, metres. */
export const LIGHT_DEPTH_M = 0.14;

export const light: Builder<"light"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok) return ctx.issue(`light_${placed.code}`, `light ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const start = WALL_OFFSET_M * 4;
  const depth = Math.min(LIGHT_DEPTH_M, part.w);
  wallBox(ctx.mesh, at, tangent, normal, part.w / 2, y0, y1, start, depth, HOUSING);
  const m = Math.min(part.w, part.h) / 5;
  ctx.mesh.rect(at, tangent, normal, start + depth + WALL_OFFSET_M, part.w / 2 - m, y0 + m, y1 - m, LENS);
};
