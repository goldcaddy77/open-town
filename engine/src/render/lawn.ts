// The ground's summer look and the scene's distance haze.
// The lawn breaks up its texture repeat with two scales of noise in the shader (no new texture), and shows
// fine blades only near the camera, and not at all on low-power devices. The haze is plain linear fog, so
// trees, houses, roads, wires and ground all fade by the same rule.
import * as THREE from "three";
import { addShaderPatch } from "./shared";

/** Haze: nothing within HAZE_NEAR_M is touched, land is still faintly there at 1.5 km, gone at HAZE_FAR_M. */
export const HAZE_NEAR_M = 150;
export const HAZE_FAR_M = 1800;
export const HAZE_DAY = "#f0ebdc";
export const HAZE_DIM = "#18233d";

/** How much of the haze colour covers something at this distance, 0 to 1 (the same ramp three's linear fog uses). */
export const hazeAmount = (distance: number) =>
  Math.min(1, Math.max(0, (distance - HAZE_NEAR_M) / (HAZE_FAR_M - HAZE_NEAR_M)));

export const makeHaze = (dim: boolean) => new THREE.Fog(dim ? HAZE_DIM : HAZE_DAY, HAZE_NEAR_M, HAZE_FAR_M);

/** The two noise scales (metres) that shift the grass between fresh and drier green. */
export const LAWN_PATCH_M = 3;
export const LAWN_FIELD_M = 25;
/** Fine blades fade out between these distances from the camera (metres). */
export const BLADES_FADE_FROM_M = 10;
export const BLADES_FAR_M = 15;

/** Fine blades are drawn only where the device can spare the fragment work. */
export const wantsBlades = (lowPower: boolean) => !lowPower;

const NOISE = /* glsl */ `
varying vec3 vLawnWorld;
varying vec3 vLawnNormal;
float lawnHash(vec2 p) {
  // Small multipliers keep the fraction exact far from the origin; the cell is wrapped first.
  vec3 q = fract(vec3(mod(p, 256.0).xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float lawnNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(lawnHash(i), lawnHash(i + vec2(1.0, 0.0)), f.x), mix(lawnHash(i + vec2(0.0, 1.0)), lawnHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

/** Patches a lit grass material: world-position colour variation, and optionally fine blades up close. */
export function lawnMaterial<M extends THREE.Material>(material: M, lowPower: boolean): M {
  const blades = wantsBlades(lowPower);
  return addShaderPatch(material, `lawn-${blades ? "blades" : "plain"}`, (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vLawnWorld;\nvarying vec3 vLawnNormal;`)
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>\n  vLawnWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vLawnNormal = normalize(mat3(modelMatrix) * normal);`,
      );
    const bladeCode = blades
      ? `
  float near = 1.0 - smoothstep(${BLADES_FADE_FROM_M.toFixed(1)}, ${BLADES_FAR_M.toFixed(1)}, distance(cameraPosition, vLawnWorld));
  // Each octave also fades as a pixel grows toward its cell size, so nothing shimmers.
  float px = max(length(dFdx(lp)), length(dFdy(lp)));
  float fine = 1.0 - smoothstep(0.004, 0.012, px);
  float coarse = 1.0 - smoothstep(0.010, 0.028, px);
  float blade = (lawnNoise(lp * 40.0) - 0.5) * 0.6 * coarse + (lawnNoise(lp * 90.0) - 0.5) * 0.4 * fine;
  tint *= 1.0 + blade * 0.26 * near;`
      : "";
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>\n${NOISE}`).replace(
      "#include <map_fragment>",
      `#include <map_fragment>
  {
    // Position along the surface, whatever its height; the normal keeps steep faces plain.
    vec2 lp = vLawnWorld.xz;
    float up = smoothstep(0.5, 0.8, normalize(vLawnNormal).y);
    float clump = lawnNoise(lp / ${LAWN_PATCH_M.toFixed(1)});
    float field = lawnNoise(lp / ${LAWN_FIELD_M.toFixed(1)} + 17.0);
    float dry = smoothstep(0.25, 0.75, 0.4 * clump + 0.6 * field);
    vec3 tint = mix(vec3(0.82, 1.05, 0.90), vec3(0.88, 1.03, 0.86), dry);${bladeCode}
    diffuseColor.rgb *= mix(vec3(1.0), tint, up);
  }`,
    );
  });
}
