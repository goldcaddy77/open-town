// Uniform objects every chunk material and shadow depth material shares, so the sequence and era
// are written once per frame and reach every draw (InstancedMesh recipes read the same seq and era).
import * as THREE from "three";
import { ERA_MAX, type EraExtra, EraRamp, eraUniform } from "./eras";
import { ALIVE, WAVE_FULL } from "./time-texture";

export interface SharedUniforms {
  /** The scene's sequence number: a version shows while born_seq <= seq < died_seq. */
  seq: { value: number };
  /** How far across its moment a sweep is, 0 to WAVE_FULL: a version born at `seq` shows once this reaches its wave offset. */
  wave: { value: number };
  era: { value: number };
  eraFrom: { value: number };
  eraBlend: { value: number };
}

export const sharedUniforms: SharedUniforms = {
  seq: { value: 0 },
  wave: { value: WAVE_FULL },
  era: { value: eraUniform(ERA_MAX) },
  eraFrom: { value: eraUniform(ERA_MAX) },
  eraBlend: { value: 1 },
};

/** Largest seq a scene may show: died_seq of a standing version is ALIVE, so seq stays below it. */
export const MAX_SEQ = ALIVE - 1;

const ramp = new EraRamp(ERA_MAX);
let extras: readonly EraExtra[] = [];

/** Moves the era to `level`, blending over a short ramp; `now` is in milliseconds. */
export function setEraLevel(
  level: number,
  now: number,
  instant = false,
  withExtras?: readonly EraExtra[],
): void {
  if (withExtras) {
    eraUniform(level, withExtras);
    extras = [...withExtras];
  }
  ramp.set(level, now);
  if (instant) ramp.finish();
  stepEra(now);
}

export function stepEra(now: number): void {
  sharedUniforms.era.value = eraUniform(ramp.to, extras);
  sharedUniforms.eraFrom.value = eraUniform(ramp.from, extras);
  sharedUniforms.eraBlend.value = ramp.blend(now);
}

/** True while a ramp is still moving, so the viewer keeps drawing frames. */
export const eraMoving = (now: number) => sharedUniforms.eraBlend.value < 1 || ramp.blend(now) < 1;

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];
type Renderer = Parameters<THREE.Material["onBeforeCompile"]>[1];

/**
 * Adds one shader patch to a material without replacing what is already there: the earlier
 * `onBeforeCompile` runs first (so a plugin that wrapped the material keeps working), and the patch gets its
 * own program cache key on top of the earlier one.
 */
export function addShaderPatch<M extends THREE.Material>(
  material: M,
  key: string,
  patch: (sh: Shader, renderer: Renderer) => void,
): M {
  const prior = material.onBeforeCompile;
  const priorKey = material.customProgramCacheKey;
  // Three's default key is the source of onBeforeCompile, which is about to be replaced: read it from the hook we wrap.
  const priorPart =
    priorKey === THREE.Material.prototype.customProgramCacheKey
      ? () => prior.toString()
      : (self: THREE.Material) => priorKey.call(self);
  material.onBeforeCompile = function (this: THREE.Material, sh, renderer) {
    prior.call(this, sh, renderer);
    patch(sh, renderer);
  };
  material.customProgramCacheKey = function (this: THREE.Material) {
    return `${priorPart(this)}|${key}`;
  };
  return material;
}

/** The one [born_seq, died_seq) hook for InstancedMesh recipes and plain meshes: same uSeq object as the chunk shaders. */
export function withSeqFilter<M extends THREE.Material>(
  material: M,
  range: { born: number; died: number } = { born: 0, died: ALIVE },
  shared: Pick<SharedUniforms, "seq"> = sharedUniforms,
): M {
  return addShaderPatch(material, "seq-filter", (sh) => {
    sh.uniforms.uSeq = shared.seq;
    sh.uniforms.uBorn = { value: range.born };
    sh.uniforms.uDied = { value: range.died };
    sh.fragmentShader = sh.fragmentShader.replace(
      "void main() {",
      "uniform highp uint uSeq;\nuniform highp uint uBorn;\nuniform highp uint uDied;\nvoid main() {\n  if (uSeq < uBorn || uSeq >= uDied) discard;",
    );
  });
}

/** How far a crown picture's light leans from the viewer to straight up: measured, so a far crown is as bright as a near one by day and at night. */
export const CROWN_UP_LEAN = 0.05;
/** The colour of a trunk, near and in a crown picture. */
export const BARK = "#5b4636";
const TRUNK = new THREE.Color(BARK);
const glslVec3 = (c: THREE.Color) => `vec3(${[c.r, c.g, c.b].map((v) => v.toFixed(5)).join(", ")})`;

/** GLSL: a crown picture's pixel `s` of the sheet in its tree's leaf colour. Red less green is how much of the pixel is trunk, which no leaf colour tints. */
export const crownColorGlsl = (s: string, leafColor: string): string =>
  `(${leafColor} * ${s}.g + ${glslVec3(TRUNK)} * (${s}.r - ${s}.g))`;

/**
 * What a crown picture's pixels need beside their colour. Light: the near leaves that show are those turned to the viewer, so a far
 * crown is lit as a surface that faces the viewer, leaning a little up, the same from either side. Shape: of the two crossed
 * pictures the one seen edge-on would squeeze into an upright band like a pole, so it thins out as it turns away. `when` limits
 * it to some pixels (a GLSL condition).
 */
export function crownPixelShader(fragmentShader: string, when = "true"): string {
  return fragmentShader.replace(
    "#include <normal_fragment_begin>",
    `#include <normal_fragment_begin>
  vec3 crownFace = cross(dFdx(vViewPosition), dFdy(vViewPosition));
  if (${when}) {
    vec3 crownUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    vec3 crownTo = normalize(vViewPosition);
    vec3 crownLevel = crownTo - dot(crownTo, crownUp) * crownUp;
    float crownTurn = abs(dot(normalize(crownFace), normalize(crownLevel + 1e-4 * crownTo)));
    float crownGrain = fract(52.98 * fract(dot(floor(gl_FragCoord.xy), vec2(0.067, 0.0058))));
    if (length(crownLevel) > 0.2 && crownTurn < mix(0.4, 0.5, crownGrain)) discard;
    normal = normalize(crownTo + ${CROWN_UP_LEAN.toFixed(2)} * crownUp);
  }`,
  );
}

/** A material whose every pixel is a crown picture, its map the crown sheet: trunk and leaves in their own colours, lit as the near leaves are. */
export function withCrownLight<M extends THREE.Material>(material: M): M {
  return addShaderPatch(material, "crown-light", (sh) => {
    sh.fragmentShader = crownPixelShader(sh.fragmentShader).replace(
      "#include <color_fragment>",
      `vec3 crownLeaf = diffuse;
#include <color_fragment>
#if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
  crownLeaf *= vColor.rgb;
#endif
  diffuseColor.rgb = ${crownColorGlsl("sampledDiffuseColor", "crownLeaf")};`,
    );
  });
}
