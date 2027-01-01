// How the boat moves, as pure functions so the numbers are tested, not felt. Each oar pushes while it is
// held: both together drive the boat straight ahead, one alone drives it forward and swings it away from
// that oar (the left oar turns it right). With the oars up the boat glides on, water drag slows it, and the
// turn dies away faster than the glide. Yaw is clockwise from north, as in walk.

export interface BoatState {
  e: number;
  n: number;
  /** Radians, clockwise from north. */
  yaw: number;
  /** Metres a second along the bow. */
  speed: number;
  /** Radians a second, clockwise positive. */
  turn: number;
}

export interface Oars {
  left: boolean;
  right: boolean;
}

export interface BoatTuning {
  /** Forward push of one oar held, metres a second squared. */
  push_mps2: number;
  /** Turning push of one oar held, radians a second squared. */
  swing_rps2: number;
  /** Slowing in proportion to speed, per second. */
  drag_per_s: number;
  /** Extra slowing that grows with speed, per metre. */
  drag_quad_per_m: number;
  /** Turn slowing, per second. */
  turn_drag_per_s: number;
}

export const BOAT: BoatTuning = {
  push_mps2: 1.4,
  swing_rps2: 0.9,
  drag_per_s: 0.35,
  drag_quad_per_m: 0.12,
  turn_drag_per_s: 1.6,
};

/** A boat drifting on the spot. */
export function boatAt(e: number, n: number, yaw: number): BoatState {
  return { e, n, yaw, speed: 0, turn: 0 };
}

/** The boat after `dt` seconds with these oars held, before the shore has its say. */
export function stepBoat(b: BoatState, oars: Oars, dt: number, t: BoatTuning = BOAT): BoatState {
  const l = oars.left ? 1 : 0;
  const r = oars.right ? 1 : 0;
  const push = (l + r) * t.push_mps2;
  // The left oar swings the bow to the right (clockwise), the right oar to the left.
  const swing = (l - r) * t.swing_rps2;
  const drag = t.drag_per_s + t.drag_quad_per_m * Math.abs(b.speed);
  // Drag can stop the boat but never push it backwards.
  const slow = Math.min(1, drag * dt);
  const speed = Math.max(0, b.speed + push * dt - b.speed * slow);
  const turn = b.turn + swing * dt - b.turn * Math.min(1, t.turn_drag_per_s * dt);
  const yaw = b.yaw + turn * dt;
  return {
    e: b.e + Math.sin(yaw) * speed * dt,
    n: b.n + Math.cos(yaw) * speed * dt,
    yaw,
    speed,
    turn,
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
