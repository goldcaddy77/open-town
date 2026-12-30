// A window: trim, glass and, when mulled, a bar between each unit. It is drawn in the wall plane found by
// `placeHosted`, so it sits on the real wall wherever the footprint turns, or on a bay's face when it lies
// on a bay. `lites` is the glass pattern as "upper/lower" lites per sash (`6/6`), or one number for a
// window of one pane field; shutters sit outside the trim (see `shutters.ts`).
import { vertexShade } from "../../materials";
import { glassAt, rgb } from "../materials";
import { placeHosted } from "./place";
import { drawShutters } from "./shutters";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const FRAME_M = 0.07;
/** Width of the shaded band inside the frame, metres. */
const REVEAL_M = 0.04;
const SILL_M = 0.04;
const MUNTIN_HALF_M = 0.008;
const RAIL_HALF_M = 0.02;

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
  // Parts do not stack behind one another: trim is four border strips around the glass, all in one plane.
  const off = WALL_OFFSET_M * 4;
  const inset = part.trim ? Math.min(FRAME_M, half / 3, part.h / 3) : 0;
  if (inset > 0) {
    const mk = (s: number, hw: number, a: number, b: number) => {
      const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
      ctx.mesh.rect(c, tangent, normal, off, hw, a, b, trim);
    };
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
    ctx.mesh.rect(c, tangent, normal, off * 2, hw, a, b, trim);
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
  if (part.sill) ctx.mesh.rect(at, tangent, normal, off, half + 0.03, y0 - SILL_M, y0, trim);
  if (part.shutters) drawShutters(part, placed, ctx);
};
