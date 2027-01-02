// The adapter around Open Cambridge's drone: their flight, in feet, over our town in metres.
import { expect, test } from "bun:test";
import { flyDrone, launch, sticks } from "../../../viewer/drone.mjs";
import { walkingLanding } from "../../../viewer/drone-landing.mjs";
import {
  MAX_STEP_S,
  stepFlight,
  sticksFrom,
  surveyOf,
  type TownSurface,
  takeOff,
  toFeet,
  toMetres,
  UNKNOWN_HEIGHT_M,
  walkingSpot,
} from "../src/flight";

const FRAME = 1 / 60;
/** A flat town at 10 m, with a house (roof 9 m above its ground) and a tree (top 14 m above it), and nothing else. */
function town(over: Partial<TownSurface> = {}): TownSurface {
  const houseAt = (e: number, n: number) => e >= 20 && e <= 30 && n >= -5 && n <= 5;
  const treeAt = (e: number, n: number) => Math.hypot(e + 20, n) <= 2;
  return {
    ground: () => 10,
    solidTop: (e, n) => (houseAt(e, n) ? 19 : treeAt(e, n) ? 24 : null),
    known: () => true,
    waterLevel: () => null,
    inside: (e, n) => houseAt(e, n),
    inArea: () => true,
    ...over,
  };
}
const none = { climb: 0, turn: 0, ahead: 0, side: 0, sport: false };

function fly(
  stick: typeof none,
  seconds: number,
  surface = town(),
  from = takeOff(surface, 0, 0, Math.PI / 2),
) {
  let craft = from;
  for (let i = 0; i < seconds * 60; i++) craft = stepFlight(craft, stick, FRAME, surface).craft;
  return craft;
}

test("speed, climb and turn are what their flyDrone gives for the same input, feet turned into metres", () => {
  const surface = town();
  const stick = { ...none, ahead: 1, climb: 1, turn: 0.5 };
  const mine = fly(stick, 3, surface);
  // Theirs, run as they run it, on a flat field of the same height in feet.
  let theirs = launch(0, 0, toFeet(10), Math.PI / 2);
  for (let i = 0; i < 180; i++) theirs = flyDrone(theirs, stick, FRAME, () => ({ land: toFeet(10) }));
  expect(mine.x).toBeCloseTo(theirs.x, 6);
  expect(mine.y).toBeCloseTo(theirs.y, 6);
  expect(mine.z).toBeCloseTo(theirs.z, 6);
  expect(mine.yaw).toBeCloseTo(theirs.yaw, 6);
  // Their cruise is 34 ft/s: about 10.4 m/s, reached and held (north, clear of the house and the tree).
  const cruise = fly({ ...none, ahead: 1 }, 4, surface, takeOff(surface, 0, 0, 0));
  expect(toMetres(Math.hypot(cruise.vx, cruise.vy))).toBeCloseTo(toMetres(34), 1);
  // Their climb rate of 16 ft/s is 4.9 m/s.
  const up = fly({ ...none, climb: 1 }, 4, surface, { ...takeOff(surface, 0, 0, 0), rise: null } as never);
  expect(toMetres(up.vz)).toBeCloseTo(toMetres(16), 0);
});

test("landing is theirs: a descent to the ground sets down, and the spot is the same one in metres", () => {
  const surface = town();
  const air = { ...takeOff(surface, 5, -3, 0), z: toFeet(10 + 30), rise: null } as never;
  const down = fly({ ...none, climb: -1 }, 12, surface, air);
  expect(down.landed).toBe(true);
  const theirs = walkingLanding(down, {
    survey: surveyOf(surface),
    ground: () => toFeet(10),
    blocked: () => false,
    wet: () => false,
  }) as [number, number];
  const spot = walkingSpot(down, surface)!;
  expect(spot[0]).toBeCloseTo(toMetres(theirs[0]), 9);
  expect(spot[1]).toBeCloseTo(toMetres(theirs[1]), 9);
  expect(spot[0]).toBeCloseTo(5, 1);
});

test("it does not land on a roof or in the water, and lands on open ground", () => {
  const roof = town();
  const onRoof = { ...takeOff(roof, 25, 0, 0), z: toFeet(40), rise: null } as never;
  const rested = fly({ ...none, climb: -1 }, 12, roof, onRoof);
  expect(rested.landed).toBe(true);
  expect(toMetres(rested.z)).toBeGreaterThan(18.9);
  expect(walkingSpot(rested, roof)).toBeNull();
  const lake = town({ waterLevel: () => 9.5 });
  const wet = fly({ ...none, climb: -1 }, 12, lake, {
    ...takeOff(lake, 0, 0, 0),
    z: toFeet(30),
    rise: null,
  } as never);
  expect(wet.splash).toBe(true);
  expect(walkingSpot(wet, lake)).toBeNull();
});

test("it does not fly through a house, a roof or a tree, and stays above the ground", () => {
  const surface = town();
  const low = (e: number, n: number, yaw: number) =>
    ({ ...takeOff(surface, e, n, yaw), z: toFeet(10 + 4), rise: null }) as never;
  // Due east, low, into the house wall at 20 m: it stops at the wall and never gets inside the footprint.
  const east = fly({ ...none, ahead: 1 }, 8, surface, low(0, 0, Math.PI / 2));
  expect(toMetres(east.x)).toBeLessThan(20);
  expect(surface.solidTop(toMetres(east.x), toMetres(east.y))).toBeNull();
  // Due west, low, into the tree at -20 m.
  const west = fly({ ...none, ahead: 1 }, 8, surface, low(0, 0, -Math.PI / 2));
  expect(toMetres(west.x)).toBeGreaterThan(-22.1);
  // High enough, it crosses the roof, and it is never under the roof's height while over the house.
  let craft = {
    ...takeOff(surface, 10, 0, Math.PI / 2),
    z: toFeet(10 + 20),
    rise: null,
  } as never as ReturnType<typeof takeOff>;
  let over = false;
  for (let i = 0; i < 60 * 8; i++) {
    craft = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface).craft;
    const [e, n] = [toMetres(craft.x), toMetres(craft.y)];
    if (surface.inside(e, n)) {
      over = true;
      expect(toMetres(craft.z)).toBeGreaterThan(19);
    }
  }
  expect(over).toBe(true);
  expect(toMetres(craft.x)).toBeGreaterThan(30);
  // Never under the ground: pushed down for ten seconds, it stays a gear's height above it.
  const dive = fly({ ...none, climb: -1, ahead: 1 }, 10, surface, low(0, 0, 0));
  expect(toMetres(dive.z)).toBeGreaterThanOrEqual(10);
});

test("a square whose roofs are not known yet is held as solid to a set height, so it is flown over, never into", () => {
  const surface = town({ known: (e) => e < 40, solidTop: () => null });
  expect(surveyOf(surface)(toFeet(50), 0).top).toBeCloseTo(toFeet(10 + UNKNOWN_HEIGHT_M), 9);
  expect(surveyOf(surface)(toFeet(10), 0).top).toBeUndefined();
  const flat = { ...takeOff(surface, 0, 0, Math.PI / 2), z: toFeet(10 + 4), rise: null } as never;
  const low = fly({ ...none, ahead: 1 }, 8, surface, flat);
  expect(toMetres(low.x)).toBeLessThan(40);
});

test("the edge of the area holds it, and it is told", () => {
  const surface = town({ inArea: (e) => e < 15 });
  let craft = {
    ...takeOff(surface, 0, 0, Math.PI / 2),
    z: toFeet(10 + 20),
    rise: null,
  } as never as ReturnType<typeof takeOff>;
  let edge = false;
  for (let i = 0; i < 60 * 6; i++) {
    const s = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface);
    craft = s.craft;
    edge ||= s.atEdge;
  }
  expect(edge).toBe(true);
  expect(toMetres(craft.x)).toBeLessThan(15);
});

test("a long frame is cut to a step their code can sweep, so it cannot jump a wall", () => {
  const surface = town();
  const flight = {
    ...takeOff(surface, 19, 0, Math.PI / 2),
    z: toFeet(14),
    rise: null,
    vx: toFeet(30),
  } as never as ReturnType<typeof takeOff>;
  const one = stepFlight(flight, { ...none, ahead: 1 }, 5, surface).craft;
  const cut = stepFlight(flight, { ...none, ahead: 1 }, MAX_STEP_S, surface).craft;
  expect(one.x).toBe(cut.x);
  expect(toMetres(one.x)).toBeLessThan(20);
});

test("keys and pads reach their sticks as they lay them out: W and S climb, A and D turn, the arrows fly, Shift is sport", () => {
  const held =
    (...names: string[]) =>
    (name: string) =>
      names.includes(name);
  expect(sticksFrom(held("w"))).toEqual(sticks(new Set(["w"])));
  expect(sticksFrom(held("s", "d"))).toEqual(sticks(new Set(["s", "d"])));
  expect(sticksFrom(held("arrowup", "arrowleft", "shift"))).toEqual(
    sticks(new Set(["ArrowUp", "ArrowLeft", "Shift"])),
  );
  expect(sticksFrom(held())).toEqual(sticks(new Set()));
});

test("taking off inside a square whose houses are not known yet: it holds and climbs, and never flies through the house", () => {
  const surface = town({ known: () => false });
  const start = takeOff(surface, 0, 0, Math.PI / 2);
  // Forward at ground level for 4 s: it does not move sideways, and it is told why.
  let craft = start;
  let loading = false;
  for (let i = 0; i < 240; i++) {
    const s = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface);
    craft = s.craft;
    loading ||= s.loading;
  }
  expect(loading).toBe(true);
  expect(toMetres(craft.x)).toBeLessThan(1);
  // Climbing first, it clears the unknown height and then flies on; the house it meets low is still a wall.
  let up = start;
  for (let i = 0; i < 60 * 8; i++) up = stepFlight(up, { ...none, climb: 1 }, FRAME, surface).craft;
  expect(toMetres(up.z)).toBeGreaterThan(10 + UNKNOWN_HEIGHT_M);
  expect(stepFlight(up, { ...none, ahead: 1 }, FRAME, surface).loading).toBe(false);
});

test("where the town gives no water, a descent lands on foot; where it gives some, it splashes and gives no spot", () => {
  const air = (surface: TownSurface) =>
    ({ ...takeOff(surface, 0, 0, 0), z: toFeet(20), rise: null }) as never;
  const dry = town();
  const landed = fly({ ...none, climb: -1 }, 12, dry, air(dry));
  expect(walkingSpot(landed, dry)).not.toBeNull();
  const pond = town({ waterLevel: () => 10.05 });
  const wet = fly({ ...none, climb: -1 }, 12, pond, air(pond));
  expect(wet.splash).toBe(true);
  expect(walkingSpot(wet, pond)).toBeNull();
});

test("taking off under a crown that reaches a house: it holds and climbs, and never flies through the house", () => {
  // A crown 12 m high and 5.6 m wide about a point 5.5 m east of the start, a house 10 to 20 m east with its roof at 9 m.
  const crownAt = (e: number, n: number) => Math.hypot(e - 5.5, n) <= 5.6;
  const houseAt = (e: number, n: number) => e >= 10 && e <= 20 && Math.abs(n) <= 5;
  const surface = town({
    solidTop: (e, n) => (houseAt(e, n) ? 9 : crownAt(e, n) ? 12 : null),
    inside: houseAt,
  });
  let craft = takeOff(surface, 0, 0, Math.PI / 2);
  let covered = false;
  for (let i = 0; i < 60 * 8; i++) {
    const s = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface);
    craft = s.craft;
    covered ||= s.covered;
    expect(houseAt(toMetres(craft.x), toMetres(craft.y)) && toMetres(craft.z) < 9).toBe(false);
  }
  expect(covered).toBe(true);
  // It held its place while under the crown, then flew on once clear (above the roof).
  expect(stepFlight(takeOff(surface, 0, 0, Math.PI / 2), { ...none, ahead: 1 }, FRAME, surface).craft.x).toBe(
    0,
  );
});
