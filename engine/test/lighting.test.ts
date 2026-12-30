import { expect, test } from "bun:test";
import {
  DEFAULT_MOMENT,
  mayRedraw,
  resolveMoment,
  SHADOW_BOX_M,
  shadowBoxCentre,
  shadowMapSize,
} from "../src/lighting";
import { sunPosition } from "../src/sun";

test("the shadow box centre follows a moved camera", () => {
  const a = shadowBoxCentre({ x: 0, z: 0 });
  const b = shadowBoxCentre({ x: 250, z: -130 });
  const texel = SHADOW_BOX_M / 2048;
  expect(a).toEqual({ x: 0, z: 0 });
  expect(Math.abs(b.x - 250)).toBeLessThanOrEqual(texel / 2 + 1e-9);
  expect(Math.abs(b.z + 130)).toBeLessThanOrEqual(texel / 2 + 1e-9);
  expect(b).not.toEqual(a);
});

test("a small move inside one texel leaves the centre where it was", () => {
  expect(shadowBoxCentre({ x: 0.001, z: 0 })).toEqual(shadowBoxCentre({ x: 0, z: 0 }));
});

test("the default time is the setting, not the clock", () => {
  const morning = resolveMoment(null, new Date("2030-01-01T03:00:00Z"));
  const evening = resolveMoment(undefined, new Date("2026-11-11T23:00:00Z"));
  expect(morning.toISOString()).toBe(new Date(DEFAULT_MOMENT).toISOString());
  expect(evening.getTime()).toBe(morning.getTime());
  expect(sunPosition(morning, 42.4, -71.15).elevation_deg).toBeGreaterThan(30);
});

test("?time=now takes the live clock, and a given time is kept", () => {
  const clock = new Date("2026-03-03T10:00:00Z");
  expect(resolveMoment("now", clock).getTime()).toBe(clock.getTime());
  expect(resolveMoment("NOW", clock).getTime()).toBe(clock.getTime());
  expect(resolveMoment("2026-08-01T18:00:00Z", clock).toISOString()).toBe("2026-08-01T18:00:00.000Z");
  expect(resolveMoment("garbage", clock).toISOString()).toBe(new Date(DEFAULT_MOMENT).toISOString());
});

test("the shadow redraws at most four times a second", () => {
  expect(mayRedraw(null, 0)).toBe(true);
  expect(mayRedraw(1000, 1200)).toBe(false);
  expect(mayRedraw(1000, 1250)).toBe(true);
});

test("the shadow map is 2048 on desktops and 1024 on phones", () => {
  expect(shadowMapSize(false)).toBe(2048);
  expect(shadowMapSize(true)).toBe(1024);
});

test("the default afternoon is a high summer sun for a town in either hemisphere", () => {
  for (const [lat, lon] of [
    [42.4, -71.15],
    [-41.3, 174.8],
    [51.5, 0],
  ] as const) {
    const m = resolveMoment(null, new Date("2030-01-01T03:00:00Z"), { lat, lon });
    expect(sunPosition(m, lat, lon).elevation_deg).toBeGreaterThan(30);
  }
});
