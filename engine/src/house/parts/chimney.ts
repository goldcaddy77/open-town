// A chimney stack on a wall. It rises `h` metres above the ridge: the top is the roof's measured top plus
// `h`. It is the one part that may stand past the measured top, since the top is the roof's.
import { rgb } from "../materials";
import { anchor, pointAt } from "./anchor";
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

export const chimney: Builder<"chimney"> = (part, ctx) => {
  const a = anchor(ctx, part);
  if (!a) return;
  const color = rgb(MATERIALS[part.material ?? "brick"] ?? MATERIALS.brick!);
  const hw = part.w / 2;
  const s1 = OUT_M;
  const s0 = Math.min(-0.05, OUT_M - Math.min(part.w, MAX_DEPTH_M));
  const y1 = ctx.top_m + part.h;
  const m = ctx.mesh;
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
