import { expect, test } from "bun:test";
import { createQuad, rowQuad } from "../../../river/sculling.mjs";
import { driveShare } from "../../../viewer/rowing-stroke.mjs";
import { boatAt, keysFor, stepBoat, stepOnWater } from "../src/boat";
import { floatsAt } from "../src/shore";

const run = (oars: { left: boolean; right: boolean }, seconds: number, from = boatAt(0, 0, 0)) => {
  let b = from;
  for (let i = 0; i < seconds * 60; i++) b = stepBoat(b, oars, 1 / 60);
  return b;
};
const both = { left: true, right: true };
const none = { left: false, right: false };

test("both oars drive the boat straight along its bow (north at yaw 0)", () => {
  const b = run(both, 10);
  expect(b.n).toBeGreaterThan(10);
  expect(Math.abs(b.e)).toBeLessThan(1e-9);
  expect(b.yaw).toBe(0);
});

test("the boat moves exactly as Open Cambridge's rowQuad does, in metres", () => {
  const unit = 0.3048;
  let ours = boatAt(0, 0, 0);
  let theirs = createQuad({ at: [0, 0], heading: 0 });
  for (let i = 0; i < 600; i++) {
    ours = stepBoat(ours, { left: true, right: true }, 1 / 60);
    theirs = rowQuad(theirs, { row: true }, 1 / 60, driveShare(theirs.rate));
  }
  expect(ours.n / unit).toBeCloseTo(theirs.y, 6);
  expect(ours.speed / unit).toBeCloseTo(theirs.speed, 6);
});

test("our two oars become their keys: both row, one rows and steers away from that oar, none rests", () => {
  expect(keysFor({ left: true, right: true })).toEqual({ row: true, left: false, right: false });
  expect(keysFor({ left: true, right: false })).toEqual({ row: true, left: false, right: true });
  expect(keysFor({ left: false, right: true })).toEqual({ row: true, left: true, right: false });
  expect(keysFor({ left: false, right: false })).toEqual({ row: false, left: false, right: false });
});

test("the left oar alone swings the bow right and the right oar alone swings it left", () => {
  expect(run({ left: true, right: false }, 2).yaw).toBeGreaterThan(0.05);
  expect(run({ left: false, right: true }, 2).yaw).toBeLessThan(-0.05);
});

test("with the oars up the boat glides on, slower each second, and never goes backwards", () => {
  const fast = run(both, 4);
  const a = run(none, 1, fast);
  const b = run(none, 1, a);
  expect(a.speed).toBeGreaterThan(0);
  expect(a.speed).toBeLessThan(fast.speed);
  expect(b.speed).toBeLessThan(a.speed);
  expect(b.n).toBeGreaterThan(a.n);
  // It comes to a stop: under the threshold the feature treats as no longer gliding.
  const stopped = run(none, 120, fast).speed;
  expect(stopped).toBeGreaterThanOrEqual(0);
  expect(stopped).toBeLessThan(0.01);
});

test("a turn dies away on its own once the oar is up", () => {
  const turning = run({ left: true, right: false }, 2);
  const after = run(none, 5, turning);
  expect(Math.abs(after.turn)).toBeLessThan(Math.abs(turning.turn) * 0.1);
});

test("speed levels off: thirty seconds of rowing is not much faster than twenty, and stays near their pace", () => {
  expect(run(both, 30).speed - run(both, 20).speed).toBeLessThan(0.5);
  // Their quad holds about 14 of their units a second at twenty strokes a minute.
  expect(run(both, 30).speed).toBeLessThan(6);
  expect(run(both, 30).speed).toBeGreaterThan(3);
});

test("a long frame cannot reverse the boat or blow it up", () => {
  const b = stepBoat({ ...boatAt(0, 0, 0), speed: 1 }, none, 5);
  expect(b.speed).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(b.n)).toBe(true);
});

// A pond is the box e in [-10, 10], n in [-10, 10].
const inBox = (e: number, n: number) => Math.abs(e) <= 10 && Math.abs(n) <= 10;

test("the shore stops the boat and it never ends up on land", () => {
  let b = { ...boatAt(0, 0, 0), speed: 3 };
  for (let i = 0; i < 600; i++) {
    const next = stepBoat(b, both, 1 / 60);
    b = stepOnWater(b, next, inBox, 1 / 60);
    expect(inBox(b.e, b.n)).toBe(true);
  }
  expect(b.n).toBeGreaterThan(9);
  expect(b.speed).toBeLessThan(1);
});

test("a boat meeting the shore at a slant slides along it", () => {
  const from = { ...boatAt(9.9, 0, Math.PI / 4), speed: 2 };
  const to = stepBoat(from, none, 0.1);
  expect(inBox(to.e, to.n)).toBe(false);
  const after = stepOnWater(from, to, inBox, 0.1);
  expect(inBox(after.e, after.n)).toBe(true);
  expect(after.n).toBeGreaterThan(from.n);
  expect(after.speed).toBeLessThan(from.speed);
});

test("a boat hemmed in on both axes stops where it is, and can still turn", () => {
  const from = { ...boatAt(0, 0, 0), speed: 2, turn: 1 };
  const after = stepOnWater(from, { ...from, e: 50, n: 50 }, () => false, 1 / 60);
  expect([after.e, after.n, after.speed, after.turn]).toEqual([0, 0, 0, 1]);
});

// Waters 100 m and more across, each met nose-on by rowing at `yaw` from `start`.
const waters = {
  "a straight shore": { isWater: (_e: number, n: number) => n <= 0, start: [0, -10], yaw: 0 },
  "a slanted shore": { isWater: (e: number, n: number) => e + n <= 0, start: [-8, -8], yaw: Math.PI / 4 },
  "a round pond": {
    isWater: (e: number, n: number) => Math.hypot(e, n) <= 100,
    start: [54, 72],
    yaw: 0.6435,
  },
  "an island": { isWater: (e: number, n: number) => Math.hypot(e, n) >= 20, start: [0, -30], yaw: 0 },
} as const;
for (const [name, w] of Object.entries(waters))
  test(`a boat nose-on to ${name} rows clear with one oar, alike on slow and fast screens`, () => {
    const floats = (e: number, n: number) => floatsAt(w.isWater, e, n);
    const secondsToClear = (hz: number, oars: { left: boolean; right: boolean }) => {
      const step = (b: ReturnType<typeof boatAt>, o: typeof oars) =>
        stepOnWater(b, stepBoat(b, o, 1 / hz), floats, 1 / hz);
      let b = boatAt(w.start[0], w.start[1], w.yaw);
      for (let i = 0; i < 15 * hz; i++) b = step(b, both);
      // It is against the shore: no water a hull's length ahead.
      expect(floats(b.e + Math.sin(b.yaw) * 2, b.n + Math.cos(b.yaw) * 2)).toBe(false);
      for (let i = 1; i <= 60 * hz; i++) {
        b = step(b, oars);
        expect(floats(b.e, b.n)).toBe(true);
        const ahead = [1, 2, 3].every((m) => floats(b.e + Math.sin(b.yaw) * m, b.n + Math.cos(b.yaw) * m));
        if (ahead) return i / hz;
      }
      return Infinity;
    };
    for (const oars of [
      { left: true, right: false },
      { left: false, right: true },
    ]) {
      const times = [30, 60, 120].map((hz) => secondsToClear(hz, oars));
      // Their rudder bites slowly at low speed, so turning off a bank takes tens of seconds, not a few.
      expect(Math.max(...times)).toBeLessThan(40);
      expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2);
    }
  });
