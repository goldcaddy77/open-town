// A chimney stack on a wall. It rises `h` metres above the ridge: the top is the roof's measured top plus
// `h`. It is the one part that may stand past the measured top, since the top is the roof's.
// With `in_m` the stack stands inside the roof instead: centred that far behind the wall, it starts just under
// the roof at its own place, and nothing is drawn on the wall or in the rooms.
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import { anchor, planAt, pointAt } from "./anchor";
import type { Builder } from "./types";

const MATERIALS: Record<string, string> = {
  brick: "#8a4b3c",
  stone: "#8d8a84",
  stucco: "#d8d2c4",
  block: "#9a9a96",
};
/** How far the stack stands out from the wall, and its greatest depth. */
const OUT_M = 0.3;
const MAX_DEPTH_M = 0.9;
/** How far under the roof surface an inside stack starts, so no gap shows under it. */
const BASE_UNDER_M = 0.1;

export const chimney: Builder<"chimney"> = (part, ctx) => {
  const a = anchor(ctx, part);
  if (!a) return;
  const color = rgb(MATERIALS[part.material ?? "brick"] ?? MATERIALS.brick!);
  const hw = part.w / 2;
  const s1 = OUT_M;
  const s0 = Math.min(-0.05, OUT_M - Math.min(part.w, MAX_DEPTH_M));
  const y1 = ctx.top_m + part.h;
  const m = ctx.mesh;
  if (part.in_m !== undefined) return inside(part, ctx, a, color, y1);
  const out = (k: number): [number, number, number] => [a.t[0] * k, 0, a.t[1] * k];
  m.quad(
    pointAt(a, s1, -hw, 0),
    pointAt(a, s1, hw, 0),
    pointAt(a, s1, hw, y1),
    pointAt(a, s1, -hw, y1),
    [a.n[0], 0, a.n[1]],
    color,
  );
  m.quad(
    pointAt(a, s0, -hw, 0),
    pointAt(a, s0, hw, 0),
    pointAt(a, s0, hw, y1),
    pointAt(a, s0, -hw, y1),
    [-a.n[0], 0, -a.n[1]],
    color,
  );
  for (const k of [-1, 1])
    m.quad(
      pointAt(a, s0, k * hw, 0),
      pointAt(a, s1, k * hw, 0),
      pointAt(a, s1, k * hw, y1),
      pointAt(a, s0, k * hw, y1),
      out(k),
      color,
    );
  m.quad(
    pointAt(a, s0, -hw, y1),
    pointAt(a, s1, -hw, y1),
    pointAt(a, s1, hw, y1),
    pointAt(a, s0, hw, y1),
    [0, 1, 0],
    color,
  );
};

/** A stack through the roof: square in plan (its width on both sides), four faces and a cap, no floor. */
function inside(
  part: Parameters<Builder<"chimney">>[0],
  ctx: Parameters<Builder<"chimney">>[1],
  a: NonNullable<ReturnType<typeof anchor>>,
  color: [number, number, number],
  y1: number,
) {
  const hw = part.w / 2;
  const s0 = -part.in_m!;
  // Corners as (outward from the wall, along the wall), going round.
  const corners: [number, number][] = [
    [s0 - hw, -hw],
    [s0 - hw, hw],
    [s0 + hw, hw],
    [s0 + hw, -hw],
  ];
  const lowest = Math.min(...corners.map(([c, l]) => ctx.roof.height(planAt(a, c, l)))) - BASE_UNDER_M;
  if (lowest >= y1 - 0.1)
    return ctx.issue("chimney_below_roof", `chimney ${part.id}: the roof is above its top`);
  const y0 = Math.max(0, lowest);
  corners.forEach(([ps, pl], i) => {
    const [qs, ql] = corners[(i + 1) % 4]!;
    // The face looks away from the stack's centre.
    const ds = (ps + qs) / 2 - s0;
    const dl = (pl + ql) / 2;
    ctx.mesh.quad(
      pointAt(a, ps, pl, y0),
      pointAt(a, qs, ql, y0),
      pointAt(a, qs, ql, y1),
      pointAt(a, ps, pl, y1),
      [a.n[0] * ds + a.t[0] * dl, 0, a.n[1] * ds + a.t[1] * dl],
      color,
    );
  });
  const [c0, c1, c2, c3] = corners.map(([c, l]) => pointAt(a, c, l, y1)) as [P3, P3, P3, P3];
  ctx.mesh.quad(c0, c1, c2, c3, [0, 1, 0], color);
}
