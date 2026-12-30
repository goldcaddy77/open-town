// An overhanging floor: the band from `v` up by `h` stands `depth_m` out from the wall, over `u` to `u + w`.
// Front, the two returns, the underside (trim colour) and the top are drawn.

import { vertexShade } from "../../materials";
import { placeOnWall, type V2 } from "../frame";
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

export const overhang: Builder<"overhang"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`overhang_${placed.code}`, `overhang ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const half = part.w / 2;
  const wall = rgb(ctx.finishes.wall.color);
  // The underside is in shade, as every surface under an overhang is.
  const under = vertexShade({ underEave: 0 });
  const soffit = rgb(ctx.finishes.trim.color).map((c) => c * under) as [number, number, number];
  const at: V2 = [placed.centre[0], placed.centre[2]];
  const p = (s: number, d: number, y: number): P3 => [
    at[0] + tangent[0] * s + normal[0] * d,
    y,
    at[1] + tangent[1] * s + normal[1] * d,
  ];
  const d0 = WALL_OFFSET_M;
  const d1 = Math.max(part.depth_m, d0 + 0.001);
  const n: P3 = [normal[0], 0, normal[1]];
  const t: P3 = [tangent[0], 0, tangent[1]];
  ctx.mesh.quad(p(-half, d1, y0), p(half, d1, y0), p(half, d1, y1), p(-half, d1, y1), n, wall);
  ctx.mesh.quad(p(half, d0, y0), p(half, d1, y0), p(half, d1, y1), p(half, d0, y1), t, wall);
  ctx.mesh.quad(
    p(-half, d0, y0),
    p(-half, d1, y0),
    p(-half, d1, y1),
    p(-half, d0, y1),
    [-t[0], 0, -t[2]],
    wall,
  );
  ctx.mesh.quad(p(-half, d0, y0), p(half, d0, y0), p(half, d1, y0), p(-half, d1, y0), [0, -1, 0], soffit);
  ctx.mesh.quad(p(-half, d0, y1), p(half, d0, y1), p(half, d1, y1), p(-half, d1, y1), [0, 1, 0], wall);
};
