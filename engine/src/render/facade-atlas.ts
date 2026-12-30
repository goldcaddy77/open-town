// The runtime atlas of the facade kinds: the carried canvases read once into a texture array, one layer per
// kind, variant and plain/blank wall, plus a roof layer. Built on first use and shared by every chunk.
import type * as THREE from "three";
import { FACADE_KINDS, FACADE_SIZE, facadeCanvas } from "../../oc/facades.js";
import { materials as carriedMaterials } from "../../oc/finishes.js";
import { type AtlasLayer, flipRows, LAYER_COUNT, layerIndex, rgbaAtlas, rgbaLayer, VARIANTS } from "./atlas";

export interface FacadeTextures {
  facades: THREE.DataArrayTexture;
}

let cached: FacadeTextures | null = null;

function carriedShingle(): CanvasImageSource {
  const mats = carriedMaterials() as { shingle: { mat: { map?: { image: CanvasImageSource } } } };
  return mats.shingle.mat.map?.image as CanvasImageSource;
}

/** Pixels of a facade canvas, bottom row first so they line up with the bottom-up wall UVs. */
function read(canvas: HTMLCanvasElement): Uint8Array {
  const { width, height } = FACADE_SIZE;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  return flipRows(new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer), width, height);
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
export function facadeTextures(shingle?: CanvasImageSource): FacadeTextures {
  if (cached) return cached;
  const { width, height } = FACADE_SIZE;
  const layers: AtlasLayer[] = new Array(LAYER_COUNT);
  for (const kind of FACADE_KINDS)
    for (let v = 0; v < VARIANTS; v++)
      for (const blank of [false, true])
        layers[layerIndex(kind, v, blank)] = rgbaLayer(
          read(facadeCanvas(kind, v, blank) as HTMLCanvasElement),
          width,
          height,
        );
  // Roofs take the stated roof colour as a tint over the carried shingle texture.
  layers[LAYER_COUNT - 1] = rgbaLayer(read(shingleCanvas(shingle ?? carriedShingle())), width, height);
  cached = { facades: rgbaAtlas(layers) };
  return cached;
}
