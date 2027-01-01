// What a flyer keeps out of, asked by place: the distance to an outline, and the highest roof or crown near a point.
import { expect, test } from "bun:test";
import { CELL_M, distanceToRing, indexObstacles } from "../src/obstacles";
import type { Obstacle } from "../src/recipes/types";

const square = (e: number, n: number, side: number): [number, number][] => [
  [e, n],
  [e + side, n],
  [e + side, n + side],
  [e, n + side],
  [e, n],
];
const house = (id: string, e: number, n: number, top: number, side = 10): Obstacle => ({
  id,
  kind: "building",
  ring: square(e, n, side),
  top,
});
const crown = (id: string, e: number, n: number, top: number): Obstacle => ({
  id,
  kind: "tree",
  ring: square(e - 2, n - 2, 4),
  top,
});

test("the distance to an outline is zero inside it and the way to the nearest wall outside", () => {
  const ring = square(0, 0, 10);
  expect(distanceToRing(5, 5, ring)).toBe(0);
  expect(distanceToRing(13, 5, ring)).toBeCloseTo(3);
  // Off a corner, the straight way to the corner.
  expect(distanceToRing(13, 14, ring)).toBeCloseTo(5);
});

test("nothing near a point answers null, and a thing just beyond the radius is not near", () => {
  const index = indexObstacles([house("a", 0, 0, 9)]);
  expect(index.topWithin(100, 100, 12)).toBeNull();
  expect(indexObstacles([]).topWithin(0, 0, 50)).toBeNull();
  expect(index.topWithin(22.01, 5, 12)).toBeNull();
  expect(index.topWithin(21.99, 5, 12)).toBe(9);
});

test("the highest of the things in reach is the answer, and a radius of 0 asks what stands on the point", () => {
  const index = indexObstacles([house("low", 0, 0, 6), house("tall", 18, 0, 11)]);
  // Midway between them the tall one is in reach of 12 m, and the low one as well.
  expect(index.topWithin(14, 5, 12)).toBe(11);
  expect(index.topWithin(14, 5, 2)).toBeNull();
  expect(index.topWithin(5, 5, 0)).toBe(6);
  expect(index.topWithin(23, 5, 0)).toBe(11);
});

test("a kind asks for its own: houses and crowns are answered apart", () => {
  const index = indexObstacles([house("h", 0, 0, 9), crown("t", 5, 5, 14)]);
  expect(index.topWithin(5, 5, 0, "building")).toBe(9);
  expect(index.topWithin(5, 5, 0, "tree")).toBe(14);
  expect(index.topWithin(5, 5, 0)).toBe(14);
  expect(index.topWithin(30, 5, 0, "tree")).toBeNull();
});

test("a thing that crosses the edge of a cell is found from both sides of it", () => {
  const across = house("wide", CELL_M - 5, CELL_M - 5, 8, 10);
  const index = indexObstacles([across]);
  expect(index.topWithin(CELL_M - 4, CELL_M - 4, 0)).toBe(8);
  expect(index.topWithin(CELL_M + 4, CELL_M + 4, 0)).toBe(8);
  // Asked from a third cell over, within the radius.
  expect(index.topWithin(CELL_M * 2 + 2, CELL_M, 30)).toBe(8);
  expect(index.topWithin(CELL_M * 2 + 2, CELL_M, 20)).toBeNull();
  // Negative places (west and south of the origin) sit in cells too.
  const west = indexObstacles([house("w", -40, -40, 7)]);
  expect(west.topWithin(-35, -35, 0)).toBe(7);
});

test("a ring with no points is skipped, and the same thing in several cells is counted once", () => {
  const index = indexObstacles([
    { id: "none", kind: "building", ring: [], top: 99 },
    house("big", 0, 0, 5, 100),
  ]);
  expect(index.topWithin(50, 50, 200)).toBe(5);
});
