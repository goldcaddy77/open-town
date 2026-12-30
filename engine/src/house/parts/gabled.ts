// A gabled volume that meets the main roof: a cross gable, or a gabled dormer. Its ridge and its eave
// lines run inward until the main roof reaches them, so the valley lies on the roof and there is no gap.
import { type Axis, meet, planAt, pointAt } from "./anchor";
import type { PartCtx } from "./types";

export interface Gabled {
  /** Width across, metres. */
  w: number;
  /** Where the outer face stands, metres outward from the wall plane (negative: set back into the roof). */
  sOut: number;
  /** Bottom of the face, and eave and ridge heights above the base. */
  yFace: number;
  yE: number;
  yR: number;
  /** A projecting wing: side walls are drawn from the ground to the eave, between the face and the wall. */
  wing: boolean;
  wall: [number, number, number];
  roof: [number, number, number];
  /** The most the volume may run back into the roof, metres. */
  max: number;
}

/** Draws it and returns true; or returns false, drawing nothing, when the roof is never met. */
export function gabled(ctx: PartCtx, a: Axis, g: Gabled): boolean {
  const h = g.w / 2;
  const s0 = meet(ctx, a, 0, () => g.yR, g.max);
  if (s0 === null) return false;
  const sl: number[] = [];
  for (const k of [-1, 1]) {
    const m = meet(ctx, a, k * h, () => g.yE, g.max);
    if (m === null) return false;
    sl.push(m);
  }
  if (!g.wing) {
    // A set-back face must stand in front of where the roof meets its ridge and eave lines, on the roof.
    const face = -g.sOut;
    if (s0 <= face + 1e-3 || sl.some((s) => s <= face + 1e-3)) return false;
    if (g.yFace > ctx.roof.height(planAt(a, g.sOut, 0)) + 1e-3) return false;
    for (const k of [-1, 1]) if (g.yFace > ctx.roof.height(planAt(a, g.sOut, k * h)) + 1e-3) return false;
  }
  const out: [number, number, number] = [a.n[0], 0, a.n[1]];
  const side = (k: number): [number, number, number] => [a.t[0] * k, 0, a.t[1] * k];
  const m = ctx.mesh;
  m.quad(
    pointAt(a, g.sOut, -h, g.yFace),
    pointAt(a, g.sOut, h, g.yFace),
    pointAt(a, g.sOut, h, g.yE),
    pointAt(a, g.sOut, -h, g.yE),
    out,
    g.wall,
  );
  m.tri(pointAt(a, g.sOut, -h, g.yE), pointAt(a, g.sOut, h, g.yE), pointAt(a, g.sOut, 0, g.yR), out, g.wall);
  const sA = g.wing ? 0 : g.sOut;
  [-1, 1].forEach((k, i) => {
    const yA = ctx.roof.height(planAt(a, sA, k * h));
    if (g.wing && g.sOut > 0)
      m.quad(
        pointAt(a, g.sOut, k * h, 0),
        pointAt(a, 0, k * h, 0),
        pointAt(a, 0, k * h, g.yE),
        pointAt(a, g.sOut, k * h, g.yE),
        side(k),
        g.wall,
      );
    // The notch between the eave line and the roof beside the volume.
    if (g.yE - yA > 1e-3)
      m.tri(
        pointAt(a, sA, k * h, g.yE),
        pointAt(a, -sl[i]!, k * h, g.yE),
        pointAt(a, sA, k * h, yA),
        side(k),
        g.wall,
      );
    m.quad(
      pointAt(a, g.sOut, k * h, g.yE),
      pointAt(a, g.sOut, 0, g.yR),
      pointAt(a, -s0, 0, g.yR),
      pointAt(a, -sl[i]!, k * h, g.yE),
      [side(k)[0], 1, side(k)[2]],
      g.roof,
    );
  });
  return true;
}

/** `[eave, ridge]` heights of a volume whose eave stands at `yE0` and whose ridge at `yR0`, never past the top. */
export function capped(ctx: PartCtx, yE0: number, yR0: number): [number, number] | null {
  const yR = Math.min(yR0, ctx.top_m);
  const yE = Math.min(yE0, yR - 0.1);
  return yR - yE >= 0.1 - 1e-9 && yE > 0 ? [yE, yR] : null;
}
