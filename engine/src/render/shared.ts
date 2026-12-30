// Uniform objects every chunk material and shadow depth material shares, so the sequence and era
// are written once per frame and reach every draw (InstancedMesh recipes read the same seq and era).
import type * as THREE from "three";
import { ERA_MAX, type EraExtra, EraRamp, eraUniform } from "./eras";
import { ALIVE } from "./time-texture";

export interface SharedUniforms {
  /** The scene's sequence number: a version shows while born_seq <= seq < died_seq. */
  seq: { value: number };
  era: { value: number };
  eraFrom: { value: number };
  eraBlend: { value: number };
}

export const sharedUniforms: SharedUniforms = {
  seq: { value: 0 },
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

/** The one [born_seq, died_seq) hook for InstancedMesh recipes and plain meshes: same uSeq object as the chunk shaders. */
export function withSeqFilter<M extends THREE.Material>(
  material: M,
  range: { born: number; died: number } = { born: 0, died: ALIVE },
  shared: Pick<SharedUniforms, "seq"> = sharedUniforms,
): M {
  const prior = material.onBeforeCompile;
  material.onBeforeCompile = (sh, renderer) => {
    prior?.call(material, sh, renderer);
    sh.uniforms.uSeq = shared.seq;
    sh.uniforms.uBorn = { value: range.born };
    sh.uniforms.uDied = { value: range.died };
    sh.fragmentShader = sh.fragmentShader.replace(
      "void main() {",
      "uniform highp uint uSeq;\nuniform highp uint uBorn;\nuniform highp uint uDied;\nvoid main() {\n  if (uSeq < uBorn || uSeq >= uDied) discard;",
    );
  };
  const priorKey = material.customProgramCacheKey;
  material.customProgramCacheKey = () => `${priorKey.call(material)}|seq-filter`;
  return material;
}
