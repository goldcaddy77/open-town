// A deep retaining wall (the side of a sunken driveway) stops the car as it stops a walker. Their file asks only
// whether a point is solid, which a wall between two points is not, so the car is tested here along its own four
// edges and the paths of its four corners, from where it was to where it is: no slide, and not the walker's body.
import { BODY } from "./body";
import type { Pose } from "./drive";

type Point = [number, number];
/** Whether a straight step from one point to another crosses a deep retaining wall. */
export type Blocks = (from: Point, to: Point) => boolean;

/** The four corners of the car's body, in order round it: front right, back right, back left, front left. */
export function corners(pose: Pick<Pose, "e" | "n" | "yaw">): Point[] {
  const [fe, fn] = [Math.sin(pose.yaw) * (BODY.length / 2), Math.cos(pose.yaw) * (BODY.length / 2)];
  const [re, rn] = [Math.cos(pose.yaw) * (BODY.width / 2), -Math.sin(pose.yaw) * (BODY.width / 2)];
  return [
    [pose.e + fe + re, pose.n + fn + rn],
    [pose.e - fe + re, pose.n - fn + rn],
    [pose.e - fe - re, pose.n - fn - rn],
    [pose.e + fe - re, pose.n + fn - rn],
  ];
}

/** Whether a wall lies along any of the body's four edges. */
export const edgesCross = (pose: Pick<Pose, "e" | "n" | "yaw">, blocks: Blocks): boolean => {
  const c = corners(pose);
  return c.some((p, i) => blocks(p, c[(i + 1) % 4]!));
};

/**
 * Whether moving the car from one pose to another meets a deep wall: a corner's path crosses one, or a wall lies along
 * the body's edges where it ends. A car already on a wall (it started there) may leave, as it may leave a house.
 */
export function meetsWall(
  from: Pick<Pose, "e" | "n" | "yaw">,
  to: Pick<Pose, "e" | "n" | "yaw">,
  blocks: Blocks,
): boolean {
  const [a, b] = [corners(from), corners(to)];
  if (a.some((p, i) => blocks(p, b[i]!))) return true;
  return edgesCross(to, blocks) && !edgesCross(from, blocks);
}
