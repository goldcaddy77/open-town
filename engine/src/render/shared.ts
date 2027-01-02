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

/**
 * Three flips a double-sided surface's normal on its back face, so "up" would be "down" there. A crown picture is lit from straight
 * up on both faces (a leafy mass has no underside), so this puts the flip back. `when` limits it to some pixels (a GLSL condition).
 */
export function keepNormalUpShader(fragmentShader: string, when = "true"): string {
  return fragmentShader.replace(
    "#include <normal_fragment_begin>",
    `#include <normal_fragment_begin>\n  if (${when}) normal *= faceDirection;`,
  );
}

/** A material whose every pixel is a crown picture: lit the same from either face. */
export function withCrownLight<M extends THREE.Material>(material: M): M {
  return addShaderPatch(material, "crown-light", (sh) => {
    sh.fragmentShader = keepNormalUpShader(sh.fragmentShader);
  });
}
