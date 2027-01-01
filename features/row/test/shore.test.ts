import { expect, test } from "bun:test";
import { floatsAt, HULL_RADIUS_M, launchSpot, shoreSpot } from "../src/shore";

// A round pond of radius 100 with an island of radius 20 at (40, 0).
const pond = (e: number, n: number) => Math.hypot(e, n) <= 100 && Math.hypot(e - 40, n) > 20;
const none = () => false;

test("a boat floats only where its whole hull is on the water", () => {
  expect(floatsAt(pond, 0, 0)).toBe(true);
  expect(floatsAt(pond, 100 - HULL_RADIUS_M / 2, 0)).toBe(false);
  expect(floatsAt(pond, 20.5 + 40, 0)).toBe(false);
  expect(floatsAt(pond, 500, 0)).toBe(false);
});

test("the boat launches on the nearest water from a point on the bank", () => {
  const at = launchSpot([0, 103], 0, pond)!;
  expect(floatsAt(pond, at[0], at[1])).toBe(true);
  expect(Math.hypot(at[0], at[1])).toBeGreaterThan(97);
  expect(Math.hypot(at[0], at[1])).toBeLessThan(100);
  // Facing the water first, it launches ahead rather than to the side.
  const ahead = launchSpot([0, 103], Math.PI, pond)!;
  expect(Math.abs(ahead[0])).toBeLessThan(3);
});

test("no water within reach means no launch", () => {
  expect(launchSpot([0, 400], 0, pond)).toBeNull();
});

test("leaving puts the walker on dry land at the nearest shore, an island's included", () => {
  // In the island's lee, the island is nearer than the bank.
  const spot = shoreSpot([40, 30], pond, none)!;
  expect(pond(spot[0], spot[1])).toBe(false);
  expect(Math.hypot(spot[0] - 40, spot[1])).toBeLessThan(25);
  // Far from the island the bank is nearer.
  const bank = shoreSpot([-90, 0], pond, none)!;
  expect(Math.hypot(bank[0], bank[1])).toBeGreaterThan(100);
  expect(Math.hypot(bank[0], bank[1])).toBeLessThan(104);
});

test("leaving never lands inside a building", () => {
  const shed = (e: number, n: number) => e < -95 && e > -140 && Math.abs(n) < 30;
  const spot = shoreSpot([-90, 0], pond, shed)!;
  expect(shed(spot[0], spot[1])).toBe(false);
  expect(pond(spot[0], spot[1])).toBe(false);
});

test("a pond with no dry land in reach gives no landing", () => {
  expect(shoreSpot([0, 0], () => true, none, 50)).toBeNull();
});
