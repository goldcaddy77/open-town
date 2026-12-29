// A house number plate: a flat plate, `w` by `h` metres, with a border and a face. The digits are not drawn
// (the part says nothing of them): the plate marks the place.
import { rgb } from "../materials";
import { placeHosted } from "./place";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const BORDER = rgb("#22262b");
const FACE = rgb("#f2f0e8");

export const number_plate: Builder<"number_plate"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok)
    return ctx.issue(`number_plate_${placed.code}`, `number plate ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const off = WALL_OFFSET_M * 4;
  const m = Math.min(0.02, part.w / 6, part.h / 6);
  ctx.mesh.rect(at, tangent, normal, off, part.w / 2, y0, y1, BORDER);
  ctx.mesh.rect(at, tangent, normal, off * 2, part.w / 2 - m, y0 + m, y1 - m, FACE);
};
