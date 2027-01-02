// The drone's rules, on a small invented world: a flat field, one house, one tree, and a step in the ground.
import { expect, test } from "bun:test";
import {
  type Command,
  ceilingAt,
  floorAt,
  inAir,
  type Limits,
  land,
  lookPitch,
  NO_COMMAND,
  onGround,
  type Speeds,
  type State,
  step,
  takeOff,
  type World,
} from "../src/flight";

const LIMITS: Limits = {
  roofClearanceM: 8,
  wallClearanceM: 12,
  ceilingM: 100,
  groundGapM: 1.5,
  takeoffM: 20,
};
const SPEEDS: Speeds = { cruiseMps: 10, climbMps: 5, landMps: 3, turnRps: 1.6, easePerS: 4 };

/** A house 10 m square with its roof at 9 m, from e 0 to 10 and n 0 to 10; a crown at (40, 0) to 12 m; ground at 0. */
function world(over: Partial<World> = {}): World {
  const near = (e: number, n: number, r: number) => e >= -r && e <= 10 + r && n >= -r && n <= 10 + r;
  return {
    ground: () => 0,
    roofTop: (e, n, r) => (near(e, n, r) ? 9 : null),
    crownTop: (e, n) => (Math.hypot(e - 40, n) <= 2 ? 12 : null),
    ...over,
  };
}
const fly = (w: World, s: State, cmd: Command, seconds: number, dt = 0.05) => {
  let state = s;
  const events: (string | null)[] = [];
  for (let t = 0; t < seconds; t += dt) {
    const r = step(w, LIMITS, SPEEDS, state, cmd, dt);
    state = r.state;
    if (r.event) events.push(r.event);
    if (r.event === "landed" || r.event === "crashed") break;
  }
  return { state, events };
};
const at = (e: number, n: number, y: number, yaw = 0): State => inAir(world(), LIMITS, e, n, y, yaw);
const NORTH: Command = { ...NO_COMMAND, forward: 1 };

test("the floor is the ground plus a gap in the open, and the roof plus its clearance near a house", () => {
  expect(floorAt(world(), LIMITS, 100, 100)).toBe(1.5);
  // Within the wall distance (12 m) of the house, above its roof by the clearance (8 m).
  expect(floorAt(world(), LIMITS, 20, 5)).toBe(17);
  expect(floorAt(world(), LIMITS, 22.5, 5)).toBe(1.5);
  expect(ceilingAt(world(), LIMITS, 100, 100)).toBe(100);
});

test("a spot too low or too close to a house is moved up to the limits, and one too high down, never sideways", () => {
  const low = inAir(world(), LIMITS, 5, 5, 2, 0);
  expect([low.e, low.n, low.y]).toEqual([5, 5, 17]);
  const close = inAir(world(), LIMITS, 20, 5, 5, 0);
  expect([close.e, close.y]).toEqual([20, 17]);
  expect(inAir(world(), LIMITS, 100, 100, 0.2, 0).y).toBe(1.5);
  expect(inAir(world(), LIMITS, 100, 100, 500, 0).y).toBe(100);
  // A spot already clear of every limit is left where it is.
  expect(inAir(world(), LIMITS, 100, 100, 30, 0).y).toBe(30);
  // Inside a crown, above it.
  expect(inAir(world(), LIMITS, 40, 0, 5, 0).y).toBe(12.5);
});

test("take-off climbs straight up to the take-off height and then flies", () => {
  const r = takeOff(world(), onGround(world(), 100, 100, 0));
  expect(r.refused).toBeNull();
  // The stick is ignored on the way up: it does not move sideways.
  const rising = fly(world(), r.state, NORTH, 2);
  expect(rising.state.phase).toBe("takeoff");
  expect([rising.state.e, rising.state.n]).toEqual([100, 100]);
  expect(rising.state.y).toBeCloseTo(10, 1);
  const up = fly(world(), r.state, NO_COMMAND, 10);
  expect(up.state.phase).toBe("flying");
  expect(up.state.y).toBeGreaterThanOrEqual(19.8);
});

test("take-off beside a house climbs above the roof's clearance, not only to the usual height", () => {
  const up = fly(world(), takeOff(world(), onGround(world(), 15, 5, 0)).state, NO_COMMAND, 10);
  expect(up.state.y).toBeGreaterThanOrEqual(floorAt(world(), LIMITS, 15, 5));
});

test("take-off under a crown is refused, and nothing on the ground moves", () => {
  const s = onGround(world(), 40, 0, 0);
  const r = takeOff(world(), s);
  expect(r).toEqual({ state: s, refused: "tree" });
  expect(fly(world(), s, NORTH, 2).state).toEqual(s);
  // A drone in the air is not started again.
  expect(takeOff(world(), at(100, 100, 30)).state.phase).toBe("flying");
});

test("flying forward goes the way it faces, and turning changes the way", () => {
  const north = fly(world(), at(100, 100, 30), NORTH, 2).state;
  expect(north.n).toBeGreaterThan(110);
  expect(Math.abs(north.e - 100)).toBeLessThan(1e-6);
  const east = fly(world(), at(100, 100, 30, Math.PI / 2), NORTH, 2).state;
  expect(east.e).toBeGreaterThan(110);
  const turned = fly(world(), at(100, 100, 30), { ...NO_COMMAND, turn: 1 }, 1).state;
  expect(turned.yaw).toBeCloseTo(1.6, 6);
  expect([turned.e, turned.n]).toEqual([100, 100]);
});

test("letting go of the stick hovers: the speed dies away and it stays at its height", () => {
  const moving = fly(world(), at(100, 100, 30), NORTH, 2).state;
  expect(Math.hypot(moving.ve, moving.vn)).toBeGreaterThan(5);
  const hover = fly(world(), moving, NO_COMMAND, 4).state;
  expect(Math.hypot(hover.ve, hover.vn)).toBeLessThan(0.01);
  expect(hover.y).toBe(30);
  const stopped = fly(world(), hover, NO_COMMAND, 2).state;
  expect(Math.hypot(stopped.e - hover.e, stopped.n - hover.n)).toBeLessThan(1e-6);
  expect(stopped.y).toBe(30);
});

test("climb and descend move it up and down, and it never goes under its floor or over its ceiling", () => {
  const up = fly(world(), at(100, 100, 30), { ...NO_COMMAND, climb: 1 }, 40).state;
  expect(up.y).toBe(100);
  const down = fly(world(), at(100, 100, 30), { ...NO_COMMAND, climb: -1 }, 40);
  // Held at the gap above the ground: it does not pass through it, and that is no crash.
  expect(down.state.y).toBe(1.5);
  expect(down.events).toEqual([]);
});

test("it is held off a house wall at the set distance, below the roof's limit, and slides along it", () => {
  // At 5 m, flying east at a house whose wall distance is 12 m: stops 12 m short of the wall at e = 0.
  const w = world();
  const head = fly(w, at(-40, 5, 5, Math.PI / 2), NORTH, 12);
  expect(head.state.e).toBeLessThanOrEqual(-12 + 1e-6);
  expect(head.state.e).toBeGreaterThan(-13.5);
  expect(head.events).toContain("held-off");
  expect(head.state.ve).toBe(0);
  // Flying north-east into it, it keeps the north part and slides along the wall distance.
  const slide = fly(w, at(-30, -20, 5, Math.PI / 4), NORTH, 5).state;
  expect(slide.n).toBeGreaterThan(-20);
  expect(slide.e).toBeLessThanOrEqual(-12 + 1e-6);
});

test("above the roof's limit it flies over the house and is not held", () => {
  const over = fly(world(), at(-20, 5, 20, Math.PI / 2), NORTH, 5);
  expect(over.state.e).toBeGreaterThan(20);
  expect(over.events).toEqual([]);
  // Coming down over the roof it stops at the limit: roof 9 m plus 8 m.
  const low = fly(world(), at(5, 5, 20), { ...NO_COMMAND, climb: -1 }, 10).state;
  expect(low.y).toBe(17);
});

test("it is never seen closer to a house than the limits, whatever it does", () => {
  const w = world();
  let s = at(-40, -40, 5);
  let worst = Infinity;
  for (let t = 0; t < 400; t++) {
    const cmd: Command = {
      forward: Math.sin(t / 7) > -0.3 ? 1 : 0,
      right: Math.cos(t / 11),
      climb: Math.sin(t / 23),
      turn: Math.sin(t / 5),
    };
    s = step(w, LIMITS, SPEEDS, s, cmd, 0.05).state;
    worst = Math.min(worst, s.y - floorAt(w, LIMITS, s.e, s.n));
  }
  expect(worst).toBeGreaterThanOrEqual(-1e-6);
});

test("flying into a tree crash puts it back on the ground where it took off, ready again", () => {
  const w = world();
  const s = { ...at(30, 0, 8, Math.PI / 2), home: { e: 3, n: -30, yaw: 1 } };
  const r = fly(w, s, NORTH, 5);
  expect(r.events).toEqual(["crashed"]);
  expect(r.state).toMatchObject({ phase: "ready", e: 3, n: -30, y: 0, yaw: 1, ve: 0, vn: 0, vy: 0 });
  // Over the crown, it passes.
  expect(fly(w, at(20, 0, 14, Math.PI / 2), NORTH, 5).events).toEqual([]);
});

test("ground that rises above it is a crash, a slope it can rise over is not", () => {
  const cliff = world({ ground: (e) => (e > 50 ? 20 : 0) });
  const r = fly(cliff, at(30, 20, 5, Math.PI / 2), NORTH, 5);
  expect(r.events).toEqual(["crashed"]);
  const slope = world({ ground: (e) => Math.max(0, e - 30) * 0.2 });
  const up = fly(slope, at(30, 20, 5, Math.PI / 2), NORTH, 5);
  expect(up.events).toEqual([]);
  expect(up.state.y).toBeGreaterThanOrEqual(slope.ground(up.state.e, up.state.n) + 1.5 - 1e-6);
});

test("landing is refused near a house and over a tree, and allowed over open ground", () => {
  const near = at(20, 5, 30);
  expect(land(world(), LIMITS, near)).toEqual({ state: near, refused: "house" });
  const over = at(40, 0, 30);
  expect(land(world(), LIMITS, over)).toEqual({ state: over, refused: "tree" });
  const open = at(100, 100, 30);
  const r = land(world(), LIMITS, open);
  expect(r.refused).toBeNull();
  expect(r.state.phase).toBe("landing");
  // Asking on the ground, or twice, changes nothing.
  const ground = onGround(world(), 100, 100, 0);
  expect(land(world(), LIMITS, ground).state).toBe(ground);
  expect(land(world(), LIMITS, r.state).state).toBe(r.state);
});

test("a landing comes straight down, slowly at the end, and says it landed on the ground", () => {
  const r = fly(world(), land(world(), LIMITS, at(100, 100, 30)).state, NORTH, 30);
  expect(r.events).toEqual(["landed"]);
  expect(r.state).toMatchObject({ e: 100, n: 100, y: 0 });
  // The last metres are slower than the first.
  const w = world();
  const fast = step(w, LIMITS, SPEEDS, land(w, LIMITS, at(100, 100, 30)).state, NO_COMMAND, 0.05).state;
  const slow = step(w, LIMITS, SPEEDS, land(w, LIMITS, at(100, 100, 2)).state, NO_COMMAND, 0.05).state;
  expect(-fast.vy).toBeGreaterThan(-slow.vy);
});

test("the camera never looks straight up or down", () => {
  expect(lookPitch(0, -10)).toBe(0.5);
  expect(lookPitch(0, 10)).toBe(-1.2);
  expect(lookPitch(-0.3, 0.1)).toBeCloseTo(-0.4);
});

test("the flight is held at the area's edge", () => {
  const w = world({ inArea: (e) => e <= 200 });
  const s = inAir(w, LIMITS, 190, 100, 30, Math.PI / 2);
  const r = fly(w, s, { forward: 1, right: 0, climb: 0, turn: 0 }, 5);
  expect(r.state.e).toBeLessThanOrEqual(200);
  expect(r.state.e).toBeGreaterThan(195);
  // The edge is not a house: no roofs here, and it must never say "held-off".
  expect(r.events).toContain("at-edge");
  expect(r.events).not.toContain("held-off");
});

// A streamed square whose street is not built has no roofs to report: that is "not known", never "nothing here".
// `unbuilt` is what the page answers from before the street arrives, or for any moment but today's.
const unbuilt = (): World => world({ roofTop: () => null, crownTop: () => null, known: () => false });

test("where the roofs are not known it keeps the take-off height, it does not sink to the ground gap", () => {
  const w = unbuilt();
  expect(floorAt(w, LIMITS, 5, 5)).toBe(20);
  // A link spot 3 m from a wall at 1.6 m is moved up, as it is where the roofs are known (there: roof 9 + 8).
  expect(inAir(w, LIMITS, -3, 5, 1.6, 0).y).toBe(20);
  // Holding Down, it stops at that height and flies into nothing.
  const down = fly(w, inAir(w, LIMITS, -3, 5, 30, 0), { ...NO_COMMAND, climb: -1 }, 6);
  expect(down.state.y).toBe(20);
});

test("where the roofs are not known it is held out of the square below the take-off height, and lands nowhere", () => {
  const known = world({ known: (e) => e < 0 });
  // Low and heading east into the square that is not known: held at its edge.
  const low = { ...inAir(known, LIMITS, -30, 5, 25, Math.PI / 2), y: 10 };
  const r = fly(known, low, { ...NO_COMMAND, forward: 1 }, 6);
  expect(r.state.e).toBeLessThan(0);
  expect(r.events).toContain("held-off");
  // Above the take-off height it may cross.
  const high = fly(known, inAir(known, LIMITS, -30, 5, 25, Math.PI / 2), { ...NO_COMMAND, forward: 1 }, 6);
  expect(high.state.e).toBeGreaterThan(0);
  // Land is refused there, over a roof or not.
  const over = inAir(unbuilt(), LIMITS, 5, 5, 30, 0);
  expect(land(unbuilt(), LIMITS, over)).toEqual({ state: over, refused: "unknown" });
});

test("a known square behaves as before: the same run with roofs known holds it off the wall and refuses to land on the roof", () => {
  const w = world({ known: () => true });
  expect(inAir(w, LIMITS, -3, 5, 1.6, 0).y).toBe(17);
  const over = inAir(w, LIMITS, 5, 5, 30, 0);
  expect(land(w, LIMITS, over).refused).toBe("house");
});
