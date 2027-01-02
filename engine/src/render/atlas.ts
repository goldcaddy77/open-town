// One facade texture array instead of a canvas texture per material: 6 kinds x 4 variants x plain/blank
// plus the roof, 49 layers of one size, one format and one mip count. Plain RGBA; the driver builds the mips.
import * as THREE from "three";

export const FACADE_KINDS = ["brick", "wood", "stucco", "stone", "metal", "glass"] as const;
export const VARIANTS = 4;
export const ROOF_LAYER = FACADE_KINDS.length * VARIANTS * 2;
export const LAYER_COUNT = ROOF_LAYER + 1;
export const ANISOTROPY = 4;
/**
 * A crown picture is not in the facade array: a triangle whose layer is `CROWN_LAYER_BASE + kind * CROWN_ROWS + row`
 * reads the crown sheet at that picture, with its uv 0 to 1 across the picture. Its kind and row are the sheet's
 * (`crown-sheet.ts`), so a tile's bytes do not depend on whether the device carries the sheet's higher rows.
 */
export const CROWN_LAYER_BASE = LAYER_COUNT;
export const CROWN_ROWS = 4;

/** A facade layer is about 157 px to the metre. */
export const FACADE_FULL = { width: 384, height: 512 } as const;

/**
 * The size of one facade layer. On a phone it is half each way: seen from 5 m on a 390 x 640 screen at a 60 degree
 * field of view a metre of wall is about 110 px at pixel ratio 1, and the sampler already blends the next mip
 * level (79 px to the metre) in across a sloped or farther wall, so the half size is judged by the
 * side by side pictures (the committed phone wall picture), not by the sum alone. Desktop keeps the full size.
 */
export function facadeLayerSize(lowPower: boolean): { width: number; height: number } {
  return lowPower
    ? { width: FACADE_FULL.width / 2, height: FACADE_FULL.height / 2 }
    : { width: FACADE_FULL.width, height: FACADE_FULL.height };
}

/** Half size each way by averaging every 2 x 2 block (all four channels); an odd trailing row or column is dropped (a width or height of 1 is kept). */
export function halveRgba(rgba: Uint8Array, w: number, h: number): Uint8Array {
  if (w <= 0 || h <= 0) throw new RangeError(`image size is ${w} x ${h}`);
  if (rgba.length !== w * h * 4) throw new RangeError(`image data is ${rgba.length} bytes, not ${w * h * 4}`);
  const ow = Math.max(1, w >> 1);
  const oh = Math.max(1, h >> 1);
  const out = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < oh; y++)
    for (let x = 0; x < ow; x++) {
      const x1 = Math.min(w - 1, x * 2 + 1);
      const y1 = Math.min(h - 1, y * 2 + 1);
      for (let c = 0; c < 4; c++) {
        const sum =
          rgba[(y * 2 * w + x * 2) * 4 + c]! +
          rgba[(y * 2 * w + x1) * 4 + c]! +
          rgba[(y1 * w + x * 2) * 4 + c]! +
          rgba[(y1 * w + x1) * 4 + c]!;
        out[(y * ow + x) * 4 + c] = Math.round(sum / 4);
      }
    }
  return out;
}

/** The integer layer of a facade; a whole number, so no sampler ever blends two layers. */
export function layerIndex(kind: string, variant: number, blank: boolean): number {
  const k = FACADE_KINDS.indexOf(kind as (typeof FACADE_KINDS)[number]);
  if (k < 0) throw new RangeError(`unknown facade kind: ${kind}`);
  const v = ((Math.floor(Number.isFinite(variant) ? variant : 0) % VARIANTS) + VARIANTS) % VARIANTS;
  return (k * VARIANTS + v) * 2 + (blank ? 1 : 0);
}

export interface AtlasLayer {
  width: number;
  height: number;
  /** A three.js format constant. */
  format: string | number;
  /** The mips uploaded, largest first: one, the base image, since the driver generates the rest. */
  mips: Uint8Array[];
}

/** Throws unless every layer shares size, format and mip count, and all LAYER_COUNT layers exist. */
export function validateLayers(layers: readonly AtlasLayer[]): void {
  if (layers.length !== LAYER_COUNT) throw new RangeError(`need ${LAYER_COUNT} layers, got ${layers.length}`);
  const a = layers[0]!;
  layers.forEach((l, i) => {
    if (!(l.width > 0) || !(l.height > 0)) throw new RangeError(`layer ${i} has no size`);
    if (!l.mips.length) throw new RangeError(`layer ${i} has no mips`);
    if (l.width !== a.width || l.height !== a.height) throw new RangeError(`layer ${i} size differs`);
    if (l.format !== a.format) throw new RangeError(`layer ${i} format differs`);
    if (l.mips.length !== a.mips.length) throw new RangeError(`layer ${i} mip count differs`);
    if (l.mips.some((m, k) => m.byteLength !== a.mips[k]?.byteLength))
      throw new RangeError(`layer ${i} mip byte length differs`);
  });
}

/** Reverses the rows of an RGBA image: canvases are top-down, WebGL layers (and the wall UVs) run bottom-up. */
export function flipRows(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(rgba.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) out.set(rgba.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);
  return out;
}

export function rgbaLayer(base: Uint8Array, w: number, h: number): AtlasLayer {
  if (base.length !== w * h * 4) throw new RangeError(`layer data is ${base.length} bytes, not ${w * h * 4}`);
  return { width: w, height: h, format: THREE.RGBAFormat, mips: [base] };
}

function finish<T extends THREE.Texture>(t: T): T {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = ANISOTROPY;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** The facade array: a DataArrayTexture of the base images; the driver builds the mip chain. */
export function rgbaAtlas(layers: readonly AtlasLayer[]): THREE.DataArrayTexture {
  validateLayers(layers);
  const { width, height } = layers[0]!;
  const data = new Uint8Array(width * height * 4 * layers.length);
  layers.forEach((l, i) => {
    data.set(l.mips[0]!, i * width * height * 4);
  });
  const t = new THREE.DataArrayTexture(data, width, height, layers.length);
  t.generateMipmaps = true;
  return finish(t);
}

export const ATLAS_GLSL = /* glsl */ `
uniform highp sampler2DArray uFacades;
flat in highp uint vLayer;
vec4 facade(vec2 localMetres) {
  return texture(uFacades, vec3(localMetres, float(vLayer)));
}
`;
