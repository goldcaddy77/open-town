// A dormer: a face that stands where the roof reaches its sill, with a gabled or shed roof that runs back
// until the main roof meets it.
import { rgb } from "../materials";
import { anchor, meet, planAt, pointAt } from "./anchor";
import { capped, gabled } from "./gabled";
import type { Builder } from "./types";

/** Pitch of a shed dormer's roof, rise per metre run. */
const SHED_RISE = 0.2;

export const dormer: Builder<"dormer"> = (part, ctx) => {
  if (!ctx.roof.pitched) return ctx.issue("dormer_flat_roof", `dormer ${part.id}: the roof is flat`);
  if (part.form !== "gable" && part.form !== "shed")
    return ctx.issue("dormer_form", `dormer ${part.id}: form ${part.form} is not drawn`);
  const a = anchor(ctx, part);
  if (!a) return;
  const wall = rgb(ctx.finishes.wall.color);
  const roof = rgb(ctx.finishes.roof.color);
  const sill = ctx.first_floor_m + part.v;
  const max = part.depth_m ?? ctx.frame.W + ctx.frame.D;
  // The face stands where the roof reaches the sill.
  const face = meet(ctx, a, 0, () => sill, ctx.frame.W + ctx.frame.D);
  if (face === null)
    return ctx.issue("dormer_off_roof", `dormer ${part.id}: the roof never reaches its sill`);
  if (part.form === "gable") {
    const ys = capped(ctx, sill + part.h, sill + part.h + 0.3 * part.w);
    if (!ys || ys[0] <= sill + 0.1)
      return ctx.issue("dormer_over_top", `dormer ${part.id}: no room under the top`);
    const ok = gabled(ctx, a, {
      w: part.w,
      sOut: -face,
      yFace: sill,
      yE: ys[0],
      yR: ys[1],
      wing: false,
      wall,
      roof,
      max: face + max,
    });
    if (!ok) ctx.issue("dormer_no_roof", `dormer ${part.id}: its ridge never meets the main roof`);
    return;
  }
  const y1 = Math.min(sill + part.h, ctx.top_m - 0.1);
  if (y1 <= sill + 0.1) return ctx.issue("dormer_over_top", `dormer ${part.id}: no room under the top`);
  const h = part.w / 2;
  // The roof must be met along both cheeks, not just the centre line.
  const ks = [-1, 1];
  const back: number[] = [];
  for (const k of ks) {
    const b = meet(ctx, a, k * h, (s) => y1 + SHED_RISE * Math.max(0, s - face), face + max);
    if (b === null || b <= face + 1e-3 || sill > ctx.roof.height(planAt(a, -face, k * h)) + 1e-3)
      return ctx.issue("dormer_no_roof", `dormer ${part.id}: its roof never meets the main roof`);
    back.push(b);
  }
  const yb = back.map((b) => Math.min(ctx.top_m, y1 + SHED_RISE * (b - face)));
  const m = ctx.mesh;
  const out: [number, number, number] = [a.n[0], 0, a.n[1]];
  m.quad(
    pointAt(a, -face, -h, sill),
    pointAt(a, -face, h, sill),
    pointAt(a, -face, h, y1),
    pointAt(a, -face, -h, y1),
    out,
    wall,
  );
  ks.forEach((k, i) => {
    m.tri(
      pointAt(a, -face, k * h, sill),
      pointAt(a, -face, k * h, y1),
      pointAt(a, -back[i]!, k * h, yb[i]!),
      [a.t[0] * k, 0, a.t[1] * k],
      wall,
    );
  });
  m.quad(
    pointAt(a, -face, -h, y1),
    pointAt(a, -face, h, y1),
    pointAt(a, -back[1]!, h, yb[1]!),
    pointAt(a, -back[0]!, -h, yb[0]!),
    [0, 1, 0],
    roof,
  );
};
