// The adapter against Open Cambridge's own bike file: the same input must give what their file gives, in their unit,
// turned into metres; the bike must stop at a wall and follow the slope.
import { expect, test } from "bun:test";
import { CRUISE_SPEED, createBikeState, MAX_LEAN, stepBike } from "../../../viewer/bike.mjs";
import { type Ground, rideStep, THEIR_UNIT_M } from "../src/ride";

const DT = 1 / 60;
const flat: Ground = { move: (e, n, de, dn) => [e + de, n + dn], height: () => 0 };
const keys = (...k: string[]) => new Set(k);

/** Their file run by itself, in their unit, for `seconds` of the same input. */
function theirs(held: Set<string>, seconds: number, from = createBikeState(), yaw = 0) {
  let state = from;
  let x = 0;
  let y = 0;
  let heading = yaw;
  for (let t = 0; t < seconds; t += DT) {
    const r = stepBike(state, { held, dt: DT, yaw: heading, x, y });
    [state, x, y, heading] = [r.state, r.x, r.y, r.yaw];
  }
  return { state, x, y, yaw: heading };
}

/** The adapter for the same input, in metres. */
function ours(held: Set<string>, seconds: number, ground: Ground = flat, from = createBikeState(), yaw = 0) {
  let state = from;
  let at = { e: 0, n: 0, yaw };
  let last = rideStep(state, at, held, DT, ground);
  for (let t = 0; t < seconds; t += DT) {
    last = rideStep(state, at, held, DT, ground);
    state = last.state;
    at = { e: last.e, n: last.n, yaw: last.yaw };
  }
  return { ...last, at };
}

test("pedalling gives their speed and distance, with the feet turned into metres", () => {
  const a = theirs(keys("pedal"), 4);
  const b = ours(keys("pedal"), 4);
  expect(b.state.speed).toBeCloseTo(a.state.speed, 9);
  expect(b.n).toBeCloseTo(a.y * THEIR_UNIT_M, 9);
  expect(b.e).toBeCloseTo(a.x * THEIR_UNIT_M, 9);
  // Their cruise speed, 12 mph, is 5.36 m/s: the adapter hands their state back in their unit a second, unchanged.
  expect(b.state.speed).toBeCloseTo(CRUISE_SPEED, 6);
});

test("steering at speed gives their lean and heading, and the lean stays within their limit", () => {
  const ride = keys("pedal", "d");
  const warm = theirs(keys("pedal"), 3);
  const a = theirs(ride, 1.5, warm.state);
  const b = ours(ride, 1.5, flat, warm.state);
  expect(b.state.lean).toBeCloseTo(a.state.lean, 9);
  expect(b.yaw).toBeCloseTo(a.yaw, 9);
  expect(b.state.lean).toBeGreaterThan(0);
  expect(Math.abs(b.state.lean)).toBeLessThanOrEqual(MAX_LEAN);
});

test("the stick's turn (held.turn) steers by degrees as in their file", () => {
  const held = Object.assign(keys("pedal"), { turn: 0.5 });
  const b = rideStep(createBikeState(), { e: 0, n: 0, yaw: 0 }, held, DT, flat);
  const a = stepBike(createBikeState(), { held, dt: DT, yaw: 0, x: 0, y: 0 });
  expect(b.yaw).toBeCloseTo(a.yaw, 12);
  expect(b.yaw).toBeGreaterThan(0);
});

test("braking from cruise stops in the distance their file gives, in metres", () => {
  const cruise = theirs(keys("pedal"), 4);
  const a = theirs(keys("brake"), 3, cruise.state);
  const b = ours(keys("brake"), 3, flat, cruise.state);
  expect(a.state.speed).toBe(0);
  expect(b.state.speed).toBe(0);
  expect(b.n).toBeCloseTo(a.y * THEIR_UNIT_M, 9);
  // Stopping from 17.6 a unit a second at 24 a unit a second squared takes about 6.5 ft, 2 m.
  expect(b.n).toBeGreaterThan(1.8);
  expect(b.n).toBeLessThan(2.2);
});

test("a wall stops the bike: it never passes into the house and comes to rest against it", () => {
  const wallE = 40;
  const house: Ground = {
    move: (e, n, de, dn) => [Math.min(e + de, wallE), n + dn],
    height: () => 0,
  };
  let state = createBikeState();
  let at = { e: 0, n: 0, yaw: Math.PI / 2 };
  let farthest = 0;
  let blocked = false;
  for (let t = 0; t < 20; t += DT) {
    const r = rideStep(state, at, keys("pedal", "Shift"), DT, house);
    state = r.state;
    at = { e: r.e, n: r.n, yaw: r.yaw };
    farthest = Math.max(farthest, r.e);
    blocked ||= r.blocked;
  }
  expect(farthest).toBeLessThanOrEqual(wallE);
  expect(farthest).toBeGreaterThan(wallE - 1);
  expect(blocked).toBe(true);
  expect(state.speed).toBeLessThan(CRUISE_SPEED);
});

test("uphill slows the bike and downhill speeds it, the same in metres as in their feet", () => {
  const hill = (rise: number): Ground => ({ move: flat.move, height: (e) => rise * e });
  const east = Math.PI / 2;
  const speed = (rise: number) => ours(keys("pedal"), 6, hill(rise), createBikeState(), east).state.speed;
  // The slope is a ratio, rise over run, so it reads the same in metres as in their unit: their grade is 0.08.
  const a = theirs(keys("pedal"), 0).state;
  let state = a;
  for (let t = 0; t < 6; t += DT)
    state = stepBike(state, { held: keys("pedal"), dt: DT, yaw: east, grade: 0.08 }).state;
  expect(speed(0.08)).toBeCloseTo(state.speed, 9);
  expect(speed(0.08)).toBeLessThan(speed(0));
  expect(speed(-0.08)).toBeGreaterThanOrEqual(speed(0));
});

test("a bike at rest on a slope stays put", () => {
  const steep: Ground = { move: flat.move, height: (e) => 0.2 * e };
  const r = ours(keys(), 2, steep, createBikeState(), Math.PI / 2);
  expect(r.state.speed).toBe(0);
  expect(r.e).toBe(0);
});
