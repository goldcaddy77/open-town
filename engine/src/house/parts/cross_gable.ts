// A cross gable: a gabled wing on a wall whose ridge ends where it meets the main roof.
import { rgb } from "../materials";
import { anchor } from "./anchor";
import { capped, gabled } from "./gabled";
import type { Builder } from "./types";

export const cross_gable: Builder<"cross_gable"> = (part, ctx) => {
  if (!ctx.roof.pitched)
    return ctx.issue("cross_gable_flat_roof", `cross gable ${part.id}: the roof is flat`);
  const a = anchor(ctx, part);
  if (!a) return;
  const base = ctx.first_floor_m + part.v;
  // Never lower than the main eave, and never above the measured top.
  const ys = capped(ctx, Math.max(base, ctx.roof.eave_m), base + part.h);
  if (!ys || ys[0] < ctx.roof.eave_m - 1e-9)
    return ctx.issue("cross_gable_too_low", `cross gable ${part.id}: no room between eave and top`);
  const ok = gabled(ctx, a, {
    w: part.w,
    sOut: part.depth_m,
    yFace: 0,
    yE: ys[0],
    yR: ys[1],
    wing: true,
    wall: rgb(ctx.finishes.wall.color),
    roof: rgb(ctx.finishes.roof.color),
    max: ctx.frame.W + ctx.frame.D,
  });
  if (!ok) ctx.issue("cross_gable_no_roof", `cross gable ${part.id}: its ridge never meets the main roof`);
};
