import { expect, test } from "bun:test";
import * as THREE from "three";
import { pavingGrain, pavingPixels, wearPaving } from "../src/render/paving";

// The worn look is shader text and one data tile. These run each patch against three's own lambert shader (a patch
// whose target three moved would otherwise change nothing, silently) and check the tile's size and its cracks.

type Sh = { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string };
const patched = (surface: "road" | "sidewalk" | "curb"): Sh => {
  const sh: Sh = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  wearPaving(new THREE.MeshLambertMaterial(), surface).onBeforeCompile(sh as never, undefined as never);
  return sh;
};

test("each surface's patch finds its targets in three's lambert shader and paints only its own look", () => {
  for (const t of ["#include <common>", "#include <begin_vertex>"])
    expect(THREE.ShaderLib.lambert.vertexShader).toContain(t);
  for (const t of ["void main() {", "#include <color_fragment>"])
    expect(THREE.ShaderLib.lambert.fragmentShader).toContain(t);
  const look = {
    road: "pvAsphalt(pvFeet",
    sidewalk: "pvConcrete(pvFeet, pvStripUv)",
    curb: "pvGranite(diffuseColor.rgb",
  };
  for (const surface of ["road", "sidewalk", "curb"] as const) {
    const sh = patched(surface);
    expect(sh.vertexShader).toContain("pvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    expect(sh.vertexShader).toContain("pvStripUv = uv;");
    expect(sh.fragmentShader).toContain("uniform sampler2D pvBed;");
    expect(sh.uniforms.pvBed!.value).toBe(pavingGrain());
    const main = sh.fragmentShader.slice(sh.fragmentShader.indexOf("#include <color_fragment>"));
    for (const [name, call] of Object.entries(look)) expect(main.includes(call)).toBe(name === surface);
  }
});

test("the three surfaces get three different programs, each compiled apart", () => {
  const key = (s: "road" | "sidewalk" | "curb") => {
    const m = wearPaving(new THREE.MeshLambertMaterial(), s);
    return m.customProgramCacheKey();
  };
  expect(new Set([key("road"), key("sidewalk"), key("curb")]).size).toBe(3);
});

test("the grain tile is the same every time, 512 square, and carries cracks in its alpha", () => {
  const a = pavingPixels();
  expect(a.length).toBe(512 * 512 * 4);
  expect(Buffer.from(a).equals(Buffer.from(pavingPixels()))).toBe(true);
  let cracked = 0;
  for (let i = 3; i < a.length; i += 4) if (a[i]! > 128) cracked++;
  // Some cracks, a thin share of the tile.
  expect(cracked).toBeGreaterThan(500);
  expect(cracked / (512 * 512)).toBeLessThan(0.1);
});

test("the grain tile is one shared texture of about 1.4 MB with its mip chain, well under the 2 MB the look may add", () => {
  expect(pavingGrain()).toBe(pavingGrain());
  const { width, height } = pavingGrain().image as { width: number; height: number };
  const mb = (width * height * 4) / 0.75 / 1024 / 1024;
  expect(mb).toBeLessThan(2);
  expect(mb).toBeGreaterThan(1.3);
});
