// Level 1 of a house: a window, door or garage door drawn as one flat card in the wall plane, with no trim,
// bars, sidelights, shutters or sills. Seen from 60 to 150 m, that is all the eye can tell apart.
import { placeOnWall } from "../frame";
import { glassAt, rgb } from "../materials";
import { skirt } from "./garage-door";
import { placeHosted } from "./place";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

const OFF = WALL_OFFSET_M * 4;

export const windowCard: Builder<"window"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok) return;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  ctx.mesh.rectGradient(
    at,
    placed.tangent,
    placed.normal,
    OFF,
    part.w / 2,
    placed.y0,
    placed.y1,
    glassAt(0),
    glassAt(1),
  );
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
  // A garage below grade keeps its foundation skirt, so the wall beside and above it has no gap.
  if (part.kind === "garage_door")
    skirt(part, ctx, placed, (a, b, ya, yb, color, o = OFF) => {
      if (b - a < 1e-6 || yb - ya < 1e-6) return;
      const m = (a + b) / 2;
      ctx.mesh.rect(
        [at[0] + placed.tangent[0] * m, at[1] + placed.tangent[1] * m],
        placed.tangent,
        placed.normal,
        o,
        (b - a) / 2,
        ya,
        yb,
        color,
      );
    });
};
