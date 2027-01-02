// The look-ahead the car asks the town's outlines for is the one the engine's road prefetch uses for a car.
import { expect, test } from "bun:test";
import {
  MIN_REACH_MPS as ENGINE_MIN,
  LOOK_AHEAD_S as ENGINE_S,
} from "../../../engine/src/streaming/road-prefetch";
import { LOOK_AHEAD_S, MIN_REACH_MPS, reachM } from "../src/ahead";

test("the car's look-ahead seconds and slowest reach are the engine's for driving", () => {
  expect(LOOK_AHEAD_S).toBe(ENGINE_S);
  expect(MIN_REACH_MPS).toBe(ENGINE_MIN.drive);
});

test("the reach is the distance covered in the look-ahead, never less than the slowest pace's, the same in reverse", () => {
  expect(reachM(0)).toBe(MIN_REACH_MPS * LOOK_AHEAD_S);
  expect(reachM(5)).toBe(MIN_REACH_MPS * LOOK_AHEAD_S);
  expect(reachM(17.9)).toBeCloseTo(17.9 * LOOK_AHEAD_S, 6);
  expect(reachM(-17.9)).toBe(reachM(17.9));
});
