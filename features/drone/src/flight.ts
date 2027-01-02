// The drone of Open Cambridge flies in feet; our town is in metres. This file is the one place the two meet: it turns
// metres into feet for their flight code (`viewer/drone.mjs`, `viewer/drone-landing.mjs`), and what it gives back into
// metres. Their speed, climb, turn and landing are theirs, as written; only the surface under them is ours: the ground,
// the roofs and crowns, and the water the town's own layers hold. Their `atFlightEdge` keeps the drone inside their city
// and is not called: it holds their city's edge, so the town's own area (`inArea`) is the limit here.
import { droneCamera, droneExit, flyDrone, launch, sticks } from "../../../viewer/drone.mjs";
import { walkingLanding } from "../../../viewer/drone-landing.mjs";

const METRES_PER_FOOT = 0.3048;
export const toFeet = (metres: number): number => metres / METRES_PER_FOOT;
export const toMetres = (feet: number): number => feet * METRES_PER_FOOT;

/** How far above the ground a square whose roofs are not known yet is treated as solid, metres: the drone flies over it, never into it. */
export const UNKNOWN_HEIGHT_M = 20;
/** How fast a drone below its clearance is lifted to it, metres a second. */
const LIFT_TO_CLEARANCE_MPS = 5;
/** The most the drone may be asked to move in one step, seconds: a long frame never jumps a wall. */
export const MAX_STEP_S = 0.1;

/** How far the drone keeps from the houses, metres: a town sets both in the drone's settings; these are what it flies with when it sets none. */
export interface Clearance {
  /** The least height above a roof while the drone is over it or within `wallM` of it. */
  roofM: number;
  /** The least distance from a house wall, while lower than `roofM` above its roof. */
  wallM: number;
}
export const DEFAULT_CLEARANCE: Clearance = { roofM: 6, wallM: 8 };
/** How far from where it took off counts as the same spot, metres: there alone it may be lower than its clearance (taking off, landing). */
export const SPOT_M = 2;
/** The slack when a height is compared with a limit, metres. */
const LIMIT_SLACK_M = 0.05;

/** What the drone needs to know of the town, metres. */
export interface TownSurface {
  ground(e: number, n: number): number;
  /** The highest roof or crown standing on the point, or null. */
  solidTop(e: number, n: number): number | null;
  /** Whether `solidTop` knows the place: a streamed square not built yet does not. */
  known(e: number, n: number): boolean;
  /** The drawn height of the water, or null where there is none. */
  waterLevel(e: number, n: number): number | null;
  /** The highest roof of a house whose outline is within `radiusM` of the point, or null where none is. */
  buildingTop(e: number, n: number, radiusM: number): number | null;
  /** Whether a point is inside a house footprint. */
  inside(e: number, n: number): boolean;
  /** Whether a point is inside the town's area. */
  inArea(e: number, n: number): boolean;
}

/** Their craft: feet east and north of the local origin, feet up, yaw clockwise from north. */
export interface Craft {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  landed: boolean;
  crashed?: boolean;
  splash?: boolean;
  failed?: boolean;
  damage?: number;
  home: [number, number];
  homeYaw: number;
  [k: string]: unknown;
}

/** The surface under a point of the air, in feet: what their `flyDrone` asks through `survey`. */
export function surveyOf(town: TownSurface) {
  return (x: number, y: number) => {
    const e = toMetres(x);
    const n = toMetres(y);
    const land = toFeet(town.ground(e, n));
    const water = town.waterLevel(e, n);
    const top = town.known(e, n) ? town.solidTop(e, n) : town.ground(e, n) + UNKNOWN_HEIGHT_M;
    return {
      land,
      ...(water === null ? {} : { waterline: toFeet(water) }),
      ...(top === null ? {} : { top: toFeet(top) }),
    };
  };
}

/**
 * The height, metres above the datum, under which the point is off limits to the drone: the top of the highest roof
 * within `wallM` of the point plus `roofM`. Null where no house is that near, or where the town's houses are not known yet
 * (the unknown height of `surveyOf` holds there).
 */
export function lowestAllowed(town: TownSurface, e: number, n: number, clear: Clearance): number | null {
  if (!town.known(e, n)) return null;
  const top = town.buildingTop(e, n, clear.wallM);
  return top === null ? null : top + clear.roofM;
}

/**
 * Takes off from a spot, facing `yawRad` (clockwise from north). From open ground it starts on the ground; at a spot that
 * is too close to a house it starts in the air at the lowest height allowed there, so it never gets a closer look than flying does.
 */
export function takeOff(
  town: TownSurface,
  e: number,
  n: number,
  yawRad: number,
  clear: Clearance = DEFAULT_CLEARANCE,
): Craft {
  const ground = town.ground(e, n);
  const craft = launch(toFeet(e), toFeet(n), toFeet(ground), yawRad) as unknown as Craft;
  const least = lowestAllowed(town, e, n, clear);
  // A spot whose houses are not known yet is not settled: the unknown height holds the drone, and once the houses are known
  // the clearance is applied before the take-off spot's exemption counts (`stepFlight`).
  const settled = town.known(e, n);
  return least === null ? { ...craft, settled } : { ...craft, settled, z: Math.max(craft.z, toFeet(least)) };
}

export interface Held {
  /** Whether a key or pad is held, by lower-case name (`w`, `arrowup`, `shift`). */
  (name: string): boolean;
}

/** The keys their sticks read, as they spell them. */
const THEIR_KEYS: [string, string][] = [
  ["w", "w"],
  ["s", "s"],
  ["a", "a"],
  ["d", "d"],
  ["arrowup", "ArrowUp"],
  ["arrowdown", "ArrowDown"],
  ["arrowleft", "ArrowLeft"],
  ["arrowright", "ArrowRight"],
  ["shift", "Shift"],
];

/** Their four sticks from what is held now: W and S climb, A and D turn, the arrows fly, Shift is sport. */
export function sticksFrom(held: Held) {
  const keys = new Set(THEIR_KEYS.filter(([mine]) => held(mine)).map(([, theirs]) => theirs));
  return sticks(keys) as { climb: number; turn: number; ahead: number; side: number; sport: boolean };
}

export interface Step {
  craft: Craft;
  /** The drone met the edge of the area and was held back. */
  atEdge: boolean;
  /** The drone is low in a square whose houses are not known yet: it climbs but does not fly sideways. */
  loading: boolean;
  /** The drone is below the top of a roof or crown it stands in, or lower than its clearance from a house: it climbs but does not fly sideways. */
  covered: boolean;
  /** A house's clearance stopped it this step: it was held back from a wall, or kept above a roof. */
  keptOff: boolean;
}

/**
 * One step of their flight over the town's surface. The area's edge holds it where it is, and so does the clearance from the
 * houses: it never goes lower than `roofM` above a roof within `wallM` of a wall, except over the spot it took off from. Their
 * code does the rest.
 */
export function stepFlight(
  craft: Craft,
  stick: ReturnType<typeof sticksFrom>,
  dt: number,
  town: TownSurface,
  clear: Clearance = DEFAULT_CLEARANCE,
): Step {
  // Standing in an unbuilt square, the drone is inside the solid it is treated as: their wall check is skipped there, so
  // sideways flight waits until it is above that height (or the square is built).
  const e0 = toMetres(craft.x);
  const n0 = toMetres(craft.y);
  const loading = !town.known(e0, n0) && toMetres(craft.z) < town.ground(e0, n0) + UNKNOWN_HEIGHT_M;
  // The same under a crown or a roof that is known: their wall check is skipped while the drone's own spot is solid, so
  // it climbs clear first and only then flies sideways.
  const top = town.known(e0, n0) ? town.solidTop(e0, n0) : null;
  // A drone that took off before its houses were known is settled once it is at the clearance there; until then the
  // spot's exemption does not count.
  const atHome = (c: Craft) => Math.hypot(c.x - c.home[0], c.y - c.home[1]) <= toFeet(SPOT_M);
  let settled = craft.settled !== false;
  if (!settled && atHome(craft) && town.known(e0, n0)) {
    const floor = lowestAllowed(town, e0, n0, clear);
    settled = floor === null || toMetres(craft.z) >= floor - LIMIT_SLACK_M;
  }
  const lowHere = (c: Craft): number | null => {
    const at = atHome(c) && settled ? null : lowestAllowed(town, toMetres(c.x), toMetres(c.y), clear);
    return at !== null && toMetres(c.z) < at - LIMIT_SLACK_M ? at : null;
  };
  // Over its own spot it may be lower than its clearance (taking off, landing), and there alone: it holds that spot until clear.
  const near = lowestAllowed(town, e0, n0, clear);
  const low = near !== null && toMetres(craft.z) < near - LIMIT_SLACK_M;
  const covered = (top !== null && toMetres(craft.z) < top) || low;
  const asked = loading || covered ? { ...stick, ahead: 0, side: 0 } : stick;
  const dtStep = Math.min(dt, MAX_STEP_S);
  let next = flyDrone(craft, asked, dtStep, surveyOf(town)) as Craft;
  // Not lower than the clearance. A drone with its motors out is not held: it falls and crashes, and is put back. The drop
  // alone is stopped at the floor when the old height is legal at the new place; otherwise each axis of the move is tried
  // alone, so it slides along the clearance as their code slides along a wall.
  let keptOff = false;
  if (!next.failed && lowHere(next) !== null) {
    keptOff = true;
    const lifted = (c: Craft): Craft => {
      const least = lowHere(c);
      if (least === null) return c;
      const z = Math.min(toFeet(least), Math.max(c.z, craft.z) + toFeet(LIFT_TO_CLEARANCE_MPS) * dtStep);
      return { ...c, z, vz: Math.max(0, c.vz) };
    };
    const sameHeight = { ...next, z: craft.z, vz: Math.max(0, next.vz) };
    if (lowHere(sameHeight) === null) next = sameHeight;
    else {
      let held: Craft = { ...next, x: craft.x, y: craft.y };
      const tryX = { ...held, x: next.x };
      if (lowHere(tryX) === null) held = tryX;
      else held = { ...held, vx: 0 };
      const tryY = { ...held, y: next.y };
      if (lowHere(tryY) === null) held = tryY;
      else held = { ...held, vy: 0 };
      next = lifted(held);
    }
  }
  next = { ...next, settled };
  const stays = town.inArea(toMetres(next.x), toMetres(next.y));
  if (stays || !town.inArea(e0, n0)) return { craft: next, atEdge: false, loading, covered, keptOff };
  return {
    craft: { ...next, x: craft.x, y: craft.y, vx: 0, vy: 0 },
    atEdge: true,
    loading,
    covered,
    keptOff,
  };
}

/** Where a landed drone can put a walker down, metres, or null where it may not (on a roof, on water, in a house). */
export function walkingSpot(craft: Craft, town: TownSurface): [number, number] | null {
  const spot = walkingLanding(craft, {
    survey: surveyOf(town),
    ground: (x: number, y: number) => toFeet(town.ground(toMetres(x), toMetres(y))),
    blocked: (x: number, y: number) => town.inside(toMetres(x), toMetres(y)),
    wet: (x: number, y: number) => town.waterLevel(toMetres(x), toMetres(y)) !== null,
  }) as [number, number] | null;
  return spot && [toMetres(spot[0]), toMetres(spot[1])];
}

/** Where it goes when it crashes or goes into the water: where it took off, metres, and the way it faced. */
export function homeOf(craft: Craft): { e: number; n: number; yaw: number } {
  const [home, yaw] = droneExit({
    craft: { ...craft, splash: true },
    pose: { at: [0, 0] },
    yaw: 0,
    orbit: 0,
  }) as [[number, number], number];
  return { e: toMetres(home[0]), n: toMetres(home[1]), yaw };
}

/** The view from the drone's own camera: where the eye is, metres, and how it pitches (radians, up positive). */
export function seatView(
  craft: Craft,
  elevation: number,
): { e: number; n: number; up: number; pitch: number } {
  const { eye, target } = droneCamera(craft, {
    yaw: craft.yaw,
    orbit: 0,
    elevation,
    zoom: 1,
    seat: true,
  }) as {
    eye: [number, number, number];
    target: [number, number, number];
  };
  const run = Math.hypot(target[0] - eye[0], target[1] - eye[1]);
  return {
    e: toMetres(eye[0]),
    n: toMetres(eye[1]),
    up: toMetres(eye[2]),
    pitch: Math.atan2(target[2] - eye[2], run),
  };
}

/** A drone that set down where it may not stay climbs again, clear of what it rested on. */
export function liftAgain(craft: Craft): Craft {
  return { ...craft, landed: false, rise: craft.z + toFeet(4) };
}
