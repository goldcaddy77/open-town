// A described side's wall, in its finish colour, over the blank the shell leaves there. Every footprint
// edge that faces the side's way is covered, so a jog in the wall is covered too.
import { rgb } from "../materials";
import { sideEdges } from "./edges";
import type { Builder } from "./types";

/** Clear of the shell, so the two never fight; windows sit further out. */
export const WALL_OFFSET_M = 0.004;

export const wall: Builder<"wall"> = (part, ctx) => {
  const color = rgb(ctx.finishes[part.finish].color);
  for (const e of sideEdges(ctx, part.side)) {
    const c = (e.t0 + e.t1) / 2;
    ctx.mesh.rect(
      [e.p[0] + e.tan[0] * c, e.p[1] + e.tan[1] * c],
      e.tan,
      e.out,
      WALL_OFFSET_M,
      (e.t1 - e.t0) / 2,
      0,
      ctx.wall_height_m,
      color,
    );
  }
};
