// R1 Visual Era Levels: an ordered integer (1, 2, 3, ..., each implying the one before) plus a short
// allowlist of extras. Never an open bitmask.
import type * as THREE from "three";

export const ERA_MIN = 1;
export const ERA_MAX = 3;
/** The only extras a scene may switch on; each takes one bit above the level byte. */
export const ERA_EXTRAS = ["lit-windows", "street-trees"] as const;
export type EraExtra = (typeof ERA_EXTRAS)[number];

/** What each level draws: 1 light clay massing, 2 textured walls with flat-colour roofs, 3 textured walls and shingle roofs. */
export const ERA_LOOK = { 1: "massing", 2: "facades", 3: "facades-roofs" } as const;

export function clampEra(level: number): number {
  if (!Number.isFinite(level)) return ERA_MIN;
  return Math.min(ERA_MAX, Math.max(ERA_MIN, Math.round(level)));
}

/** The `uint` uniform: level in the low byte, one bit per allowed extra above it. */
export function eraUniform(level: number, extras: readonly EraExtra[] = []): number {
  let u = clampEra(level);
  for (const e of new Set(extras)) {
    const i = ERA_EXTRAS.indexOf(e);
    if (i < 0) throw new RangeError(`era extra not allowed: ${e}`);
    u |= 1 << (8 + i);
  }
  return u >>> 0;
}

export const eraLevelOf = (u: number) => clampEra(u & 0xff);
export const eraHas = (u: number, level: number) => eraLevelOf(u) >= level;
export const eraExtrasOf = (u: number): EraExtra[] => ERA_EXTRAS.filter((_, i) => (u >> (8 + i)) & 1);

export const RAMP_MS = 250;

/** A short blend between two levels while scrubbing; `level` is the integer the uniform carries. */
export class EraRamp {
  from: number;
  to: number;
  private t0 = -Infinity;
  /** Starts settled at `level` (the top level unless told otherwise), so the first change is the first blend. */
  constructor(level: number = ERA_MAX) {
    this.from = this.to = clampEra(level);
  }
  set(level: number, now: number) {
    const next = clampEra(level);
    if (next === this.to) return;
    // Retargeting mid-ramp starts from what is on screen, never from a level that was not shown yet.
    this.from = this.level(now);
    this.to = next;
    this.t0 = now;
  }
  /** Jump straight to the target, no blend. */
  finish() {
    this.from = this.to;
    this.t0 = -Infinity;
  }
  /** 0..1, 1 once the ramp has finished. */
  blend(now: number): number {
    return Math.min(1, Math.max(0, (now - this.t0) / RAMP_MS));
  }
  /** The level drawn now: the old one until halfway, so the integer test never skips a level. */
  level(now: number): number {
    return this.blend(now) < 0.5 ? this.from : this.to;
  }
}

/** Compile every material at startup; with KHR_parallel_shader_compile three does it off the main thread. */
export async function precompile(
  renderer: Pick<THREE.WebGLRenderer, "compileAsync">,
  scene: THREE.Object3D,
  camera: THREE.Camera,
): Promise<void> {
  await renderer.compileAsync(scene, camera);
}

export const ERA_GLSL = /* glsl */ `
uniform highp float uEraBlend; // 0..1 across the ramp from uEraFrom to uEra
uniform highp uint uEraFrom;
// Level 1 is light clay massing: one tone per surface, no texture, a hint of the stated colour.
const vec3 CLAY_WALL = vec3(0.62, 0.58, 0.52);
const vec3 CLAY_ROOF = vec3(0.5, 0.46, 0.42);
vec3 eraAt(highp uint era, vec3 tint, vec3 textured, bool roof) {
  highp uint level = era & 255u;
  if (level < 2u) return mix(roof ? CLAY_ROOF : CLAY_WALL, tint, 0.12);
  // Level 2 keeps the textured walls and paints roofs one flat colour; level 3 adds the shingle texture, lifted as before.
  if (roof) return level < 3u ? tint : textured * tint * 1.6;
  return textured * tint;
}
vec3 eraColor(highp uint era, vec3 tint, vec3 textured, bool roof) {
  vec3 to = eraAt(era, tint, textured, roof);
  if (uEraBlend >= 1.0) return to;
  return mix(eraAt(uEraFrom, tint, textured, roof), to, uEraBlend);
}
`;
