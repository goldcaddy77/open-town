// Small solids for part builders. A part is drawn in its own frame: `x` along `u` (to the viewer's right),
// `y` up in metres above the building's base, `z` outward from the wall, with the origin on the wall at the
// part's centre. `Local` turns that into the (east, up, north) the mesher takes.

import type { V2 } from "../frame";
import type { Mesher, P3 } from "../mesh";

export interface Local {
  /** The wall point at the part's centre, east and north. */
  at: V2;
  /** Unit direction in which `u` grows, and the outward unit normal. */
  dir: V2;
  normal: V2;
}

export type Color = [number, number, number];

export const world = (l: Local, x: number, y: number, z: number): P3 => [
  l.at[0] + l.dir[0] * x + l.normal[0] * z,
  y,
  l.at[1] + l.dir[1] * x + l.normal[1] * z,
];

/** A convex hexahedron from eight local corners; bit 1 of an index is x, bit 2 is y, bit 4 is z. */
export function solid(mesh: Mesher, l: Local, c: readonly P3[], color: Color) {
  const w = c.map((p) => world(l, p[0], p[1], p[2]));
  const mid = w.reduce<P3>((s, p) => [s[0] + p[0] / 8, s[1] + p[1] / 8, s[2] + p[2] / 8], [0, 0, 0]);
  const faces = [
    [0, 1, 3, 2],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 2, 6, 4],
    [1, 3, 7, 5],
  ] as const;
  for (const f of faces) {
    const [a, b, d, e] = f.map((i) => w[i]!) as [P3, P3, P3, P3];
    const m: P3 = [
      (a[0] + b[0] + d[0] + e[0]) / 4,
      (a[1] + b[1] + d[1] + e[1]) / 4,
      (a[2] + b[2] + d[2] + e[2]) / 4,
    ];
    mesh.quad(a, b, d, e, [m[0] - mid[0], m[1] - mid[1], m[2] - mid[2]], color);
  }
}

/** An axis-aligned box in the part's frame. */
export function box(
  mesh: Mesher,
  l: Local,
  x: readonly [number, number],
  y: readonly [number, number],
  z: readonly [number, number],
  color: Color,
) {
  if (x[1] - x[0] < 1e-6 || y[1] - y[0] < 1e-6 || z[1] - z[0] < 1e-6) return;
  const c: P3[] = [];
  for (let i = 0; i < 8; i++) c.push([x[i & 1]!, y[(i >> 1) & 1]!, z[(i >> 2) & 1]!]);
  solid(mesh, l, c, color);
}

/** A square-section bar of side `t` between two local points: a rail, a baluster or a post. */
export function bar(mesh: Mesher, l: Local, a: P3, b: P3, t: number, color: Color) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0]!, d[1]!, d[2]!);
  if (len < 1e-6) return;
  const u = d.map((v) => v / len) as P3;
  // Sideways: across the bar and level when it can be; a plumb bar takes x.
  let s: P3 = [u[2]!, 0, -u[0]!];
  const sl = Math.hypot(s[0], s[2]);
  s = sl < 1e-3 ? [1, 0, 0] : [s[0] / sl, 0, s[2] / sl];
  const up: P3 = [u[1]! * s[2] - u[2]! * s[1], u[2]! * s[0] - u[0]! * s[2], u[0]! * s[1] - u[1]! * s[0]];
  const c: P3[] = [];
  for (let i = 0; i < 8; i++) {
    const e = i & 1 ? b : a;
    const si = (i & 2 ? 0.5 : -0.5) * t;
    const ui = (i & 4 ? 0.5 : -0.5) * t;
    c.push([e[0] + s[0] * si + up[0] * ui, e[1] + s[1] * si + up[1] * ui, e[2] + s[2] * si + up[2] * ui]);
  }
  solid(mesh, l, c, color);
}

/** The frame of a part placed on a wall. `tangent` may run against `u`: `dir` always runs with it. */
export function localOf(
  placed: { centre: [number, number, number]; normal: V2; tangent: V2 },
  uDir: V2,
): Local {
  const along = placed.tangent[0] * uDir[0] + placed.tangent[1] * uDir[1];
  const dir: V2 = along >= 0 ? placed.tangent : [-placed.tangent[0], -placed.tangent[1]];
  return { at: [placed.centre[0], placed.centre[2]], dir, normal: placed.normal };
}

/**
 * A railing along a straight edge at constant height, in the part's frame: top and bottom rail, balusters
 * no further apart than `gap`, and a post at each end.
 */
export function railLine(
  mesh: Mesher,
  l: Local,
  a: readonly [number, number],
  b: readonly [number, number],
  floorY: number,
  height: number,
  color: Color,
  gap = 0.14,
) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6) return;
  const at = (s: number, y: number): P3 => [
    a[0] + ((b[0] - a[0]) * s) / len,
    y,
    a[1] + ((b[1] - a[1]) * s) / len,
  ];
  bar(mesh, l, at(0, floorY + height), at(len, floorY + height), 0.06, color);
  bar(mesh, l, at(0, floorY + 0.1), at(len, floorY + 0.1), 0.04, color);
  const n = Math.max(1, Math.ceil(len / gap));
  for (let i = 0; i <= n; i++)
    bar(
      mesh,
      l,
      at((len * i) / n, i === 0 || i === n ? floorY : floorY + 0.1),
      at((len * i) / n, floorY + height),
      i === 0 || i === n ? 0.09 : 0.025,
      color,
    );
}
