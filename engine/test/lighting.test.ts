import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import { FRAME_DEPTH_M } from "../src/house/parts/window";
import {
  DEFAULT_MOMENT,
  depthBiasM,
  frameShadowPixels,
  mayRedraw,
  NEAR_REACH_M,
  normalBiasM,
  postShadowPixels,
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

// A made-up place for the sun: the default afternoon at 40 N.
const sun = () => {
  const m = resolveMoment(null, new Date(0), { lat: 40, lon: -100 });
  return sunPosition(m, 40, -100);
};

test("the following box keeps its depth bias to a few millimetres", () => {
  expect(depthBiasM()).toBeLessThan(0.005);
  expect(normalBiasM(false)).toBeLessThan(0.02);
});

test("the shadow box reaches past 8 m from the walker", () => {
  expect(SHADOW_BOX_M / 2).toBeGreaterThan(NEAR_REACH_M);
});

test("a 4.5 cm deep frame casts a shadow two pixels wide on a desktop, on a wall within 45 degrees of facing the sun, after both biases", () => {
  const e = (sun().elevation_deg * Math.PI) / 180;
  for (const turn of [0, 20, 45]) {
    // Angle between the wall's normal and the sun: cos = cos(elevation) * cos(turn).
    const incidence = (Math.acos(Math.cos(e) * Math.cos((turn * Math.PI) / 180)) * 180) / Math.PI;
    expect(frameShadowPixels(0.045, incidence, false)).toBeGreaterThanOrEqual(2);
  }
});

test("a 12 cm post's shadow is two pixels wide on a phone", () => {
  expect(postShadowPixels(0.12, true)).toBeGreaterThanOrEqual(2);
  expect(postShadowPixels(0.12, false)).toBeGreaterThanOrEqual(2);
});

const RING: [number, number][] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const windowHouse = (level: 0 | 1) =>
  buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } },
    wall_height_m: 5,
    level,
    house: {
      v: 1,
      homes: [
        { home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] },
      ],
      parts: [
        {
          home: "a",
          p: ["seen", "high", null, "own"],
          part: {
            kind: "window",
            id: "w",
            side: "front",
            u: 5,
            v: 0.9,
            w: 1,
            h: 1.3,
            type: "double_hung",
            trim: true,
          },
        },
      ],
      issues: [],
    } as unknown as House,
  })!;
/** How far the window's geometry stands out along the wall's normal (north on the front). */
const depthOf = (b: ReturnType<typeof windowHouse>) => {
  let lo = Infinity;
  let hi = -Infinity;
  b.mesh.tags.forEach((tag, t) => {
    if (tag < 0) return;
    for (let k = 0; k < 3; k++) {
      const n = -b.mesh.pos[t * 9 + k * 3 + 2]!;
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
  });
  return hi - lo;
};

test("a near window has its glass at least 4 cm behind its frame, and a far one stays flat", () => {
  expect(FRAME_DEPTH_M).toBeGreaterThanOrEqual(0.04);
  const near = windowHouse(0);
  expect(depthOf(near)).toBeGreaterThanOrEqual(0.04);
  // The frame's front is solid back to the glass: some triangles lie on the front plane and some across the depth.
  const zs = (t: number) => [0, 1, 2].map((k) => -near.mesh.pos[t * 9 + k * 3 + 2]!);
  let across = 0;
  near.mesh.tags.forEach((tag, t) => {
    if (tag >= 0 && Math.max(...zs(t)) - Math.min(...zs(t)) >= 0.04) across++;
  });
  expect(across).toBeGreaterThanOrEqual(8);
  // Glass is the sky-blue flat triangles, the frame's front the other flat ones: the glass sits behind it.
  const glass: number[] = [];
  const frame: number[] = [];
  near.mesh.tags.forEach((tag, t) => {
    const z = zs(t);
    if (tag < 0 || Math.max(...z) - Math.min(...z) > 1e-6) return;
    const [r, , b] = [0, 1, 2].map((k) => near.mesh.col[t * 9 + k]!);
    (b! > r! ? glass : frame).push(z[0]!);
  });
  expect(glass.length).toBeGreaterThan(0);
  expect(frame.length).toBeGreaterThan(0);
  expect(Math.max(...frame) - Math.max(...glass)).toBeGreaterThanOrEqual(0.04);
  expect(depthOf(windowHouse(1))).toBeLessThan(0.01);
});

test("the far box keeps reaching 40 m from the walker, and both maps fit the texture budget", async () => {
  const { FAR_BOX_M, FAR_MAP_SIZE } = await import("../src/lighting");
  const { BUDGET } = await import("../src/scene/detail");
  expect(FAR_BOX_M / 2).toBeGreaterThanOrEqual(40);
  // The perf table counts a PCF shadow target at 8 bytes a pixel; the budget is the phone's.
  const mb = ((shadowMapSize(true) ** 2 + FAR_MAP_SIZE ** 2) * 8) / 2 ** 20;
  expect(mb).toBeLessThan(BUDGET.texture_mb);
});

test("the sun's shader chunk is patched to read the near map, once", async () => {
  const THREE = await import("three");
  const { installNearShadow } = await import("../src/render/near-shadow");
  expect(installNearShadow()).toBe(true);
  expect(installNearShadow()).toBe(true);
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  expect(chunk.split("float nearShadow").length - 1).toBe(1);
  expect(chunk).toContain("directionalShadowMap[ 1 ]");
});
