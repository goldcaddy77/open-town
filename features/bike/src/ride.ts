// The adapter between Open Cambridge's bike (viewer/bike.mjs, in its own length unit) and the town (metres). Their file is
// imported from its own path and not changed: what turns here is the units, the ground's slope under the wheels
// and the town's walls. Nothing about a place is in this file.
import { createBikeState, MPH_TO_FPS, stepBike } from "../../../viewer/bike.mjs";

/**
 * Metres in the length unit their file counts in. A mile an hour is exactly 0.44704 m/s, and their file holds
 * it as `MPH_TO_FPS` of its unit a second, so the ratio is the unit in metres, with no unit named here.
 */
export const THEIR_UNIT_M = 0.44704 / MPH_TO_FPS;

export type BikeState = ReturnType<typeof createBikeState>;

/** The keys and buttons held now, in the words their file reads (`pedal`, `brake`, `Shift`, `a`, ...), and a turn from -1 to 1. */
export interface Held {
  has(key: string): boolean;
  turn?: number;
}

/** What the town answers, in metres. */
export interface Ground {
  /** Moves from (e, n) by (de, dn) without passing through any solid. */
  move(e: number, n: number, de: number, dn: number): [number, number];
  height(e: number, n: number): number;
}

/** How far ahead of the wheels the slope is read, metres. */
export const SLOPE_AHEAD_M = 1.5;

export interface Ride {
  state: BikeState;
  /** Metres, east and north. */
  e: number;
  n: number;
  /** Radians clockwise from north. */
  yaw: number;
  /** Where the camera sits above the ground, metres. */
  eyeHeightM: number;
  mph: number;
  blocked: boolean;
  /** True while anything still moves, so the loop keeps drawing. */
  active: boolean;
}

/** One step of the bike, `dt` seconds, from a place in metres. Speed, lean and braking are exactly their file's. */
export function rideStep(
  bike: BikeState,
  at: { e: number; n: number; yaw: number },
  held: Held,
  dt: number,
  ground: Ground,
  turnDelta = 0,
): Ride {
  // Rise over run along the way the bike faces: a unit-free number, so any length unit gives the same.
  const ahead = [at.e + Math.sin(at.yaw) * SLOPE_AHEAD_M, at.n + Math.cos(at.yaw) * SLOPE_AHEAD_M] as const;
  const grade = (ground.height(ahead[0], ahead[1]) - ground.height(at.e, at.n)) / SLOPE_AHEAD_M;
  const walls = {
    move(x: number, y: number, dx: number, dy: number): [number, number] {
      const [e, n] = ground.move(x * THEIR_UNIT_M, y * THEIR_UNIT_M, dx * THEIR_UNIT_M, dy * THEIR_UNIT_M);
      return [e / THEIR_UNIT_M, n / THEIR_UNIT_M];
    },
  };
  const r = stepBike(bike, {
    held: held as unknown as Set<string>,
    dt,
    yaw: at.yaw,
    x: at.e / THEIR_UNIT_M,
    y: at.n / THEIR_UNIT_M,
    turnDelta,
    walls: walls as never, // their file types the default `null` only
    grade,
  });
  return {
    state: r.state,
    e: r.x * THEIR_UNIT_M,
    n: r.y * THEIR_UNIT_M,
    yaw: r.yaw,
    eyeHeightM: r.eyeHeight * THEIR_UNIT_M,
    mph: r.mph,
    blocked: r.blocked,
    active: r.active,
  };
}

export { createBikeState };
