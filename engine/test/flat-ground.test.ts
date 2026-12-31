// The area's flat ground is one sheet pushed back by a constant, so the far road shows over it and the land below stays hidden.
import { expect, test } from "bun:test";
import { LAND_DROP_M } from "../src/render/backdrop";
import { FLAT_GROUND_OFFSET_FACTOR, FLAT_GROUND_OFFSET_UNITS } from "../src/viewer";

test("flat ground is pushed back by a constant only, never by slope", () => {
  expect(FLAT_GROUND_OFFSET_FACTOR).toBe(0);
  expect(FLAT_GROUND_OFFSET_UNITS).toBeGreaterThan(0);
});

test("the constant push never pushes the lawn behind the land 0.5 m under it, at any distance, low or high", () => {
  const NEAR_M = 0.1;
  // One step of a 24-bit depth buffer along the view ray at distance d.
  const step = (d: number) => (d * d) / (NEAR_M * 2 ** 24);
  for (const eye of [1.6, 45]) {
    for (let d = 20; d <= 1100; d += 40) {
      // The land is lower by 0.5 m, so along a ray that skims the lawn it is farther by 0.5 d / eye.
      const behind = (LAND_DROP_M * d) / eye;
      expect(FLAT_GROUND_OFFSET_UNITS * step(d)).toBeLessThan(behind);
    }
  }
});
