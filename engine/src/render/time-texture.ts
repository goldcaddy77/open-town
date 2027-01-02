// The GPU time filter: one RGBA32UI texel per building version, (born_seq, died_seq, wave_offset, flags),
// read with texelFetch so a seq above 65,535 is never rounded through a float. A second RGBA8 texture
// carries each version's tint.
import {
  STANDING_BUILDING,
  STANDING_DOUBT_MASK,
  STANDING_DOUBT_SHIFT,
  STANDING_DOUBT_UNTIL_NOW,
  STANDING_DOUBT_YEARS,
  STANDING_YEAR_BASE,
  STANDING_YEAR_MASK,
} from "@opentown/contracts";
import * as THREE from "three";

/** died_seq of a version that is still standing. */
export const ALIVE = 0xffffffff;
export const TIME_TEXTURE_WIDTH = 1024;
export const FLAG_HIGHLIGHT = 1;
/** Bits 8..15 of the flags hold the lowest era level that shows the version. */
export const FLAG_ERA_SHIFT = 8;
/** Bits 16..31 of the flags hold the version row's own flags: a building's year of standing (`packStanding`). */
export const FLAG_STANDING_SHIFT = 16;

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

/**
 * The year rule the shaders apply, on the same bits (a version's flags as the texture holds them, its wave offset, the
 * year on screen or 0 for off, and how far across the year its new buildings have risen). A building shows from its
 * year on; a version without a building bit, or without a year, is never moved by the year.
 */
export function shownInYear(flags: number, wave: number, year: number, yearWave = WAVE_FULL): boolean {
  const f = u32(flags) >>> FLAG_STANDING_SHIFT;
  if (year === 0 || (f & STANDING_BUILDING) === 0 || (f & STANDING_YEAR_MASK) === 0) return true;
  const from = (f & STANDING_YEAR_MASK) + STANDING_YEAR_BASE;
  return year > from || (year === from && yearWave >= wave);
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
uniform highp uint uYear;
uniform highp uint uYearWave;
uniform highp uint uYearNow;
// 1: draw buildings alone (a tile beside a full street that draws everything else).
uniform highp uint uBuildingsOnly;
highp uvec4 versionAt(highp uint idx) {
  highp uint w = uint(textureSize(uTime, 0).x);
  highp ivec2 at = ivec2(int(idx % w), int(idx / w));
  return texelFetch(uTime, at, 0);
}
// The calendar year ("Through the years"; uYear 0 is off): a building, whose row carries the standing bits in flag
// bits 16..30 (see contracts/standing.ts), shows from its year on, and a new one rises with the same wave as a pack.
bool yearVisible(highp uvec4 t) {
  highp uint f = t.w >> 16u;
  if (uYear == 0u || (f & ${STANDING_BUILDING}u) == 0u || (f & ${STANDING_YEAR_MASK}u) == 0u) return true;
  highp uint from = (f & ${STANDING_YEAR_MASK}u) + ${STANDING_YEAR_BASE}u;
  return uYear > from || (uYear == from && uYearWave >= t.z);
}
bool versionVisible(highp uvec4 t) {
  highp uint level = uEra & 255u;
  return (uSeq > t.x || (uSeq == t.x && uWave >= t.z)) && uSeq < t.y && level >= ((t.w >> 8u) & 255u) && yearVisible(t)
    && (uBuildingsOnly == 0u || ((t.w >> 16u) & ${STANDING_BUILDING}u) != 0u);
}
const highp uint DOUBT_YEARS[7] = uint[7](${STANDING_DOUBT_YEARS.map((y) => `${y}u`).join(", ")});
/** A drawn building whose year is still in doubt is drawn lighter; nothing is lighter in the current year. */
bool versionLight(highp uvec4 t) {
  highp uint f = t.w >> 16u;
  if (uYear == 0u || (f & ${STANDING_BUILDING}u) == 0u || uYear >= uYearNow) return false;
  highp uint stored = f & ${STANDING_YEAR_MASK}u;
  if (stored == 0u) return true;
  highp uint from = stored + ${STANDING_YEAR_BASE}u;
  if (uYear < from) return false;
  highp uint code = (f >> ${STANDING_DOUBT_SHIFT}u) & ${STANDING_DOUBT_MASK}u;
  if (code == ${STANDING_DOUBT_UNTIL_NOW}u) return true;
  return uYear < from + DOUBT_YEARS[code];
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
