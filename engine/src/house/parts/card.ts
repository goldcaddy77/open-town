// Level 1 of a house: a window, door or garage door drawn as one flat card in the wall plane, with no trim,
// bars, sidelights, shutters or sills. Seen from 60 to 150 m, that is all the eye can tell apart.
import { placeOnWall } from "../frame";
import { rgb } from "../materials";
import { placeHosted } from "./place";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const GLASS = rgb("#34414f");
const OFF = WALL_OFFSET_M * 4;

export const windowCard: Builder<"window"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok) return;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  ctx.mesh.rect(at, placed.tangent, placed.normal, OFF, part.w / 2, placed.y0, placed.y1, GLASS);
};

export const doorCard: Builder<"door" | "garage_door"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const colour = rgb(ctx.finishes[part.finish].color);
  ctx.mesh.rect(at, placed.tangent, placed.normal, OFF, part.w / 2, placed.y0, placed.y1, colour);
};
