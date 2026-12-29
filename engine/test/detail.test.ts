// Levels of detail and the budget table, counted on the street scene with no browser.
import { expect, test } from "bun:test";
import { BUDGET, countScene, HYSTERESIS_M, levelAt } from "../src/scene";
import { loadScene } from "./scenes";

test("levels start at 60 m and 150 m, with ten metres of hysteresis", () => {
  expect([0, 59, 60, 149, 150, 400].map((d) => levelAt(d))).toEqual([0, 0, 1, 1, 2, 2]);
  expect(HYSTERESIS_M).toBe(10);
  // Moving out, the level holds until 5 m past the edge; moving in, until 5 m inside it.
  expect(levelAt(64, 0)).toBe(0);
  expect(levelAt(65, 0)).toBe(1);
  expect(levelAt(56, 1)).toBe(1);
  expect(levelAt(54, 1)).toBe(0);
  expect(levelAt(154, 1)).toBe(1);
  expect(levelAt(155, 1)).toBe(2);
  expect(levelAt(146, 2)).toBe(2);
  expect(levelAt(144, 2)).toBe(1);
});

const { houses } = loadScene("street");
const PHONE = BUDGET.draw_calls.phone;

for (const level of [0, 1, 2] as const) {
  test(`street at level ${level}: every home and the scene are inside the phone budgets`, () => {
    const c = countScene(houses, () => level);
    for (const n of c.homes) expect(n).toBeLessThanOrEqual(BUDGET.home_triangles[level]);
    expect(c.triangles).toBeLessThanOrEqual(BUDGET.triangles.phone);
    expect(c.drawCalls).toBeLessThanOrEqual(PHONE);
    expect(c.geometryBytes).toBeLessThanOrEqual(BUDGET.geometry_mb * 1024 * 1024);
  });
}

test("a home at 200 m is under its cap, and detail thins as the level rises", () => {
  const c = countScene(houses, () => levelAt(200));
  expect(c.levels.every((l) => l === 2)).toBe(true);
  for (const n of c.homes) expect(n).toBeLessThanOrEqual(200);
  const t = [0, 1, 2].map((l) => countScene(houses, () => l as 0 | 1 | 2).triangles);
  expect(t[1]!).toBeLessThan(t[0]!);
  expect(t[2]!).toBeLessThan(t[1]!);
});
