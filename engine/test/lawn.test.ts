import { expect, test } from "bun:test";
import * as THREE from "three";
import { HAZE_FAR_M, HAZE_NEAR_M, hazeAmount, lawnMaterial, makeHaze, wantsBlades } from "../src/render/lawn";

const patched = (lowPower: boolean) => {
  const lib = THREE.ShaderLib.lambert;
  const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  const m = lawnMaterial(new THREE.MeshLambertMaterial(), lowPower);
  m.onBeforeCompile(sh as never, undefined as never);
  return sh;
};

test("haze never touches anything within 100 m, starts at 150 m, and still shows land at 1.5 km", () => {
  expect(HAZE_NEAR_M).toBeGreaterThanOrEqual(100);
  expect(hazeAmount(0)).toBe(0);
  expect(hazeAmount(100)).toBe(0);
  expect(hazeAmount(150)).toBe(0);
  expect(hazeAmount(400)).toBeGreaterThan(0);
  expect(hazeAmount(1500)).toBeGreaterThan(0.5);
  expect(hazeAmount(1500)).toBeLessThan(0.95);
  expect(hazeAmount(HAZE_FAR_M)).toBe(1);
});

test("the scene fog uses those distances in day and dim modes, with different colours", () => {
  const day = makeHaze(false);
  const dim = makeHaze(true);
  expect([day.near, day.far]).toEqual([HAZE_NEAR_M, HAZE_FAR_M]);
  expect([dim.near, dim.far]).toEqual([HAZE_NEAR_M, HAZE_FAR_M]);
  expect(day.color.getHex()).not.toBe(dim.color.getHex());
});

test("low-power devices skip the fine blades, and the lawn noise patch still applies", () => {
  expect(wantsBlades(true)).toBe(false);
  expect(wantsBlades(false)).toBe(true);
  const full = patched(false);
  const low = patched(true);
  for (const sh of [full, low]) {
    expect(sh.fragmentShader).toContain("lawnNoise(lp / 3.0)");
    expect(sh.fragmentShader).toContain("lawnNoise(lp / 25.0 + 17.0)");
  }
  expect(full.fragmentShader).toContain("lawnNoise(lp * 40.0)");
  expect(low.fragmentShader).not.toContain("lawnNoise(lp * 40.0)");
});

test("the lawn shader avoids words WebGL 2 reserves, and band-limits the blades by pixel size", () => {
  for (const sh of [patched(false), patched(true)]) expect(sh.fragmentShader).not.toMatch(/\bpatch\b/);
  expect(patched(false).fragmentShader).toContain("dFdx(lp)");
});
