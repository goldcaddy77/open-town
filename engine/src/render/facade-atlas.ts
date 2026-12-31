// The runtime atlas of the facade kinds: the carried canvases read once into a texture array, one layer per
// kind, variant and plain/blank wall, plus a roof layer. Built on first use and shared by every chunk.
import type * as THREE from "three";
import { FACADE_KINDS, FACADE_SIZE, facadeCanvas } from "../../oc/facades.js";
import { materials as carriedMaterials } from "../../oc/finishes.js";
import {
  type AtlasLayer,
  facadeLayerSize,
  flipRows,
  halveRgba,
  LAYER_COUNT,
  layerIndex,
  rgbaAtlas,
  rgbaLayer,
  VARIANTS,
} from "./atlas";

export interface FacadeTextures {
  facades: THREE.DataArrayTexture;
}

// One array per quality: a page that opens a phone and a desktop viewer must not share a size.
const cached = new Map<boolean, FacadeTextures>();

function carriedShingle(): CanvasImageSource {
  const mats = carriedMaterials() as { shingle: { mat: { map?: { image: CanvasImageSource } } } };
  return mats.shingle.mat.map?.image as CanvasImageSource;
}

/** Pixels of a facade canvas, bottom row first so they line up with the bottom-up wall UVs; halved on a phone. */
function read(canvas: HTMLCanvasElement, lowPower: boolean): AtlasLayer {
  const { width, height } = FACADE_SIZE;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const full = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
  if (!lowPower) return rgbaLayer(flipRows(full, width, height), width, height);
  const size = facadeLayerSize(true);
  return rgbaLayer(
    flipRows(halveRgba(full, width, height), size.width, size.height),
    size.width,
    size.height,
  );
}

/** The shingle image the viewer already made, scaled to a facade layer. */
function shingleCanvas(src: CanvasImageSource): HTMLCanvasElement {
  const { width, height } = FACADE_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  (canvas.getContext("2d") as CanvasRenderingContext2D).drawImage(src, 0, 0, width, height);
  return canvas;
}

/** Pass the shingle image the viewer already drew so roofs keep the same pattern; without one the carried materials are made once. */
export function facadeTextures(shingle?: CanvasImageSource, lowPower = false): FacadeTextures {
  const hit = cached.get(lowPower);
  if (hit) return hit;
  const layers: AtlasLayer[] = new Array(LAYER_COUNT);
  for (const kind of FACADE_KINDS)
    for (let v = 0; v < VARIANTS; v++)
      for (const blank of [false, true])
        layers[layerIndex(kind, v, blank)] = read(
          facadeCanvas(kind, v, blank) as HTMLCanvasElement,
          lowPower,
        );
  // Roofs take the stated roof colour as a tint over the carried shingle texture.
  layers[LAYER_COUNT - 1] = read(shingleCanvas(shingle ?? carriedShingle()), lowPower);
  const made = { facades: rgbaAtlas(layers) };
  cached.set(lowPower, made);
  return made;
}
