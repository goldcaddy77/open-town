// A wall vent: a dark louvre on the wall.
import { placeOnWall } from "../frame";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

export const vent: Builder<"vent"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`vent_${placed.code}`, `vent ${part.id}: ${placed.message}`);
  const y1 = Math.min(placed.y1, ctx.top_m);
  if (y1 <= placed.y0 + 1e-3)
    return ctx.issue("vent_over_top", `vent ${part.id}: it would stand above the measured top`);
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  ctx.mesh.rect(
    at,
    placed.tangent,
    placed.normal,
    WALL_OFFSET_M * 4,
    part.w / 2,
    placed.y0,
    y1,
    [0.04, 0.04, 0.04],
  );
};
