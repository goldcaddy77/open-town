// Which squares a water outline is filed in, and which layers hold water: the parts of the publish a database is not needed for.
import { expect, test } from "bun:test";
import { cellsTouched, isWaterLayer } from "../src/publish/water";

const ring = (w: number, s: number, e: number, n: number): [number, number][] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];

test("a lake across four squares is filed in all four, and one inside a square in that square alone", () => {
  expect(cellsTouched([ring(150, 150, 250, 250)], 200).sort()).toEqual(["0_0", "0_1", "1_0", "1_1"]);
  expect(cellsTouched([ring(20, 20, 60, 60)], 200)).toEqual(["0_0"]);
});

test("a lake that passes over a square with no vertex in it still lies in it", () => {
  expect(cellsTouched([ring(-50, 50, 450, 90)], 200).sort()).toEqual(["-1_0", "0_0", "1_0", "2_0"]);
});

test("a lake holding a whole square with none of its edge in that square lies in it", () => {
  expect(cellsTouched([ring(-300, -300, 500, 500)], 200)).toContain("1_1");
});

test("a diagonal lake leaves the squares its bounding box holds but it does not touch", () => {
  const thin: [number, number][] = [
    [0, 0],
    [590, 590],
    [600, 580],
    [10, -10],
  ];
  expect(cellsTouched([thin], 200)).not.toContain("2_0");
  expect(cellsTouched([thin], 200)).toContain("1_1");
});

test("no ring lies in no square", () => {
  expect(cellsTouched([], 200)).toEqual([]);
});

test("a surface layer with the water look, or level, holds water; paving and other recipes do not", () => {
  expect(isWaterLayer({ recipe: "surface", look: "water" })).toBe(true);
  expect(isWaterLayer({ recipe: "surface", level: true })).toBe(true);
  expect(isWaterLayer({ recipe: "surface" })).toBe(false);
  expect(isWaterLayer({ recipe: "surface", level: false })).toBe(false);
  expect(isWaterLayer({ recipe: "ribbon", level: true })).toBe(false);
  expect(isWaterLayer(null)).toBe(false);
});
