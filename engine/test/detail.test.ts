// Levels of detail and the budget table, counted on the street scene with no browser.
import { expect, test } from "bun:test";
import { BUDGET, budgetRows, countScene, HYSTERESIS_M, houseGroups, levelAt, SMALL } from "../src/scene";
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

test("inner hysteresis edges hold, and a long jump skips a level", () => {
  expect(levelAt(55, 1)).toBe(1);
  expect(levelAt(145, 2)).toBe(2);
  expect(levelAt(200, 0)).toBe(2);
  expect(levelAt(0, 2)).toBe(0);
});

test("budgetRows lists every row of the table, phone and desktop limits, min and max rows", () => {
  const none = budgetRows({}, true);
  expect(none.every((r) => r.value === null && r.ok === null)).toBe(true);
  expect(none.map((r) => r.row)).toEqual([
    "transfer, first view (KB)",
    "transfer, area (KB)",
    "shell script (KB)",
    "first frame (s)",
    "full detail within 60 m (s)",
    "full detail, everything (s)",
    "tasks over 50 ms",
    "draw calls, phone",
    "triangles, phone",
    "triangles per home, L0",
    "triangles per home, L1",
    "triangles per home, L2",
    "geometry memory (MB)",
    "texture memory (MB)",
    "frame rate (fps)",
  ]);
  const limit = (rows: ReturnType<typeof budgetRows>, name: string) => rows.find((r) => r.row === name)!;
  expect(limit(budgetRows({}, false), "draw calls, desktop").limit).toBe(250);
  expect(limit(none, "draw calls, phone").limit).toBe(120);
  const m = budgetRows({ drawCalls: 121, fps: 29, longTasksOver50: 0, detailAllS: 10 }, true);
  expect(limit(m, "draw calls, phone").ok).toBe(false);
  expect(limit(m, "frame rate (fps)").ok).toBe(false);
  expect(limit(m, "frame rate (fps)").kind).toBe("min");
  expect(limit(m, "tasks over 50 ms").ok).toBe(true);
  expect(limit(m, "full detail, everything (s)").ok).toBe(true);
  expect(limit(budgetRows({ fps: 30 }, true), "frame rate (fps)").ok).toBe(true);
});

test("level 1 draws a window, door and garage door as one card each, and drops small parts and rails", () => {
  const withKinds = houses.filter((h) => h.house.parts.some(({ part }) => part.kind === "window"));
  expect(withKinds.length).toBeGreaterThan(0);
  for (const h of withKinds) {
    const g = houseGroups(h.house, h.box, h.placed, 1);
    for (const group of g.filter((x) => ["window", "door"].includes(x.kind)))
      expect(group.tris.length).toBe(6);
    // A garage door card drops its panel lines and keeps the foundation skirt, so it is lighter than the door drawn in full.
    const tris = (gs: typeof g) =>
      gs.filter((x) => x.kind === "garage_door").reduce((n, x) => n + x.tris.length, 0);
    expect(tris(g)).toBeLessThanOrEqual(tris(houseGroups(h.house, h.box, h.placed, 0)));
    expect(g.some((x) => SMALL.has(x.kind))).toBe(false);
  }
  for (const h of houses) {
    const full = houseGroups(h.house, h.box, h.placed, 0);
    const card = houseGroups(h.house, h.box, h.placed, 1);
    for (const kind of ["porch", "deck"]) {
      const a = full.filter((x) => x.kind === kind).reduce((n, x) => n + x.tris.length, 0);
      const b = card.filter((x) => x.kind === kind).reduce((n, x) => n + x.tris.length, 0);
      expect(b).toBeLessThanOrEqual(a);
      if (a > 0) expect(b).toBeLessThan(a);
    }
  }
});
