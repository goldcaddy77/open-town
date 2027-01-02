// The car's driving is Open Cambridge's own file run in metres: for the same input it gives what their file gives in
// its own unit, turned to metres. The solids and the ground are the town's: a house or a tree stops the car, and
// the car stands on the ground.
import { expect, test } from "bun:test";
import { drive, roadway, takeWheel } from "../../../viewer/take-wheel.mjs";
import { type Controls, poseOf, startCar, stepCar, theirWorld, type World } from "../src/drive";

const OPEN_ROAD = 0.3048; // metres in their unit, written again here so a wrong one in the adapter is caught
const STEP = 1 / 60;
const none: Controls = { gas: false, brake: false, left: false, right: false };
const wide: World["roads"] = [
  {
    line: [
      [0, -3000],
      [0, 3000],
    ],
    width: 40,
  },
];
const open: World = { blocked: () => false, groundHeight: () => 0, roads: wide };

/** One stretch of the same input, as `[what is held, seconds]`. */
type Plan = [Partial<Controls>, number][];

/** Their file, driven directly in its own unit, on the same street: the reference. */
function theirs(plan: Plan, heading = 0) {
  const half = 20 / OPEN_ROAD;
  const car = takeWheel({ x: 0, y: 0, heading }, 0, 15, "car", undefined);
  const road = roadway([
    {
      points: [
        [0, -3000 / OPEN_ROAD],
        [0, 3000 / OPEN_ROAD],
      ],
      lane: half - 4,
      parked: half - 1,
    },
  ]);
  const out: { x: number; y: number; heading: number; speed: number }[] = [];
  for (const [held, seconds] of plan)
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      (drive as (...args: unknown[]) => unknown)(car, held, STEP, road, [], null, null, () => 0, null);
      out.push({ x: car.x, y: car.y, heading: car.heading, speed: car.speed });
    }
  return out;
}

function ours(plan: Plan, world: World = open, heading = 0) {
  const car = startCar(0, 0, heading);
  const w = theirWorld(world);
  const out = [];
  for (const [held, seconds] of plan)
    for (let i = 0; i < Math.round(seconds * 60); i++) out.push(stepCar(car, { ...none, ...held }, STEP, w));
  return out;
}

const PLANS: Record<string, Plan> = {
  "gas from a stop": [[{ gas: true }, 6]],
  "gas then a turn to the right": [
    [{ gas: true }, 3],
    [{ gas: true, right: true }, 2],
  ],
  "gas then a turn to the left": [
    [{ gas: true }, 3],
    [{ gas: true, left: true }, 2],
  ],
  "gas, then the brake to a stop, then on into reverse": [
    [{ gas: true }, 4],
    [{ brake: true }, 6],
  ],
};

for (const [name, plan] of Object.entries(PLANS))
  test(`${name}: position, heading and speed are what their file gives, in metres`, () => {
    const want = theirs(plan);
    const got = ours(plan);
    expect(got).toHaveLength(want.length);
    want.forEach((w, i) => {
      const g = got[i]!;
      expect(g.e).toBeCloseTo(w.x * OPEN_ROAD, 9);
      expect(g.n).toBeCloseTo(w.y * OPEN_ROAD, 9);
      expect(g.yaw).toBeCloseTo(w.heading, 9);
      expect(g.speedMps).toBeCloseTo(w.speed * OPEN_ROAD, 9);
    });
  });

test("the numbers are metres: a second of gas gives 9 to 12 metres a second, and the top is 40 mph", () => {
  const second = ours([[{ gas: true }, 1]]).at(-1)!;
  expect(second.speedMps).toBeGreaterThan(9);
  expect(second.speedMps).toBeLessThan(12.2);
  const top = ours([[{ gas: true }, 10]]).at(-1)!;
  expect(top.speedMps).toBeLessThanOrEqual(17.9);
  expect(top.speedMps).toBeGreaterThan(15);
});

test("steering to the right turns the nose clockwise, to the left the other way, and braking stops the car", () => {
  const right = ours([[{ gas: true, right: true }, 2]]).at(-1)!;
  const left = ours([[{ gas: true, left: true }, 2]]).at(-1)!;
  expect(right.yaw).toBeGreaterThan(0.3);
  expect(left.yaw).toBeLessThan(-0.3);
  const stopped = ours([
    [{ gas: true }, 4],
    [{ brake: true }, 3],
  ]).at(-1)!;
  expect(stopped.speedMps).toBeLessThan(0.2);
});

test("a car off every street grips less than one on a street, so its speed is lower", () => {
  const on = ours([[{ gas: true }, 8]]).at(-1)!;
  const off = ours([[{ gas: true }, 8]], { ...open, roads: [] }).at(-1)!;
  expect(off.speedMps).toBeLessThan(on.speedMps - 2);
});

/** A house: a rectangle across the road ahead. A tree: a trunk on the line the car drives. */
const HOUSE = { e: [-10, 10], n: [100, 120] } as const;
const TREE = { e: 0, n: 40, radius: 0.5 };
const solids = (e: number, n: number) =>
  (e >= HOUSE.e[0] && e <= HOUSE.e[1] && n >= HOUSE.n[0] && n <= HOUSE.n[1]) ||
  Math.hypot(e - TREE.e, n - TREE.n) <= TREE.radius;

test("the car stops at a tree and at a house in its way, and its middle is never inside either", () => {
  const car = startCar(0, 0, 0);
  const w = theirWorld({ ...open, blocked: solids });
  let inside = 0;
  let farthest = 0;
  for (let i = 0; i < 60 * 12; i++) {
    const p = stepCar(car, { ...none, gas: true }, STEP, w);
    if (solids(p.e, p.n)) inside++;
    farthest = Math.max(farthest, p.n);
  }
  expect(inside).toBe(0);
  // It reached the tree and could go no farther: the tree is at 40 m and the car is 4.6 m long.
  expect(farthest).toBeGreaterThan(30);
  expect(farthest).toBeLessThan(TREE.n);
  // From beside the tree it meets the house and stops short of it.
  const beside = startCar(5, 50, 0);
  let far = 0;
  for (let i = 0; i < 60 * 15; i++) {
    const p = stepCar(beside, { ...none, gas: true }, STEP, w);
    expect(solids(p.e, p.n)).toBe(false);
    far = Math.max(far, p.n);
  }
  expect(far).toBeGreaterThan(80);
  expect(far).toBeLessThan(HOUSE.n[0]);
});

test("the car stands on the ground, up a slope and down again", () => {
  const slope = (_e: number, n: number) => 0.08 * n;
  const car = startCar(0, 0, 0);
  const w = theirWorld({ ...open, groundHeight: slope });
  let p = poseOf(car);
  for (let i = 0; i < 60 * 8; i++) p = stepCar(car, { ...none, gas: true }, STEP, w);
  expect(p.n).toBeGreaterThan(50);
  expect(p.u).toBeCloseTo(slope(p.e, p.n), 1);
  // A slope slows it: the same eight seconds on the level go farther.
  const level = ours([[{ gas: true }, 8]]).at(-1)!;
  expect(p.n).toBeLessThan(level.n);
  const down = startCar(0, 0, Math.PI);
  let d = poseOf(down);
  for (let i = 0; i < 60 * 4; i++) d = stepCar(down, { ...none, gas: true }, STEP, w);
  expect(d.n).toBeLessThan(-10);
  expect(d.u).toBeCloseTo(slope(d.e, d.n), 1);
});
