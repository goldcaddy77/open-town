// The GPU time filter: one RGBA32UI texel per building version, (born_seq, died_seq, wave_offset, flags),
// read with texelFetch so a seq above 65,535 is never rounded through a float. A second RGBA8 texture
// carries each version's tint.
import * as THREE from "three";

/** died_seq of a version that is still standing. */
export const ALIVE = 0xffffffff;
export const TIME_TEXTURE_WIDTH = 1024;
export const FLAG_HIGHLIGHT = 1;
/** Bits 8..15 of the flags hold the lowest era level that shows the version. */
export const FLAG_ERA_SHIFT = 8;

export interface Version {
  born: number;
  died: number;
  wave: number;
  flags: number;
  /** Tint as 0..255 r, g, b, a. */
  tint: [number, number, number, number];
}

const u32 = (n: number) => n >>> 0;

/** The largest wave offset (it is 16 bits): at this `wave` every version born at the moment shows. */
export const WAVE_FULL = 0xffff;

/**
 * The visibility rule shared by CPU and shaders: born <= seq < died, on unsigned 32-bit values. A version born exactly
 * at `seq` shows once the moment's `wave` reaches its own `bornWave` (its wave offset), so a pack comes in part by
 * part across a beat; with `wave` at its full value, as every walk has it, that is the plain rule.
 */
export function visibleAt(born: number, died: number, seq: number, wave = WAVE_FULL, bornWave = 0): boolean {
  const [s, b] = [u32(seq), u32(born)];
  return (s > b || (s === b && wave >= bornWave)) && s < u32(died);
}

/** How many distinct wave offsets a version can get: few enough that the version table grows with colours, not buildings. */
export const SWEEP_STEPS = 32;

/**
 * The wave offset of a version that was published without one: a fixed step from its entity and the moment it was
 * born, so the same release sweeps in the same order every time and one entity has the same offset at every level of
 * detail. Only a version born after the first moment gets one; the town as first built keeps one shared row.
 */
export function sweepOffset(entityId: number, born: number): number {
  if (born === 0) return 0;
  const h = Math.imul(entityId + 1, 0x9e3779b1) ^ Math.imul(u32(born), 0x85ebca6b);
  const step = (Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 16) % SWEEP_STEPS;
  return Math.floor((step * WAVE_FULL) / SWEEP_STEPS);
}

export interface TimeData {
  width: number;
  height: number;
  time: Uint32Array;
  color: Uint8Array;
}

export function packVersions(versions: readonly Version[], width = TIME_TEXTURE_WIDTH): TimeData {
  const height = Math.max(1, Math.ceil(versions.length / width));
  const time = new Uint32Array(width * height * 4);
  const color = new Uint8Array(width * height * 4);
  versions.forEach((v, i) => {
    time.set([u32(v.born), u32(v.died), u32(v.wave), u32(v.flags)], i * 4);
    color.set(v.tint, i * 4);
  });
  return { width, height, time, color };
}

/** What `texelFetch(uTime, ivec2(idx % width, idx / width), 0)` returns. */
export function lookupVersion(
  d: TimeData,
  idx: number,
): { born: number; died: number; wave: number; flags: number } {
  if (!Number.isInteger(idx) || idx < 0 || idx >= d.width * d.height)
    throw new RangeError(`version ${idx} outside the texture`);
  const o = idx * 4;
  return { born: d.time[o]!, died: d.time[o + 1]!, wave: d.time[o + 2]!, flags: d.time[o + 3]! };
}

export function eraFlags(minEra: number, highlight = false): number {
  return ((minEra & 0xff) << FLAG_ERA_SHIFT) | (highlight ? FLAG_HIGHLIGHT : 0);
}

export function createTimeTextures(d: TimeData): { time: THREE.DataTexture; color: THREE.DataTexture } {
  const time = new THREE.DataTexture(
    d.time,
    d.width,
    d.height,
    THREE.RGBAIntegerFormat,
    THREE.UnsignedIntType,
  );
  time.internalFormat = "RGBA32UI";
  const color = new THREE.DataTexture(d.color, d.width, d.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  // Tints are authored as sRGB bytes; the hardware decodes them to linear on fetch, like the facade array.
  color.colorSpace = THREE.SRGBColorSpace;
  color.internalFormat = "SRGB8_ALPHA8";
  for (const t of [time, color]) {
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
  }
  return { time, color };
}

/** Every fragment shader says highp itself: Apple GPUs read an unqualified or mediump type as 16 bits. */
export const PRECISION_GLSL = /* glsl */ `
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2DArray;
`;

/** The one filter, used by the colour pass and the shadow depth pass alike. */
export const TIME_FILTER_GLSL = /* glsl */ `
uniform highp usampler2D uTime;
uniform highp uint uSeq;
uniform highp uint uWave;
uniform highp uint uEra;
highp uvec4 versionAt(highp uint idx) {
  highp uint w = uint(textureSize(uTime, 0).x);
  highp ivec2 at = ivec2(int(idx % w), int(idx / w));
  return texelFetch(uTime, at, 0);
}
bool versionVisible(highp uvec4 t) {
  highp uint level = uEra & 255u;
  return (uSeq > t.x || (uSeq == t.x && uWave >= t.z)) && uSeq < t.y && level >= ((t.w >> 8u) & 255u);
}
`;

/**
 * The time test in the vertex shader, shared by the colour and shadow materials: a version outside
 * [born_seq, died_seq) (or above the era) puts every vertex at one point outside the view, so no triangle is drawn.
 * Place it after `begin_vertex`; it needs TIME_FILTER_GLSL and the aVersionIdx attribute.
 */
export const VERTEX_TIME_TEST = /* glsl */ `
  if (!versionVisible(versionAt(aVersionIdx))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
`;
