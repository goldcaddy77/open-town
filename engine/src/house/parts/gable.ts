// A gable end's treatment: rake boards along the slopes, cornice returns at the eave ends, and a vent.
import { rgb } from "../materials";
import { anchor, pointAt } from "./anchor";
import { capped } from "./gabled";
import type { Builder } from "./types";

const BOARD_M = 0.12;
const OUT_M = 0.03;
const RETURN_M = 0.3;

export const gable: Builder<"gable"> = (part, ctx) => {
  const a = anchor(ctx, part);
  if (!a) return;
  const base = ctx.first_floor_m + part.v;
  const ys = capped(ctx, base, base + part.h);
  if (!ys) return ctx.issue("gable_too_low", `gable ${part.id}: no room under the top`);
  const [yE, yR] = ys;
  const trim = rgb(ctx.finishes.trim.color);
  const hw = part.w / 2;
  const ret = Math.min(RETURN_M, hw);
  const vw = Math.min(0.2, hw * 0.4);
  const m = ctx.mesh;
  const out: [number, number, number] = [a.n[0], 0, a.n[1]];
  for (const k of [-1, 1])
    m.quad(
      pointAt(a, OUT_M, k * hw, yE),
      pointAt(a, OUT_M, 0, yR),
      pointAt(a, OUT_M, 0, yR - BOARD_M),
      pointAt(a, OUT_M, k * hw, yE - BOARD_M),
      out,
      trim,
    );
  if (part.returns)
    for (const k of [-1, 1])
      m.quad(
        pointAt(a, OUT_M, k * hw, yE - BOARD_M),
        pointAt(a, OUT_M, k * (hw - ret), yE - BOARD_M),
        pointAt(a, OUT_M, k * (hw - ret), yE - 2 * BOARD_M),
        pointAt(a, OUT_M, k * hw, yE - 2 * BOARD_M),
        out,
        trim,
      );
  if (part.vent) {
    const y = yE + (yR - yE) * 0.3;
    m.quad(
      pointAt(a, OUT_M, -vw, y),
      pointAt(a, OUT_M, vw, y),
      pointAt(a, OUT_M, vw, y + 0.5 * (yR - yE) * 0.5),
      pointAt(a, OUT_M, -vw, y + 0.5 * (yR - yE) * 0.5),
      out,
      [0.04, 0.04, 0.04],
    );
  }
};
