// The outlines the round map draws, read from the layers the town already loaded: streets as centre lines with
// their width, buildings and bodies of water as outlines, all in local metres (east, north). Pure, so it needs no browser.
import type { ChunkFeature, ReleaseManifest } from "@opentown/contracts";
import type { MapShapes } from "./feature";
import { isWater } from "./recipes/surface";

type Layer = ReleaseManifest["layers"][number];
type Pt = [number, number];

/** A street's width when its data gives none, metres. */
const DEFAULT_ROAD_M = 7;

export const emptyShapes = (): MapShapes => ({ roads: [], buildings: [], water: [] });

const rings = (f: ChunkFeature): [number, number][][] => {
  const g = f.geometry;
  if (g.type === "Polygon") return g.coordinates[0] ? [g.coordinates[0] as [number, number][]] : [];
  if (g.type === "MultiPolygon")
    return g.coordinates.flatMap((p) => (p[0] ? [p[0] as [number, number][]] : []));
  return [];
};

const lines = (f: ChunkFeature): [number, number][][] => {
  const g = f.geometry;
  if (g.type === "LineString") return [g.coordinates as [number, number][]];
  if (g.type === "MultiLineString") return g.coordinates as [number, number][][];
  return [];
};

/** The shapes one layer's features add, by the recipe the layer is drawn with. `toLocal` takes longitude and latitude. */
export function addShapes(
  out: MapShapes,
  layer: Layer,
  features: readonly ChunkFeature[],
  toLocal: (lon: number, lat: number) => Pt,
): void {
  const spec = layer.render;
  if (!spec) return;
  const local = (ring: [number, number][]): Pt[] => ring.map((c) => toLocal(c[0], c[1]));
  if (spec.recipe === "ribbon") {
    for (const f of features) {
      const w = f.properties["road.surface_width_m"];
      const width = typeof w === "number" && w > 0 ? w : Number(spec.default_width_m ?? DEFAULT_ROAD_M);
      for (const l of lines(f)) out.roads.push({ line: local(l), width });
    }
  } else if (spec.recipe === "building") {
    for (const f of features) for (const r of rings(f)) out.buildings.push(local(r));
  } else if (spec.recipe === "surface") {
    for (const f of features)
      for (const r of rings(f)) {
        const ring = local(r);
        if (isWater(ring, spec)) out.water.push(ring);
      }
  }
}

export function mergeShapes(parts: readonly MapShapes[]): MapShapes {
  return {
    roads: parts.flatMap((p) => p.roads),
    buildings: parts.flatMap((p) => p.buildings),
    water: parts.flatMap((p) => p.water),
  };
}
