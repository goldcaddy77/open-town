import { expect, test } from "bun:test";
import { floorHeightM, hasBlocks } from "./blocks";

test("the floor drops until 2.2 m of wall is left, never below 0.15 m, never up, and only with blocks under 2.8 m", () => {
  expect(floorHeightM(0.6, 2.5, true)).toBe(0.3);
  expect(floorHeightM(0.6, 2.3, true)).toBe(0.15);
  expect(floorHeightM(0.6, 1.5, true)).toBe(0.15);
  expect(floorHeightM(0.1, 2.3, true)).toBe(0.1);
  expect(floorHeightM(0.25, 2.5, true)).toBe(0.25);
  expect(floorHeightM(0.6, 2.8, true)).toBe(0.6);
  expect(floorHeightM(0.6, 2.5, false)).toBe(0.6);
});

test("blocks are present only as a non-empty list", () => {
  expect([undefined, null, [], "x", {}].map(hasBlocks)).toEqual([false, false, false, false, false]);
  expect(hasBlocks([{}])).toBe(true);
});
