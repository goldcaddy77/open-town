// The canoe and the kayak on Open Cambridge's boat code: the crew boat is untouched by the added argument, the kayak
// turns quicker than the canoe, both are far slower than the crew boat, and the shore keeps them on the water.
import { expect, test } from "bun:test";
import { CREW, createQuad, rowQuad } from "../../../river/sculling.mjs";
import {
  BOATS,
  eastM,
  hullOf,
  northM,
  type PaddleKeys,
  paddlerAt,
  SOURCE_UNIT_M,
  speedMps,
  stepPaddler,
  tuneOf,
  yawOf,
} from "../src/boats";
import { hullFloatsAt, launchSpot } from "../src/shore";

const DT = 1 / 60;
const anywhere = () => true;

function paddle(kind: "canoe" | "kayak", keys: PaddleKeys, seconds: number, from = paddlerAt(kind, 0, 0, 0)) {
  let p = from;
  for (let i = 0; i < seconds * 60; i++) p = stepPaddler(p, keys, DT, anywhere);
  return p;
}

function crew(
  keys: Parameters<typeof rowQuad>[1],
  seconds: number,
  from = createQuad({ at: [0, 0], heading: 0 }),
  tune?: typeof CREW,
) {
  let q = from;
  for (let i = 0; i < seconds * 60; i++) q = rowQuad(q, keys, DT, 0.317, tune);
  return q;
}

test("the crew boat moves exactly as before when rowQuad is given no tuning, or its own defaults", () => {
  // Read from river/sculling.mjs as Open Cambridge wrote it, with the same keys in the same order.
  const plan: [Parameters<typeof rowQuad>[1], number][] = [
    [{ row: true }, 20],
    [{ row: true, sprint: true, right: true }, 6],
    [{ back: true }, 4],
    [{ left: true }, 3],
    [{}, 3],
  ];
  const run = (tune?: typeof CREW) => {
    let q = createQuad({ at: [0, 0], heading: 0 });
    for (const [keys, seconds] of plan) q = crew(keys, seconds, q, tune);
    return q;
  };
  const was = {
    x: 91.02050444480635,
    y: 292.25363401586213,
    heading: 0.7718536319637767,
    speed: 3.230043803464852,
    pace: 4.048942167959373,
    strokes: 10,
    distance: 333.59227246928685,
  };
  expect(run()).toMatchObject(was);
  expect(run(CREW)).toMatchObject(was);
});

test("the tuning in metres converts to the file's unit exactly and names every constant the file's own tuning has", () => {
  // A canoe with the crew's pace and strokes, in the file's unit, would move as the crew: the conversion is exact.
  const t = tuneOf("canoe");
  expect(t.pace * SOURCE_UNIT_M).toBeCloseTo(BOATS.canoe.paceMps, 12);
  expect(t.rudderTopSpeed * SOURCE_UNIT_M).toBeCloseTo(BOATS.canoe.turn.topMps, 12);
  expect(Object.keys(t).sort()).toEqual(Object.keys(CREW).sort());
});

test("steady paddling settles near each boat's pace, and both are far slower than the crew boat", () => {
  const crewMps = crew({ row: true }, 60).pace * SOURCE_UNIT_M;
  for (const kind of ["canoe", "kayak"] as const) {
    const p = paddle(kind, { paddle: true }, 60);
    expect(p.quad.pace * SOURCE_UNIT_M).toBeGreaterThan(BOATS[kind].paceMps * 0.85);
    expect(p.quad.pace * SOURCE_UNIT_M).toBeLessThan(BOATS[kind].paceMps * 1.1);
    expect(speedMps(p)).toBeLessThan(crewMps / 2);
  }
  expect(paddle("kayak", { paddle: true }, 60).quad.pace).toBeGreaterThan(
    paddle("canoe", { paddle: true }, 60).quad.pace,
  );
});

test("the kayak turns quicker than the canoe, at rest and under way, each way", () => {
  for (const side of ["right", "left"] as const) {
    const sign = side === "right" ? 1 : -1;
    const rest = (k: "canoe" | "kayak") => yawOf(paddle(k, { [side]: true }, 2)) * sign;
    expect(rest("kayak")).toBeGreaterThan(rest("canoe") * 1.5);
    expect(rest("canoe")).toBeGreaterThan(0.1);
    const going = (k: "canoe" | "kayak") => {
      const under = paddle(k, { paddle: true }, 20);
      return (yawOf(paddle(k, { paddle: true, [side]: true }, 2, under)) - yawOf(under)) * sign;
    };
    expect(going("kayak")).toBeGreaterThan(going("canoe") * 1.5);
  }
});

test("a boat runs on a few seconds after the last stroke, and backing water stops it sooner", () => {
  const under = paddle("canoe", { paddle: true }, 30);
  const coast = paddle("canoe", {}, 4, under);
  const back = paddle("canoe", { back: true }, 4, under);
  expect(speedMps(coast)).toBeGreaterThan(0);
  expect(speedMps(coast)).toBeLessThan(speedMps(under));
  expect(speedMps(back)).toBeLessThan(speedMps(coast));
});

test("the shore stops the boat: it stays on the water, slides along a bank and keeps its turn", () => {
  const pond = (e: number, n: number) => e > -20 && e < 20 && n > -20 && n < 30;
  const floats = (e: number, n: number, yaw: number) => hullFloatsAt(pond, e, n, yaw, hullOf("canoe"));
  let p = paddlerAt("canoe", 0, 0, 0);
  for (let i = 0; i < 60 * 40; i++) {
    p = stepPaddler(p, { paddle: true, sprint: true }, DT, floats);
    expect(floats(eastM(p), northM(p), yawOf(p))).toBe(true);
  }
  // Against the north bank, stopped there.
  // The bow, half the length ahead of the middle, is at the water's edge, not on the land.
  const bowN = northM(p) + BOATS.canoe.lengthM / 2;
  expect(bowN).toBeLessThanOrEqual(30);
  expect(bowN).toBeGreaterThan(29);
  expect(speedMps(p)).toBeLessThan(0.1);
  // The bank does not hold the turn: it swings away from the bank on the spot.
  const turned = paddle("canoe", { right: true }, 3, p);
  expect(yawOf(turned)).toBeGreaterThan(yawOf(p) + 0.3);
});

test("a boat with no room to move on stays put with no speed", () => {
  const p = stepPaddler(paddle("kayak", { paddle: true }, 3), { paddle: true }, DT, () => false);
  const before = paddle("kayak", { paddle: true }, 3);
  expect(eastM(p)).toBe(eastM(before));
  expect(northM(p)).toBe(northM(before));
  expect(speedMps(p)).toBe(0);
});

test("the bow and the stern stay on the water: at a shore, on a launch, and when a turn swings an end onto land", () => {
  const pond = (e: number, n: number) => e > -20 && e < 20 && n > 20 && n < 40;
  for (const kind of ["canoe", "kayak"] as const) {
    const half = BOATS[kind].lengthM / 2;
    const floats = (e: number, n: number, yaw: number) => hullFloatsAt(pond, e, n, yaw, hullOf(kind));
    // A launch from the land puts the whole hull on the water, stern included.
    const at = launchSpot([0, 10], 0, pond, hullOf(kind))!;
    expect(at[1] - half).toBeGreaterThanOrEqual(20);
    // Held to the far shore, the bow stops at the edge.
    let p = paddlerAt(kind, at[0], at[1], 0);
    for (let i = 0; i < 60 * 60; i++) p = stepPaddler(p, { paddle: true, sprint: true }, DT, floats);
    expect(northM(p) + half).toBeLessThanOrEqual(40);
    expect(northM(p) + half).toBeGreaterThan(39);
    // Turning on the spot against the bank is never refused by the water: every step lies on the water, and it turns.
    for (let i = 0; i < 60 * 6; i++) {
      p = stepPaddler(p, { right: true }, DT, floats);
      expect(floats(eastM(p), northM(p), yawOf(p))).toBe(true);
    }
    expect(Math.abs(yawOf(p))).toBeGreaterThan(0.5);
  }
});
