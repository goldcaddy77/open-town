// Where the boat may float, where it starts and where the walker stands when leaving it. Pure functions
// over "is there water here", so any pond, island or shore works and no place is in code. The same three
// as the row mode's, kept here because a feature never imports another feature's folder; the hull's size is
// the boat's own (`boats.ts`), not one number.

type Where = (e: number, n: number) => boolean;

/** True where a boat's whole hull (a circle of `radius` metres round its middle) is on the water. */
export function floatsAt(isWater: Where, e: number, n: number, radius: number): boolean {
  if (!isWater(e, n)) return false;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (!isWater(e + Math.sin(a) * radius, n + Math.cos(a) * radius)) return false;
  }
  return true;
}

/** The hull's size for the water test: the circle round its middle, and how far the bow and stern lie from it. */
export interface HullShape {
  radiusM: number;
  halfLengthM: number;
}

/**
 * True where the boat's drawn hull is on the water: the circle round its middle (the beam) and points along its keel,
 * to the bow and the stern at the heading `yaw` (radians clockwise from north).
 */
export function hullFloatsAt(isWater: Where, e: number, n: number, yaw: number, hull: HullShape): boolean {
  if (!floatsAt(isWater, e, n, hull.radiusM)) return false;
  for (const t of [-1, -0.5, 0.5, 1]) {
    const along = t * hull.halfLengthM;
    if (!isWater(e + Math.sin(yaw) * along, n + Math.cos(yaw) * along)) return false;
  }
  return true;
}

const RAYS = 24;
const dirs = (firstYaw: number) =>
  Array.from({ length: RAYS }, (_, k) => {
    // Alternate either side of the first direction: it, then 15 degrees right, 15 degrees left, and so on.
    const side = k % 2 ? 1 : -1;
    return firstYaw + side * Math.ceil(k / 2) * ((2 * Math.PI) / RAYS);
  });

/**
 * The nearest spot (within `maxM`) where `ok` holds, searched in widening rings from a point and, within a
 * ring, starting towards `yaw`. Null when there is none.
 */
export function nearestSpot(
  from: readonly [number, number],
  yaw: number,
  ok: Where,
  stepM = 1,
  maxM = 60,
): [number, number] | null {
  if (ok(from[0], from[1])) return [from[0], from[1]];
  const rays = dirs(yaw);
  for (let r = stepM; r <= maxM; r += stepM)
    for (const a of rays) {
      const e = from[0] + Math.sin(a) * r;
      const n = from[1] + Math.cos(a) * r;
      if (ok(e, n)) return [e, n];
    }
  return null;
}

/** Where the boat first sits: the nearest water it fits on, looking the way the start faces first. */
export function launchSpot(
  from: readonly [number, number],
  yaw: number,
  isWater: Where,
  hull: HullShape,
): [number, number] | null {
  return nearestSpot(from, yaw, (e, n) => hullFloatsAt(isWater, e, n, yaw, hull));
}

/** How far past the water's edge the walker stands, metres. */
const LANDING_M = 1.5;

/**
 * Where the walker stands after leaving the boat: the nearest dry spot to it (the shore of the pond or of an
 * island), a step in from the water's edge, never inside a building. Null when none lies within `maxM`.
 */
export function shoreSpot(
  boat: readonly [number, number],
  isWater: Where,
  isBlocked: Where,
  maxM = 800,
): [number, number] | null {
  const dry = (e: number, n: number) => !isWater(e, n) && !isBlocked(e, n);
  // The first dry ring is the water's edge; the walker steps a little further in, if that is dry too.
  const edge = nearestSpot(boat, 0, dry, 1, maxM);
  if (!edge) return null;
  const dx = edge[0] - boat[0];
  const dy = edge[1] - boat[1];
  const len = Math.hypot(dx, dy) || 1;
  const inland: [number, number] = [edge[0] + (dx / len) * LANDING_M, edge[1] + (dy / len) * LANDING_M];
  return dry(inland[0], inland[1]) ? inland : edge;
}
