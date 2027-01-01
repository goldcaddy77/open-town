// A door: trim around a leaf in its finish, with glass in the leaf, glass sidelights beside it and a glass
// transom over it when the part says so. `w` is the whole unit including sidelights, so a part never
// reaches past the width it was described with. Everything lies in the wall plane found by `placeOnWall`.
import { placeOnWall } from "../frame";
import { glassAt, rgb } from "../materials";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const FRAME_M = 0.06;
const SIDELIGHT_M = 0.3;
const TRANSOM_M = 0.35;

export const door: Builder<"door"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`door_${placed.code}`, `door ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const half = part.w / 2;
  const trim = rgb(ctx.finishes.trim.color);
  const leafColor = rgb(ctx.finishes[part.finish].color);
  const off = WALL_OFFSET_M * 4;
  const rect = (a: number, b: number, ya: number, yb: number, color: [number, number, number], o = off) => {
    if (b - a < 1e-6 || yb - ya < 1e-6) return;
    const c: [number, number] = [at[0] + tangent[0] * ((a + b) / 2), at[1] + tangent[1] * ((a + b) / 2)];
    ctx.mesh.rect(c, tangent, normal, o, (b - a) / 2, ya, yb, color);
  };
  // Sky glass, lighter toward the head of the door; up close a room shows behind it.
  const glass = (a: number, b: number, ya: number, yb: number, o = off) => {
    if (b - a < 1e-6 || yb - ya < 1e-6) return;
    const c: [number, number] = [at[0] + tangent[0] * ((a + b) / 2), at[1] + tangent[1] * ((a + b) / 2)];
    const t = (y: number) => glassAt((y - y0) / (y1 - y0));
    // Its own pane: the room behind it has its floor at the door's threshold.
    ctx.mesh.beginPane([c[0], (ya + yb) / 2, c[1]], (b - a) / 2, (yb - ya) / 2, ya - y0 + 0.05);
    ctx.mesh.rectGradient(c, tangent, normal, o, (b - a) / 2, ya, yb, t(ya), t(yb));
    ctx.mesh.endPane();
  };
  const inset = Math.min(FRAME_M, half / 3, part.h / 3);
  // The frame: head, two jambs (a door has no sill).
  rect(-half, half, y1 - inset, y1, trim);
  rect(-half, -half + inset, y0, y1 - inset, trim);
  rect(half - inset, half, y0, y1 - inset, trim);
  const left = part.sidelights === "left" || part.sidelights === "both";
  const right = part.sidelights === "right" || part.sidelights === "both";
  const x0 = -half + inset;
  const x1 = half - inset;
  const sideM = Math.min(SIDELIGHT_M, (x1 - x0) / 4);
  const transomM = Math.min(TRANSOM_M, (y1 - inset - y0) / 3);
  const top = part.transom ? y1 - inset - transomM : y1 - inset;
  const bar = 0.03;
  // Each sidelight is glass, set off from the leaf by a bar of trim.
  const l0 = left ? x0 + sideM : x0;
  const l1 = right ? x1 - sideM : x1;
  if (left) {
    glass(x0, l0 - bar, y0, top);
    rect(l0 - bar, l0, y0, top, trim);
  }
  if (right) {
    glass(l1 + bar, x1, y0, top);
    rect(l1, l1 + bar, y0, top, trim);
  }
  rect(l0, l1, y0, top, leafColor);
  if (part.glass) glass(l0 + 0.08, l1 - 0.08, y0 + (top - y0) * 0.45, top - 0.1, off * 2);
  if (part.transom) {
    rect(x0, x1, top, top + bar, trim);
    glass(x0, x1, top + bar, y1 - inset);
  }
};
