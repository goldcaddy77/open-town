// A described side's wall, in its finish colour, over the blank the shell leaves there. Every footprint
// edge that faces the side's way is covered, so a jog in the wall is covered too.
import { vertexShade } from "../../materials";
import { rgb } from "../materials";
import { sideEdges } from "./edges";
import type { Builder } from "./types";

/** Clear of the shell, so the two never fight; windows sit further out. */
export const WALL_OFFSET_M = 0.004;

/** How far up the wall the shade at its skirt reaches, metres (see `vertexShade`). */
const BASE_REACH_M = 0.4;

/** How far down the wall the shade under an overhanging eave reaches, metres. */
const EAVE_REACH_M = 0.6;

export const wall: Builder<"wall"> = (part, ctx) => {
  const color = rgb(ctx.finishes[part.finish].color);
  for (const e of sideEdges(ctx, part.side)) {
    const c = (e.t0 + e.t1) / 2;
    const mid: [number, number] = [e.p[0] + e.tan[0] * c, e.p[1] + e.tan[1] * c];
    const half = (e.t1 - e.t0) / 2;
    // Darker at the skirt, where a wall meets the ground and gathers dirt, lightening to its own colour.
    const skirt = Math.min(BASE_REACH_M, ctx.wall_height_m);
    const tint = (k: number): [number, number, number] => [color[0] * k, color[1] * k, color[2] * k];
    const rect = (y0: number, y1: number, lo: [number, number, number], hi: [number, number, number]) =>
      ctx.mesh.rectGradient(mid, e.tan, e.out, WALL_OFFSET_M, half, y0, y1, lo, hi);
    // Darker under an eave that overhangs the wall: from the top of the wall down to the reach of the shade.
    const eave = ctx.overhang_m > 0 ? Math.max(skirt, ctx.wall_height_m - EAVE_REACH_M) : ctx.wall_height_m;
    const eaveShade = vertexShade({
      underEave: 0,
      aboveBase: ctx.wall_height_m < 1 ? ctx.wall_height_m : undefined,
    });
    // Where the base band ends, a short wall may already be under the eave.
    const atSkirt = ctx.overhang_m > 0 ? vertexShade({ underEave: ctx.wall_height_m - skirt }) : 1;
    const atBase = vertexShade({
      aboveBase: 0,
      underEave: ctx.overhang_m > 0 ? ctx.wall_height_m : undefined,
    });
    rect(0, skirt, tint(atBase), tint(atSkirt));
    if (eave > skirt) rect(skirt, eave, tint(atSkirt), color);
    if (eave < ctx.wall_height_m)
      rect(Math.max(skirt, eave), ctx.wall_height_m, eave > skirt ? color : tint(atSkirt), tint(eaveShade));
  }
};
