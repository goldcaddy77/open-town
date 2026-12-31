// A window: trim, glass and, when mulled, a bar between each unit. It is drawn in the wall plane found by
// `placeHosted`, so it sits on the real wall wherever the footprint turns, or on a bay's face when it lies
// on a bay. `lites` is the glass pattern as "upper/lower" lites per sash (`6/6`), or one number for a
// window of one pane field; shutters sit outside the trim (see `shutters.ts`).
import { vertexShade } from "../../materials";
import { glassAt, rgb } from "../materials";
import type { P3 } from "../mesh";
import { placeHosted } from "./place";
import { drawShutters } from "./shutters";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const FRAME_M = 0.07;
/** Width of the shaded band inside the frame, metres. */
const REVEAL_M = 0.04;
const SILL_M = 0.04;
/** How far the frame stands in front of the glass, metres: deep enough to cast a shadow of its own. */
export const FRAME_DEPTH_M = 0.045;
const MUNTIN_HALF_M = 0.008;
const RAIL_HALF_M = 0.02;
/** Mullions, rails and muntins stand this far off the glass, metres: in the sash plane, not in the frame's. */
const BAR_DEPTH_M = 0.008;

/** `6/6` to `[6, 6]`, `9` to `[9]`; null when it is neither. */
export function parseLites(s: string | undefined): number[] | null {
  if (!s) return null;
  const m = /^(\d{1,2})(?:\/(\d{1,2}))?$/.exec(s.trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] === undefined ? undefined : Number(m[2]);
  if (a < 1 || (b !== undefined && b < 1)) return null;
  return b === undefined ? [a] : [a, b];
}

/** Columns and rows for `n` lites in a sash: as square as it gets, wider than high. */
export function litesGrid(n: number): { cols: number; rows: number } {
  const rows = Math.max(1, Math.floor(Math.sqrt(n)));
  return { cols: Math.ceil(n / rows), rows };
}

export const window: Builder<"window"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok) return ctx.issue(`window_${placed.code}`, `window ${part.id}: ${placed.message}`);
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const { normal, tangent, y0, y1 } = placed;
  const half = part.w / 2;
  const trim = rgb(ctx.finishes[part.finish].color);
  // The glass sits in the wall plane; trim and sill stand FRAME_DEPTH_M in front of it, and the bars a few millimetres, so a sunlit
  // window throws a shadow under its head and beside its jamb. (The far levels draw flat cards instead.)
  const off = WALL_OFFSET_M * 4;
  const front = off + FRAME_DEPTH_M;
  const inset = part.trim ? Math.min(FRAME_M, half / 3, part.h / 3) : 0;
  // A raised piece: its front at `top`, and four return faces back to `off`, so no light or eye gets behind it.
  const slab = (s: number, hw: number, a: number, b: number, top: number) => {
    const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
    ctx.mesh.rect(c, tangent, normal, top, hw, a, b, trim);
    const p = (t: number, y: number, d: number): P3 => [
      c[0] + tangent[0] * t + normal[0] * d,
      y,
      c[1] + tangent[1] * t + normal[1] * d,
    ];
    const side = (t: number, out: number) =>
      ctx.mesh.quad(
        p(t, a, off),
        p(t, a, top),
        p(t, b, top),
        p(t, b, off),
        [tangent[0] * out, 0, tangent[1] * out],
        trim,
      );
    side(-hw, -1);
    side(hw, 1);
    ctx.mesh.quad(p(-hw, b, off), p(hw, b, off), p(hw, b, top), p(-hw, b, top), [0, 1, 0], trim);
    ctx.mesh.quad(p(-hw, a, off), p(hw, a, off), p(hw, a, top), p(-hw, a, top), [0, -1, 0], trim);
  };
  if (inset > 0) {
    const mk = (s: number, hw: number, a: number, b: number) => slab(s, hw, a, b, front);
    mk(0, half, y1 - inset, y1);
    mk(0, half, y0, y0 + inset);
    mk(-(half - inset / 2), inset / 2, y0 + inset, y1 - inset);
    mk(half - inset / 2, inset / 2, y0 + inset, y1 - inset);
  }
  // Opaque sky glass: lighter toward the head. Nothing is ever seen through a window.
  const gy0 = y0 + inset;
  const gy1 = y1 - inset;
  const gh = half - inset;
  const reveal = Math.min(REVEAL_M, (gy1 - gy0) / 4, gh / 2);
  const dark = vertexShade({ intoReveal: reveal });
  const deep = (t: number): [number, number, number] => {
    const c = glassAt(t);
    return [c[0] * dark, c[1] * dark, c[2] * dark];
  };
  const head = (gy1 - gy0 - reveal) / (gy1 - gy0);
  const strip = (s: number, hw: number, a: number, b: number, lo: number, hi: number, shaded: boolean) => {
    const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
    const col = (t: number) => (shaded ? deep(t) : glassAt(t));
    ctx.mesh.rectGradient(c, tangent, normal, off, hw, a, b, col(lo), col(hi));
  };
  // The reveal: a shaded band inside the frame along the head and the left jamb, in the plane of the glass.
  strip(0, gh, gy1 - reveal, gy1, head, 1, true);
  strip(-gh + reveal / 2, reveal / 2, gy0, gy1 - reveal, 0, head, true);
  strip(reveal / 2, gh - reveal / 2, gy0, gy1 - reveal, 0, head, false);
  const bar = (s: number, hw: number, a: number, b: number) => {
    const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
    ctx.mesh.rect(c, tangent, normal, off + BAR_DEPTH_M, hw, a, b, trim);
  };
  for (let i = 1; i < part.units; i++)
    bar(-half + inset + ((part.w - 2 * inset) * i) / part.units, 0.015, y0 + inset, y1 - inset);
  if (part.lites !== undefined) {
    const lites = parseLites(part.lites);
    if (!lites)
      ctx.issue("window_lites_unreadable", `window ${part.id}: lites "${part.lites}" is not "6/6" or "9"`);
    else {
      // Two sashes meet at the middle rail; a single number is one field of glass.
      const top = y1 - inset;
      const bottom = y0 + inset;
      const mid = (top + bottom) / 2;
      const fields =
        lites.length === 2
          ? ([
              [mid, top, lites[0]!],
              [bottom, mid, lites[1]!],
            ] as const)
          : ([[bottom, top, lites[0]!]] as const);
      if (lites.length === 2) bar(0, half - inset, mid - RAIL_HALF_M, mid + RAIL_HALF_M);
      const unitW = (part.w - 2 * inset) / part.units;
      for (const [a, b, n] of fields) {
        const { cols, rows } = litesGrid(n);
        for (let u = 0; u < part.units; u++) {
          const left = -half + inset + unitW * u;
          for (let c = 1; c < cols; c++) bar(left + (unitW * c) / cols, MUNTIN_HALF_M, a, b);
        }
        for (let r = 1; r < rows; r++) {
          const y = a + ((b - a) * r) / rows;
          bar(0, half - inset, y - MUNTIN_HALF_M, y + MUNTIN_HALF_M);
        }
      }
    }
  }
  if (part.sill) slab(0, half + 0.03, y0 - SILL_M, y0, front);
  if (part.shutters) drawShutters(part, placed, ctx);
};
