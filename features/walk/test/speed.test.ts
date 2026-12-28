import { expect, test } from "bun:test";
import { createWalls } from "../../../engine/oc/roam.mjs";
import { ringToTenths, toEngine, toMetres } from "../../../engine/src/adapters/frame";
import { WALK_INTENT } from "../../../engine/src/input";
import feature from "../src/feature";
import { speedFor, tapSpeed } from "../src/speed";

const defaults = feature.settings!.parse({});
const speeds = { walk_mps: defaults.speed_mps, run_mps: defaults.run_mps };

test("keys walk briskly, the stick's rim runs about 100 m in 10 s, and pushing further is never slower", () => {
  expect(speedFor(WALK_INTENT, speeds)).toBeGreaterThanOrEqual(2);
  expect(speedFor(WALK_INTENT, speeds)).toBeLessThan(3);
  const full = speedFor(1, speeds);
  expect(100 / full).toBeGreaterThan(9);
  expect(100 / full).toBeLessThan(11);
  // Several times the old 4 m/s run.
  expect(full).toBeGreaterThanOrEqual(2 * 4);
  let last = 0;
  for (let i = 0; i <= 100; i++) {
    const v = speedFor(i / 100, speeds);
    expect(v).toBeGreaterThanOrEqual(last);
    last = v;
  }
  expect(speedFor(0, speeds)).toBe(0);
});

test("tap to walk runs to a far spot and eases into a near one", () => {
  expect(tapSpeed(120, speeds)).toBe(speeds.run_mps);
  expect(tapSpeed(1, speeds)).toBeLessThan(3);
});

// A wall a fraction of a stride thick, crossed at the run speed on a slow phone frame (the loop
// clamps a frame to 0.1 s): the walker stops in front of it, never inside and never beyond.
test("at the top speed on a slow frame the walker cannot pass through a wall", () => {
  const ring: [number, number][] = [
    [5, -20],
    [5.3, -20],
    [5.3, 20],
    [5, 20],
  ];
  const xs = ring.map((p) => toEngine(p[0]));
  const ys = ring.map((p) => toEngine(p[1]));
  const rec = ["wall", 0, "BLDG", [[ringToTenths(ring)]]] as unknown[] & { box?: number[] };
  rec.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const walls = createWalls([rec]);
  const move = (e: number, n: number, de: number, dn: number) => {
    const [x, y] = walls.move(toEngine(e), toEngine(n), toEngine(de), toEngine(dn));
    return [toMetres(x), toMetres(y)] as [number, number];
  };
  for (const dt of [1 / 60, 0.05, 0.1]) {
    let at: [number, number] = [0, 0];
    const step = speedFor(1, speeds) * dt;
    for (let i = 0; i < Math.ceil(20 / step); i++) {
      at = move(at[0], at[1], step, 0);
      expect(walls.inside(toEngine(at[0]), toEngine(at[1]))).toBe(false);
    }
    expect(at[0]).toBeLessThan(5);
    expect(at[0]).toBeGreaterThan(4);
  }
});
