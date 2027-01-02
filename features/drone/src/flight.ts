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
/** The most the drone may be asked to move in one step, seconds: a long frame never jumps a wall. */
export const MAX_STEP_S = 0.1;

/** What the drone needs to know of the town, metres. */
export interface TownSurface {
  ground(e: number, n: number): number;
  /** The highest roof or crown standing on the point, or null. */
  solidTop(e: number, n: number): number | null;
  /** Whether `solidTop` knows the place: a streamed square not built yet does not. */
  known(e: number, n: number): boolean;
  /** The drawn height of the water, or null where there is none. */
  waterLevel(e: number, n: number): number | null;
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

/** Takes off from a spot on the ground, facing `yawRad` (clockwise from north). */
export function takeOff(town: TownSurface, e: number, n: number, yawRad: number): Craft {
  return launch(toFeet(e), toFeet(n), toFeet(town.ground(e, n)), yawRad) as unknown as Craft;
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
  /** The drone is below the top of a roof or crown it stands in: it climbs but does not fly sideways. */
  covered: boolean;
}

/** One step of their flight over the town's surface. The area's edge holds it where it is; their code does the rest. */
export function stepFlight(
  craft: Craft,
  stick: ReturnType<typeof sticksFrom>,
  dt: number,
  town: TownSurface,
): Step {
  // Standing in an unbuilt square, the drone is inside the solid it is treated as: their wall check is skipped there, so
  // sideways flight waits until it is above that height (or the square is built).
  const e0 = toMetres(craft.x);
  const n0 = toMetres(craft.y);
  const loading = !town.known(e0, n0) && toMetres(craft.z) < town.ground(e0, n0) + UNKNOWN_HEIGHT_M;
  // The same under a crown or a roof that is known: their wall check is skipped while the drone's own spot is solid, so
  // it climbs clear first and only then flies sideways.
  const top = town.known(e0, n0) ? town.solidTop(e0, n0) : null;
  const covered = top !== null && toMetres(craft.z) < top;
  const asked = loading || covered ? { ...stick, ahead: 0, side: 0 } : stick;
  const next = flyDrone(craft, asked, Math.min(dt, MAX_STEP_S), surveyOf(town)) as Craft;
  const stays = town.inArea(toMetres(next.x), toMetres(next.y));
  if (stays || !town.inArea(e0, n0)) return { craft: next, atEdge: false, loading, covered };
  return { craft: { ...next, x: craft.x, y: craft.y, vx: 0, vy: 0 }, atEdge: true, loading, covered };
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

/** Where it goes when it crashes into the water: where it took off, metres, and the way it faced. */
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
