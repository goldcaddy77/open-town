// Open Cambridge's car, driven in metres. Its own file (`viewer/take-wheel.mjs`, with the race, contact and height
// files it imports) decides speed, braking, steering and contact; it counts in its own length unit, so the only
// work here is turning that unit to metres and back, and giving it the town: where the solids are, how high the
// ground is, and where the streets run. Its races, courses and rail contact get empty input (no other cars, no rails).
import { drive, roadway, takeWheel } from "../../../viewer/take-wheel.mjs";

/** Metres in one of their length units. The one place the two are told apart. */
export const THEIR_UNIT_M = 0.3048;
/** The car's length in their unit, as their own tests use it. */
export const CAR_SIZE = 15;
const toTheirs = (m: number) => m / THEIR_UNIT_M;
const toMetres = (v: number) => v * THEIR_UNIT_M;

/** What is held now: the pedals and the wheel. */
export interface Controls {
  gas: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
}

/** The town as the car meets it, in metres. */
export interface World {
  /** Whether a point is a solid (a house, a wall, a tree) or outside the published area. */
  blocked(e: number, n: number): boolean;
  /** Ground height at a point. */
  groundHeight(e: number, n: number): number;
  /** The street centre lines and their widths, as the town's outlines give them. */
  roads: readonly { line: readonly (readonly [number, number])[]; width: number }[];
}

/** Where the car is, in metres and radians clockwise from north. */
export interface Pose {
  e: number;
  n: number;
  /** Height of the car's base above the datum. */
  u: number;
  yaw: number;
  /** Along the nose, negative in reverse. */
  speedMps: number;
}

/** Their car state. Their file owns its fields. */
// biome-ignore lint/suspicious/noExplicitAny: the shape is theirs, in a file that is not ours to type
export type Car = any;

export const startCar = (e: number, n: number, yaw: number): Car =>
  takeWheel({ x: toTheirs(e), y: toTheirs(n), heading: yaw }, 0, CAR_SIZE, "car", undefined);

export const poseOf = (car: Car): Pose => ({
  e: toMetres(car.x),
  n: toMetres(car.y),
  u: toMetres(car.z ?? 0),
  yaw: car.heading,
  speedMps: toMetres(car.speed),
});

/** Their street model for the outlines in hand: a point's distance past the nearest curb, and the way back. */
export function roadsFor(roads: World["roads"]) {
  return roadway(
    roads.map((r) => {
      const half = toTheirs(r.width / 2);
      // They read a street's half width as the larger of `parked + 1` and `lane + 4`.
      return { points: r.line.map(([e, n]) => [toTheirs(e), toTheirs(n)]), lane: half - 4, parked: half - 1 };
    }),
  );
}

/** A world's functions in their unit, made once for a run of steps. */
export function theirWorld(world: World) {
  return {
    road: roadsFor(world.roads),
    blocked: (x: number, y: number) => world.blocked(toMetres(x), toMetres(y)),
    height: (x: number, y: number) => toTheirs(world.groundHeight(toMetres(x), toMetres(y))),
  };
}

/** Moves the car on by `dt` seconds with what is held, by their file's own rules. */
export function stepCar(car: Car, held: Controls, dt: number, w: ReturnType<typeof theirWorld>): Pose {
  // Their signature reads its defaults as `null`; the arguments are the ones it documents.
  (drive as (...args: unknown[]) => unknown)(car, held, dt, w.road, [], null, w.blocked, w.height, null);
  return poseOf(car);
}
