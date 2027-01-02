// How far round the car the town's outlines are asked for, so the streets it is about to reach are read before it
// gets there. The numbers are the look-ahead of a bike or a car in `engine/src/streaming/road-prefetch.ts`; a test
// holds them equal to it.

/** How far ahead a car looks, seconds. */
export const LOOK_AHEAD_S = 20;
/** The slowest the reach is worked out at, so a car stopped at a corner still has its streets loaded, metres a second. */
export const MIN_REACH_MPS = 8;

/** The radius, in metres, of the disc the outlines are asked for: what the car covers in the look-ahead at its speed. */
export const reachM = (speedMps: number): number =>
  Math.max(Math.abs(speedMps), MIN_REACH_MPS) * LOOK_AHEAD_S;
