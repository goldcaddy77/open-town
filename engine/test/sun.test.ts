import { expect, test } from "bun:test";
import { sunPosition } from "../src/sun";

test("the sun is due south and high at solar noon near the June solstice at 42 N", () => {
  // 71 W: solar noon is about 16:45 UTC.
  const s = sunPosition(new Date("2026-06-21T16:45:00Z"), 42.4, -71.15);
  expect(Math.abs(s.azimuth_deg - 180)).toBeLessThan(6);
  expect(Math.abs(s.elevation_deg - 71.1)).toBeLessThan(1.5);
});

test("the sun is below the horizon at local midnight", () => {
  expect(sunPosition(new Date("2026-12-27T05:00:00Z"), 42.4, -71.15).elevation_deg).toBeLessThan(-20);
});
