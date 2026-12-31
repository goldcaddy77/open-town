// A solar panel: one dark sheet lying just above the main roof, along the slope. `u` and `w` run along the wall
// under the slope; `in_m` is how far its lower edge stands behind the wall and `depth_m` its length, both in plan.
// Where the roof has no slope there (flat, the top cap, a crease, or past the roof), nothing is drawn and it is listed.
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import { anchor, planAt } from "./anchor";
import type { Builder } from "./types";

const PANEL = rgb("#161b2e");
/** How high the sheet floats above the roof, metres. */
const LIFT_M = 0.06;
/** The least rise over run that counts as a slope, and how far the panel's middle may stray from a flat sheet. */
const MIN_SLOPE = 0.05;
const FLAT_TOL_M = 0.02;

export const solar: Builder<"solar"> = (part, ctx) => {
  const none = (why: string) => ctx.issue("solar_no_slope", `solar ${part.id}: ${why}`);
  if (!ctx.roof.pitched) return none("the roof is flat");
  const a = anchor(ctx, part);
  if (!a) return;
  const hw = part.w / 2;
  const spots: [number, number][] = [
    [part.in_m, -hw],
    [part.in_m, hw],
    [part.in_m + part.depth_m, hw],
    [part.in_m + part.depth_m, -hw],
  ];
  const ys = spots.map(([s, l]) => ctx.roof.height(planAt(a, -s, l)));
  const mid = ctx.roof.height(planAt(a, -(part.in_m + part.depth_m / 2), 0));
  const flatMid = ys.reduce((t, y) => t + y, 0) / 4;
  const rise = (ys[2]! + ys[3]! - ys[0]! - ys[1]!) / 2;
  if (ys.some((y) => y > ctx.top_m - 1e-3) || rise / part.depth_m < MIN_SLOPE)
    return none("the roof has no slope there");
  if (Math.abs(mid - flatMid) > FLAT_TOL_M) return none("the roof bends under it");
  const [p0, p1, p2, p3] = spots.map(([s, l], i) => {
    const [x, z] = planAt(a, -s, l);
    return [x, ys[i]! + LIFT_M, z] as P3;
  }) as [P3, P3, P3, P3];
  ctx.mesh.quad(p0, p1, p2, p3, [0, 1, 0], PANEL);
};
