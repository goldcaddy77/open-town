// The car never drives into a square whose street and house walls are not drawn yet. The engine draws the streets
// ahead of a fast rider (`ctx.map.lookAhead`); until one is in, the car slows and stops at its edge.
import { BODY } from "./body";
import type { Pose } from "./drive";

/** The braking the stopping distance is worked out with, metres a second squared: well under what their brake gives. */
export const SAFE_BRAKE_MPS2 = 15;
/** Clear space kept past the nose, metres. */
export const MARGIN_M = 3;
/** How far apart the points looked at along the way are, metres: under the narrowest square's edge to edge. */
export const STEP_M = 5;
/** The one frame the car rolls on before the brake has its say, seconds. */
const LAG_S = 0.1;

/** The points ahead of the car along one heading, out to where it would stop and a little past. */
function pointsAlong(pose: Pick<Pose, "e" | "n" | "speedMps">, way: number): [number, number][] {
  const v = Math.abs(pose.speedMps);
  const far = (v * v) / (2 * SAFE_BRAKE_MPS2) + v * LAG_S + BODY.length / 2 + MARGIN_M;
  const out: [number, number][] = [];
  for (let d = 0; d < far + STEP_M; d += STEP_M) {
    const at = Math.min(d, far);
    out.push([pose.e + Math.sin(way) * at, pose.n + Math.cos(way) * at]);
  }
  return out;
}

/** The points ahead of the car, along the way it is going, out to where it would stop and a little past. */
export function pointsAhead(pose: Pick<Pose, "e" | "n" | "yaw" | "speedMps">): [number, number][] {
  // At a stand it may go either way.
  const ways =
    pose.speedMps > 0.5
      ? [pose.yaw]
      : pose.speedMps < -0.5
        ? [pose.yaw + Math.PI]
        : [pose.yaw, pose.yaw + Math.PI];
  return ways.flatMap((way) => pointsAlong(pose, way));
}

/**
 * Which way the car may not go for want of a street drawn with its walls: forward, back, or both. Only the way into a
 * square that is missing is closed. At a stand, a car that stands in a missing square may drive away from it: the
 * points still in that square are not counted, only those past it.
 */
export function closedWays(
  pose: Pick<Pose, "e" | "n" | "yaw" | "speedMps">,
  streetIn: (e: number, n: number) => boolean,
): { forward: boolean; back: boolean } {
  const stand = Math.abs(pose.speedMps) <= 0.5;
  const shut = (way: number) => {
    const points = pointsAlong(pose, way);
    // A straight way leaves the square it starts in once, so the points of that square come first.
    let from = 0;
    if (stand) while (from < points.length && !streetIn(points[from]![0], points[from]![1])) from++;
    return points.slice(from).some(([e, n]) => !streetIn(e, n));
  };
  return {
    forward: pose.speedMps > -0.5 && shut(pose.yaw),
    back: pose.speedMps < 0.5 && shut(pose.yaw + Math.PI),
  };
}
