// A box that stands on a wall: five faces (the back is against the wall). Used by lights, fixtures and plates.

import type { V2 } from "../frame";
import type { Mesher, P3 } from "../mesh";

type Rgb = [number, number, number];

/**
 * `at` is the box's centre on the wall (east, north), `half` its half width along `tangent`, `y0`..`y1` its
 * height and `depth` how far it stands out from `start` (metres off the wall).
 */
export function wallBox(
  mesh: Mesher,
  at: V2,
  tangent: V2,
  normal: V2,
  half: number,
  y0: number,
  y1: number,
  start: number,
  depth: number,
  color: Rgb,
) {
  const p = (s: number, d: number, y: number): P3 => [
    at[0] + tangent[0] * s + normal[0] * d,
    y,
    at[1] + tangent[1] * s + normal[1] * d,
  ];
  const d0 = start;
  const d1 = start + depth;
  const n: P3 = [normal[0], 0, normal[1]];
  const t: P3 = [tangent[0], 0, tangent[1]];
  mesh.quad(p(-half, d1, y0), p(half, d1, y0), p(half, d1, y1), p(-half, d1, y1), n, color);
  mesh.quad(p(-half, d0, y1), p(half, d0, y1), p(half, d1, y1), p(-half, d1, y1), [0, 1, 0], color);
  mesh.quad(p(-half, d0, y0), p(half, d0, y0), p(half, d1, y0), p(-half, d1, y0), [0, -1, 0], color);
  mesh.quad(p(half, d0, y0), p(half, d1, y0), p(half, d1, y1), p(half, d0, y1), t, color);
  mesh.quad(p(-half, d0, y0), p(-half, d1, y0), p(-half, d1, y1), p(-half, d0, y1), [-t[0], 0, -t[2]], color);
}
