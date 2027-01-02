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
/** A room's floor lies this far below a window's lower edge, metres (less where the window starts lower). */
const SILL_ABOVE_FLOOR_M = 0.9;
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
  // window throws a shadow under its head and beside its jamb. (The far levels draw flat cards instead, and a phone draws every piece flat.)
  const off = WALL_OFFSET_M * 4;
  const front = off + FRAME_DEPTH_M;
  const inset = part.trim ? Math.min(FRAME_M, half / 3, part.h / 3) : 0;
  // On a phone every piece is one flat face in the glass's plane, as before the raised frames: the frame casts
  // no shadow there. On a desktop each piece stands at `front`, with the faces on the frame's outer edge.
  const flat = ctx.lowPower;
  const depth = flat ? off : front;
  const at3 = (s: number, y: number, d: number): P3 => [
    at[0] + tangent[0] * s + normal[0] * d,
    y,
    at[1] + tangent[1] * s + normal[1] * d,
  ];
  // A return face from the wall (`off`) out to `front` along an edge, its `out` side facing away from the piece.
  const wall = (s0: number, y0_: number, s1: number, y1_: number, out: P3) =>
    ctx.mesh.quad(at3(s0, y0_, off), at3(s1, y1_, off), at3(s1, y1_, front), at3(s0, y0_, front), out, trim);
  const tangent3: P3 = [tangent[0], 0, tangent[1]];
  const raise = (s: number, hw: number, a: number, b: number) => {
    const c: [number, number] = [at[0] + tangent[0] * s, at[1] + tangent[1] * s];
    ctx.mesh.rect(c, tangent, normal, depth, hw, a, b, trim);
  };
  if (inset > 0) {
    // Four strips that meet at their corners, with no face between them.
    raise(0, half, y1 - inset, y1);
    raise(0, half, y0, y0 + inset);
    raise(-(half - inset / 2), inset / 2, y0 + inset, y1 - inset);
    raise(half - inset / 2, inset / 2, y0 + inset, y1 - inset);
    if (!flat) {
      // The frame's outer edge: down each side and over the head. Its lower edge is the sill's, or its own with no sill.
      wall(-half, y0, -half, y1, [-tangent[0], 0, -tangent[1]]);
      wall(half, y0, half, y1, [tangent[0], 0, tangent[1]]);
      wall(-half, y1, half, y1, [0, 1, 0]);
      if (!part.sill) wall(-half, y0, half, y0, [0, -1, 0]);
    }
  }
  // Sky glass, lighter toward the head. Up close the pane also shows a room and the sky in it (`render/window-glass`).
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
    // The clear glass is tagged as this window's pane; the shaded reveal band is not, so it keeps its dark paint.
    if (!shaded)
      ctx.mesh.beginPane(
        [at[0], (gy0 + gy1) / 2, at[1]],
        gh,
        (gy1 - gy0) / 2,
        Math.min(SILL_ABOVE_FLOOR_M, gy0),
      );
    ctx.mesh.rectGradient(c, tangent, normal, off, hw, a, b, col(lo), col(hi));
    ctx.mesh.endPane();
  };
  if (flat) {
    // The reveal: a shaded band inside the frame along the head and the left jamb, in the plane of the glass.
    strip(0, gh, gy1 - reveal, gy1, head, 1, true);
    strip(-gh + reveal / 2, reveal / 2, gy0, gy1 - reveal, 0, head, true);
    strip(reveal / 2, gh - reveal / 2, gy0, gy1 - reveal, 0, head, false);
  } else {
    // A raised frame has a real reveal: its inner faces below close the opening from the glass out to the trim, and the glass is one field.
    strip(0, gh, gy0, gy1, 0, 1, false);
    if (inset > 0) {
      wall(-gh, gy0, -gh, gy1, tangent3);
      wall(gh, gy0, gh, gy1, [-tangent[0], 0, -tangent[1]]);
      wall(-gh, gy1, gh, gy1, [0, -1, 0]);
      wall(-gh, gy0, gh, gy0, [0, 1, 0]);
    }
  }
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
  if (part.sill) {
    const sh = half + 0.03;
    raise(0, sh, y0 - SILL_M, y0);
    if (!flat) {
      // Its underside is in view from the street. Under a frame the sill's ends and top are left out (the frame's own faces
      // close the opening and the ends are 3 cm past it); with no frame above it they are in view too.
      wall(-sh, y0 - SILL_M, sh, y0 - SILL_M, [0, -1, 0]);
      if (inset === 0) {
        wall(-sh, y0 - SILL_M, -sh, y0, [-tangent[0], 0, -tangent[1]]);
        wall(sh, y0 - SILL_M, sh, y0, [tangent[0], 0, tangent[1]]);
        wall(-sh, y0, sh, y0, [0, 1, 0]);
      }
    }
  }
  if (part.shutters) drawShutters(part, placed, ctx);
};
