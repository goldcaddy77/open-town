// A bay: a projection from the wall at `u`, `w` wide at the wall, `h` high from `v`, `depth_m` out. Three
// shapes: `square` (a box), `canted` (angled sides, 45 degrees) and `round` (a bow, six facets). Faces are in
// the wall colour, the top is in the roof colour. Parts on a bay's faces resolve to the face (see `place.ts`).
import { placeOnWall, sideAxes, type V2 } from "../frame";
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import type { Builder } from "./types";

type SD = [number, number];
const BOW_FACETS = 6;

/** The bay's outline from its left end at the wall to its right end, as `[s, d]`: along the wall and out from it. */
export function bayOutline(form: "square" | "canted" | "round", w: number, depth: number): SD[] {
  if (form === "square")
    return [
      [0, 0],
      [0, depth],
      [w, depth],
      [w, 0],
    ];
  if (form === "canted") {
    // Angled sides turn through 45 degrees, unless the bay is too narrow for that.
    const run = Math.min(depth, w / 3);
    return [
      [0, 0],
      [run, depth],
      [w - run, depth],
      [w, 0],
    ];
  }
  const pts: SD[] = [];
  for (let k = 0; k <= BOW_FACETS; k++) {
    const t = (Math.PI * k) / BOW_FACETS;
    pts.push([(w / 2) * (1 - Math.cos(t)), depth * Math.sin(t)]);
  }
  return pts;
}

/** The faces of the outline, each from `a` to `b`. */
export function bayFaces(form: "square" | "canted" | "round", w: number, depth: number) {
  const pts = bayOutline(form, w, depth);
  return pts.slice(1).map((b, i) => ({ a: pts[i]!, b }));
}

export const bay: Builder<"bay"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`bay_${placed.code}`, `bay ${part.id}: ${placed.message}`);
  const { normal, y0, y1 } = placed;
  const t0 = placed.tangent;
  // `u` grows against the wall's tangent on some sides: face `s` along `u`.
  const dir = sideAxes(ctx.frame, part.side).dir;
  const tangent: V2 = t0[0] * dir[0] + t0[1] * dir[1] >= 0 ? t0 : [-t0[0], -t0[1]];
  const at = (s: number, d: number): V2 => [
    placed.centre[0] + tangent[0] * (s - part.w / 2) + normal[0] * d,
    placed.centre[2] + tangent[1] * (s - part.w / 2) + normal[1] * d,
  ];
  const wallColor = rgb(ctx.finishes.wall.color);
  const roofColor = rgb(ctx.finishes.roof.color);
  const pts = bayOutline(part.form, part.w, part.depth_m);
  const world = (p: SD, y: number): P3 => {
    const q = at(p[0], p[1]);
    return [q[0], y, q[1]];
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    // Outward is away from the middle of the bay, at the wall.
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    let nx = ey / len;
    let ny = -ex / len;
    if (nx * ((a[0] + b[0]) / 2 - part.w / 2) + ny * ((a[1] + b[1]) / 2) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const out: P3 = [tangent[0] * nx + normal[0] * ny, 0, tangent[1] * nx + normal[1] * ny];
    ctx.mesh.quad(world(a, y0), world(b, y0), world(b, y1), world(a, y1), out, wallColor);
  }
  for (let i = 2; i < pts.length; i++) {
    ctx.mesh.tri(world(pts[0]!, y1), world(pts[i - 1]!, y1), world(pts[i]!, y1), [0, 1, 0], roofColor);
    ctx.mesh.tri(world(pts[0]!, y0), world(pts[i - 1]!, y0), world(pts[i]!, y0), [0, -1, 0], wallColor);
  }
};
