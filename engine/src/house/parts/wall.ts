// A described side's wall, in its finish colour, over the blank the shell leaves there. Every footprint
// edge that faces the side's way is covered, so a jog in the wall is covered too.
import { FACING, sideAxes, wallAt } from "../frame";
import { rgb } from "../materials";
import type { Builder } from "./types";

/** Clear of the shell, so the two never fight; windows sit further out. */
export const WALL_OFFSET_M = 0.004;

export const wall: Builder<"wall"> = (part, { frame, finishes, mesh, wall_height_m, span, owns }) => {
  const { m, dir, origin } = sideAxes(frame, part.side);
  const color = rgb(finishes[part.finish].color);
  const r = frame.ring;
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!;
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    // Either winding: take the normal that points the side's way, and cover the edge only if it is that way.
    const n: [number, number] = [dy / len, -dx / len];
    const facing = n[0] * m[0] + n[1] * m[1];
    if (Math.abs(facing) < FACING) return;
    const out: [number, number] = facing > 0 ? n : [-n[0], -n[1]];
    // Only the home's own share of the side: clip the edge to its span along `u`.
    const along = (pt: readonly number[]) => (pt[0]! - origin[0]) * dir[0] + (pt[1]! - origin[1]) * dir[1];
    const t = [0, len];
    const tan: [number, number] = [dx / len, dy / len];
    if (span) {
      const u0 = along(p);
      const rate = tan[0] * dir[0] + tan[1] * dir[1];
      const a = (span[0] - u0) / rate;
      const b = (span[1] - u0) / rate;
      t[0] = Math.max(0, Math.min(a, b));
      t[1] = Math.min(len, Math.max(a, b));
      if (t[1]! - t[0]! < 1e-3) return;
    }
    const c = (t[0]! + t[1]!) / 2;
    // Only an edge the ray from this side reaches first: an occluded inner return of a notch is not on the side.
    const cm: [number, number] = [p[0] + tan[0] * c, p[1] + tan[1] * c];
    if (wallAt(frame, part.side, along(cm))?.edge !== i) return;
    // A left or right edge may be a neighbour's protruding wing: skip what belongs to another home.
    if (!owns(cm, out)) return;
    mesh.rect(
      [p[0] + tan[0] * c, p[1] + tan[1] * c],
      tan,
      out,
      WALL_OFFSET_M,
      (t[1]! - t[0]!) / 2,
      0,
      wall_height_m,
      color,
    );
  });
};
