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

/** The points ahead of the car, along the way it is going, out to where it would stop and a little past. */
export function pointsAhead(pose: Pick<Pose, "e" | "n" | "yaw" | "speedMps">): [number, number][] {
  const v = Math.abs(pose.speedMps);
  const far = (v * v) / (2 * SAFE_BRAKE_MPS2) + v * LAG_S + BODY.length / 2 + MARGIN_M;
  // At a stand it may go either way.
  const ways =
    pose.speedMps > 0.5
      ? [pose.yaw]
      : pose.speedMps < -0.5
        ? [pose.yaw + Math.PI]
        : [pose.yaw, pose.yaw + Math.PI];
  const out: [number, number][] = [];
  for (const way of ways)
    for (let d = 0; d < far + STEP_M; d += STEP_M) {
      const at = Math.min(d, far);
      out.push([pose.e + Math.sin(way) * at, pose.n + Math.cos(way) * at]);
    }
  return out;
}

/** Whether a square the car is about to reach, or stand in, has no street drawn yet. */
export const streetMissing = (
  pose: Pick<Pose, "e" | "n" | "yaw" | "speedMps">,
  streetIn: (e: number, n: number) => boolean,
): boolean => pointsAhead(pose).some(([e, n]) => !streetIn(e, n));
