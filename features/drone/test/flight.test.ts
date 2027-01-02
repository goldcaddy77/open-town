// The adapter around Open Cambridge's drone: their flight, in feet, over our town in metres.
import { expect, test } from "bun:test";
import { flyDrone, launch, sticks } from "../../../viewer/drone.mjs";
import { walkingLanding } from "../../../viewer/drone-landing.mjs";
import {
  type Clearance,
  DEFAULT_CLEARANCE,
  homeOf,
  lowestAllowed,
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
    buildingTop: (e, n, r) =>
      Math.hypot(Math.max(20 - e, 0, e - 30), Math.max(-5 - n, 0, n - 5)) <= r ? 19 : null,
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

/** The house of `town()` has its roof at 19 m, its west wall at 20 m, and the ground is 10 m. */
const WEST_WALL_M = 20;
const ROOF_M = 19;
const still = (craft: ReturnType<typeof takeOff>, e: number, n: number, z: number) =>
  ({ ...craft, x: toFeet(e), y: toFeet(n), z: toFeet(z), rise: null }) as never as ReturnType<typeof takeOff>;

test("flying low at a house, it stops the town's wall distance short of the wall, and a town's own distance moves where", () => {
  const surface = town();
  for (const wallM of [DEFAULT_CLEARANCE.wallM, 3]) {
    const clear: Clearance = { roofM: 6, wallM };
    let craft = still(takeOff(surface, 0, 0, Math.PI / 2, clear), 0, 0, 14);
    let kept = false;
    for (let i = 0; i < 60 * 10; i++) {
      const s = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface, clear);
      craft = s.craft;
      kept ||= s.keptOff;
    }
    expect(kept).toBe(true);
    expect(toMetres(craft.x)).toBeLessThanOrEqual(WEST_WALL_M - wallM);
    expect(toMetres(craft.x)).toBeGreaterThan(WEST_WALL_M - wallM - 1.5);
  }
});

test("it keeps the town's height above a roof: held at it going down over the roof, and it crosses above it, with a town's own height moving the floor", () => {
  const surface = town();
  for (const roofM of [DEFAULT_CLEARANCE.roofM, 2]) {
    const clear: Clearance = { roofM, wallM: 8 };
    // Over the middle of the roof, pushed down for ten seconds: it stops at the roof plus the height.
    let down = still(takeOff(surface, 0, 0, 0, clear), 25, 0, ROOF_M + 10);
    for (let i = 0; i < 600; i++)
      down = stepFlight(down, { ...none, climb: -1 }, FRAME, surface, clear).craft;
    expect(toMetres(down.z)).toBeGreaterThanOrEqual(ROOF_M + roofM - 0.06);
    expect(toMetres(down.z)).toBeLessThan(ROOF_M + roofM + 0.5);
    // Flying across at that height, it passes over the house and out the far side.
    let across = still(takeOff(surface, 0, 0, Math.PI / 2, clear), 5, 0, ROOF_M + roofM + 0.5);
    for (let i = 0; i < 60 * 8; i++)
      across = stepFlight(across, { ...none, ahead: 1 }, FRAME, surface, clear).craft;
    expect(toMetres(across.x)).toBeGreaterThan(38);
  }
});

test("it is lower than the clearance only over the spot it took off from: up and down there, and it lands there", () => {
  const surface = town();
  // A spot 2 m from the west wall: the drone starts in the air at the lowest height allowed there.
  const start = takeOff(surface, 18, 0, 0);
  expect(toMetres(start.z)).toBeCloseTo(lowestAllowed(surface, 18, 0, DEFAULT_CLEARANCE)!, 6);
  expect(toMetres(start.z)).toBeCloseTo(ROOF_M + DEFAULT_CLEARANCE.roofM, 6);
  // Open ground takes off from the ground, as it did.
  expect(toMetres(takeOff(surface, -40, 0, 0).z)).toBeCloseTo(10 + toMetres(0.4), 6);
  // Down over that spot it lands, and the walker is put down there.
  const landed = fly({ ...none, climb: -1 }, 15, surface, start);
  expect(landed.landed).toBe(true);
  expect(walkingSpot(landed, surface)).toEqual([expect.closeTo(18, 6), expect.closeTo(0, 6)]);
  // Low over it, it does not fly sideways; it is told to climb.
  const low = stepFlight({ ...landed, landed: false, z: toFeet(12) }, { ...none, ahead: 1 }, FRAME, surface);
  expect(low.covered).toBe(true);
  expect(low.craft.x).toBe(landed.x);
  // Flown away above the clearance and brought back down elsewhere near the house, it cannot go lower there.
  let away = still(start, 14, 0, ROOF_M + 7);
  for (let i = 0; i < 600; i++) away = stepFlight(away, { ...none, climb: -1 }, FRAME, surface).craft;
  expect(away.landed).toBe(false);
  expect(toMetres(away.z)).toBeGreaterThanOrEqual(ROOF_M + DEFAULT_CLEARANCE.roofM - 0.06);
});

test("a link near a house in a square not known yet starts held at the unknown height, and is lifted to the set limits once the houses are known", () => {
  let known = false;
  const surface = town({ known: () => known });
  expect(lowestAllowed(surface, 17, 0, DEFAULT_CLEARANCE)).toBeNull();
  let craft = takeOff(surface, 17, 0, 0);
  expect(toMetres(craft.z)).toBeLessThan(10 + 1);
  // Unknown: it holds its place and climbs no further than it is asked.
  for (let i = 0; i < 120; i++) craft = stepFlight(craft, none, FRAME, surface).craft;
  expect(toMetres(craft.x)).toBeCloseTo(17, 6);
  // Known: the clearance counts before the spot's exemption does, and it rises to the limit, not in one jump.
  known = true;
  const one = stepFlight(craft, none, FRAME, surface).craft;
  expect(toMetres(one.z) - toMetres(craft.z)).toBeLessThan(0.5);
  for (let i = 0; i < 60 * 10; i++) craft = stepFlight(craft, none, FRAME, surface).craft;
  expect(toMetres(craft.z)).toBeCloseTo(ROOF_M + DEFAULT_CLEARANCE.roofM, 1);
  // Then over its own spot it may land again.
  const landed = fly({ ...none, climb: -1 }, 15, surface, craft);
  expect(landed.landed).toBe(true);
});

test("sinking to the floor over a roof while flying out, it slides on at speed and is not held back", () => {
  const surface = town();
  const over = still(takeOff(surface, 0, 0, Math.PI / 2), 25, 0, ROOF_M + DEFAULT_CLEARANCE.roofM + 0.1);
  const withDrop = fly({ ...none, ahead: 1, climb: -1 }, 1, surface, over);
  const without = fly({ ...none, ahead: 1 }, 1, surface, over);
  expect(toMetres(withDrop.x) - 25).toBeGreaterThan(0.9 * (toMetres(without.x) - 25));
  expect(toMetres(withDrop.z)).toBeGreaterThanOrEqual(ROOF_M + DEFAULT_CLEARANCE.roofM - 0.06);
});

test("a diagonal run into the clearance slides along it instead of stopping dead", () => {
  const surface = town();
  // North-east toward the west wall (x = 20, wall distance 8): east is stopped at 12, north carries on along the face.
  let craft = still(takeOff(surface, 0, 0, Math.PI / 4), 5, -4, 14);
  for (let i = 0; i < 60 * 6; i++) craft = stepFlight(craft, { ...none, ahead: 1 }, FRAME, surface).craft;
  const [e, n] = [toMetres(craft.x), toMetres(craft.y)];
  // Never nearer than the wall distance to the house (x 20 to 30, y -5 to 5), and it went on past the corner.
  expect(Math.hypot(Math.max(20 - e, 0), Math.max(-5 - n, 0, n - 5))).toBeGreaterThanOrEqual(7.99);
  expect(n).toBeGreaterThan(10);
});

test("a drone with its motors out near a house falls and crashes, and is put back where it took off", () => {
  const surface = town();
  const home = takeOff(surface, 5, 0, 0.5);
  const failed = { ...still(home, 15, 0, ROOF_M + 7), failed: true } as never as ReturnType<typeof takeOff>;
  let craft = failed;
  for (let i = 0; i < 60 * 30 && !craft.crashed; i++) craft = stepFlight(craft, none, FRAME, surface).craft;
  expect(craft.crashed).toBe(true);
  const back = homeOf(craft);
  expect(back.e).toBeCloseTo(5, 6);
  expect(back.n).toBeCloseTo(0, 6);
  expect(back.yaw).toBeCloseTo(0.5, 6);
});

test("a crash puts it back where it took off, facing the way it faced, and not where it fell", () => {
  const surface = town();
  const yaw = 1.2;
  const from = {
    ...takeOff(surface, -40, 7, yaw),
    failed: true,
    z: toFeet(10 + 60),
    rise: null,
    vx: toFeet(20),
  };
  let craft = from as never as ReturnType<typeof takeOff>;
  for (let i = 0; i < 60 * 20 && !craft.crashed; i++) craft = stepFlight(craft, none, FRAME, surface).craft;
  expect(craft.crashed).toBe(true);
  // It fell well away from where it took off...
  expect(Math.abs(toMetres(craft.x) + 40)).toBeGreaterThan(5);
  // ...and the walker is put down at the spot it took off from.
  const home = homeOf(craft);
  expect(home.e).toBeCloseTo(-40, 6);
  expect(home.n).toBeCloseTo(7, 6);
  expect(home.yaw).toBeCloseTo(yaw, 6);
});
