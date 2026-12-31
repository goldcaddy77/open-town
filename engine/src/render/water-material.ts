// The shader of the `water` look: ripples as a normal over a level surface, the sky and a simple shore reflected
// from colours given as uniforms, so nothing is drawn twice. Shader code lives in this folder only.
import * as THREE from "three";

/** A ripple: direction in the ground plane (x, z), wavelength in metres, speed in metres a second, share of the height. */
export const RIPPLES = [
  { dx: 0.8, dz: 0.6, wavelengthM: 3.1, speedMps: 0.9, share: 0.5 },
  { dx: -0.4, dz: 0.92, wavelengthM: 1.7, speedMps: 0.7, share: 0.3 },
  { dx: 0.95, dz: -0.3, wavelengthM: 0.9, speedMps: 0.5, share: 0.2 },
] as const;
/** The tallest a ripple rises in full wind, metres. */
export const RIPPLE_HEIGHT_M = 0.03;

export const unitOf = (r: (typeof RIPPLES)[number]) => {
  const len = Math.hypot(r.dx, r.dz);
  return [r.dx / len, r.dz / len] as const;
};

const rippleGlsl = (name: string) => `
  // 'px' is the ground a pixel spans: a ripple fades out as its wavelength nears two pixels, so far and grazing water holds still.
  float ${name}(vec2 p, float t, float px, out vec2 grad) {
    float h = 0.0; grad = vec2(0.0);
    ${RIPPLES.map((r) => {
      const [ux, uz] = unitOf(r);
      const k = (2 * Math.PI) / r.wavelengthM;
      return `{ float fade = 1.0 - smoothstep(${(0.15 * r.wavelengthM).toFixed(4)}, ${(0.45 * r.wavelengthM).toFixed(4)}, px);
      float a = ${k.toFixed(5)} * (${ux.toFixed(5)} * p.x + ${uz.toFixed(5)} * p.y) - ${(k * r.speedMps).toFixed(5)} * t;
      h += fade * ${r.share} * sin(a); float c = fade * ${(r.share * k).toFixed(5)} * cos(a);
      grad += c * vec2(${ux.toFixed(5)}, ${uz.toFixed(5)}); }`;
    }).join("\n")}
    return h;
  }`;

const VERTEX = `
varying vec3 vWorld;
varying vec3 vNormal;
#include <fog_pars_vertex>
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const fragment = (lowPower: boolean) => `
uniform float uTime; uniform float uWind; uniform float uHeightM;
uniform vec3 uSunDir; uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uShore; uniform vec3 uDeep;
varying vec3 vWorld;
varying vec3 vNormal;
#include <fog_pars_fragment>
${rippleGlsl("ripple")}
void main() {
  vec3 view = normalize(cameraPosition - vWorld);
  vec3 col = uDeep;
  if (vNormal.y > 0.5) {
    float px = max(length(dFdx(vWorld.xz)), length(dFdy(vWorld.xz)));
    vec2 grad; ripple(vWorld.xz, uTime, px, grad);
    vec3 n = normalize(vec3(-grad.x * uHeightM * uWind, 1.0, -grad.y * uHeightM * uWind));
    vec3 r = reflect(-view, n);
    float up = clamp(r.y, 0.0, 1.0);
    vec3 sky = mix(uHorizon, uZenith, sqrt(up));
    // A simple shore: a dark band just under the horizon of the reflection, where the far bank stands.
    sky = mix(sky, uShore, (1.0 - smoothstep(0.0, 0.14, r.y)) * 0.7);
    float fresnel = 0.04 + 0.96 * pow(max(1.0 - clamp(dot(n, view), 0.0, 1.0), 0.0), 5.0);
    col = mix(uDeep, sky, clamp(fresnel + 0.2, 0.0, 1.0));
    ${lowPower ? "" : "col += vec3(1.0, 0.95, 0.85) * pow(max(dot(r, uSunDir), 0.0), 220.0) * step(0.0, uSunDir.y) * 1.5;"}
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export const waterMaterial = (uniforms: Record<string, THREE.IUniform>, lowPower: boolean) =>
  new THREE.ShaderMaterial({
    // The scene's own linear haze, by the same rule as the land: its uniforms ride beside the water's.
    uniforms: Object.assign(uniforms, THREE.UniformsUtils.clone(THREE.UniformsLib.fog)),
    fog: true,
    vertexShader: VERTEX,
    fragmentShader: fragment(lowPower),
    side: THREE.DoubleSide,
  });
