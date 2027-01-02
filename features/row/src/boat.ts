import { createQuad, rowQuad } from "../../../river/sculling.mjs";
import { driveShare } from "../../../viewer/rowing-stroke.mjs";

// How the boat moves is Open Cambridge's own: `rowQuad` in river/sculling.mjs (a stroke, drag that grows with
// the square of the speed, a rudder that bites with speed) and `driveShare` in viewer/rowing-stroke.mjs. Their
// code counts in 0.3048 m units, so this file is the adapter: metres in and out, our two oars turned into their keys, and
// the shore below, which is ours because it reads the town's water.
const FEET_PER_M = 1 / 0.3048;

type Quad = ReturnType<typeof createQuad>;

export interface BoatState {
  e: number;
  n: number;
  /** Radians, clockwise from north. */
  yaw: number;
  /** Metres a second along the bow. */
  speed: number;
  /** Radians a second, clockwise positive. */
  turn: number;
  /** Their boat's own state (stroke phase, rate, pace), carried from step to step. */
  quad: Quad;
}

export interface Oars {
  left: boolean;
  right: boolean;
}

/** A boat drifting on the spot. */
export function boatAt(e: number, n: number, yaw: number): BoatState {
  return { e, n, yaw, speed: 0, turn: 0, quad: createQuad({ at: [0, 0], heading: yaw }) };
}

/** Their keys for our two oars: both pull straight; one alone pulls and swings the bow away from that oar. */
export function keysFor(oars: Oars) {
  const row = oars.left || oars.right;
  return { row, left: oars.right && !oars.left, right: oars.left && !oars.right };
}

/** The boat after `dt` seconds with these oars held, before the shore has its say. */
export function stepBoat(b: BoatState, oars: Oars, dt: number): BoatState {
  const from: Quad = {
    ...b.quad,
    x: b.e * FEET_PER_M,
    y: b.n * FEET_PER_M,
    heading: b.yaw,
    speed: b.speed * FEET_PER_M,
    turn: b.turn,
  };
  const q = rowQuad(from, keysFor(oars), dt, driveShare(from.rate));
  return {
    e: q.x / FEET_PER_M,
    n: q.y / FEET_PER_M,
    yaw: q.heading,
    speed: q.speed / FEET_PER_M,
    turn: q.turn,
    quad: q,
  };
}

/** How fast the shore takes the boat's speed while they touch, per second. */
const SHORE_DRAG_PER_S = 6;

/**
 * What the shore does to a move of `dt` seconds: the boat slides along it, loses its speed against it, and never leaves
 * the water. It never takes the turn: the hull is a circle, so turning on the spot is always possible, and with no
 * back stroke it is the only way off a bank.
 */
export function stepOnWater(
  from: BoatState,
  to: BoatState,
  floats: (e: number, n: number) => boolean,
  dt: number,
): BoatState {
  if (floats(to.e, to.n)) return to;
  // Slide along whichever axis is free. The loss is by time, not by frame, so every screen rows the same.
  const speed = to.speed * Math.exp(-SHORE_DRAG_PER_S * dt);
  const bump = (e: number, n: number): BoatState => ({ ...to, e, n, speed });
  if (floats(to.e, from.n)) return bump(to.e, from.n);
  if (floats(from.e, to.n)) return bump(from.e, to.n);
  return { ...to, e: from.e, n: from.n, speed: 0 };
}
