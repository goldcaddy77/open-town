// The drone through a fake feature context: a town's own settings reach the clearance it takes off at, and without them
// the defaults hold. The flight itself is `flight.test.ts`.
import { expect, test } from "bun:test";
import feature, { townNumber } from "../src/feature";
import { DEFAULT_CLEARANCE } from "../src/flight";

const GROUND_M = 10;
const ROOF_M = 19;
const start = { position: { e: 18, n: 0, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
type Instance = { enter(at: unknown): void };

/** A house with its roof at 19 m whose west wall is 2 m east of the start; the camera is where the drone's eye goes. */
function heightAfterEnter(settings: Record<string, unknown>): number {
  const camera = {
    fov: 60,
    position: {
      y: 0,
      set(_x: number, y: number) {
        this.y = y;
      },
    },
    rotation: { set() {} },
    updateProjectionMatrix() {},
  };
  const ctx = {
    camera,
    town: { manifest: {}, settings },
    input: { setPads() {}, look: () => [0, 0], taps: () => [], held: () => false },
    modes: { leave() {} },
    query: {
      groundHeight: () => GROUND_M,
      obstacleTop: (e: number, n: number, r: number, kind?: string) =>
        kind === "building" && Math.hypot(Math.max(20 - e, 0, e - 30), Math.max(-5 - n, 0, n - 5)) <= r
          ? ROOF_M
          : null,
      obstaclesKnown: () => true,
      waterHeightAt: () => null,
      inside: () => false,
      inArea: () => true,
      nearestRoadPoint: () => null,
    },
    ui: { setHint() {}, setAction() {} },
    invalidate() {},
  };
  const inst = (feature as never as { setup(c: unknown, s: unknown): Instance }).setup(ctx, {});
  inst.enter(start);
  return camera.position.y;
}

test("a town's own roof height reaches the drone: a link near a house starts that far above the roof", () => {
  expect(heightAfterEnter({})).toBeCloseTo(ROOF_M + DEFAULT_CLEARANCE.roofM, 0);
  expect(heightAfterEnter({ "drone.roof_clearance_m": 20 })).toBeCloseTo(ROOF_M + 20, 0);
});

test("a town's own wall distance reaches the drone: a spot that is near enough for the default is clear for a smaller one", () => {
  // The spot is 2 m from the wall: a wall distance of 1 m leaves it on the ground.
  expect(heightAfterEnter({ "drone.wall_clearance_m": 1 })).toBeLessThan(GROUND_M + 3);
  expect(heightAfterEnter({})).toBeGreaterThan(GROUND_M + 10);
});

test("a setting that is no number, or not above zero, leaves the default", () => {
  for (const bad of ["far", 0, -3, Number.NaN, null]) expect(townNumber({ k: bad }, "k", 7)).toBe(7);
  expect(townNumber({ k: 2.5 }, "k", 7)).toBe(2.5);
});
