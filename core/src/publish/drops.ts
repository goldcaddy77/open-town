// A house's service drop ends on what is drawn. The estimate ends it on the estimated house; once a finished model
// stands in for that house, the wire is moved to a point on the model's own wall or eave. A model with no triangle
// that can be read gives no point: its drop is taken out and the house listed.
import type { ChunkFeature, projector } from "@opentown/contracts";
import { endOnModel, type Tri } from "../estimators/wires";

type Span = { to: [number, number]; from_h_m: number; to_h_m: number; sag_m: number };
const DROP = /^building:(.*):service_drop$/;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r8 = (x: number) => Math.round(x * 1e8) / 1e8;

/**
 * Moves each service drop of a house with a finished model (`models`, by the building's key) to a point on the model;
 * returns the keys of the houses left with no wire, sorted. A drop a person saw is left as it is. Changes the features.
 */
export function endDropsOnModels(
  features: readonly ChunkFeature[],
  models: ReadonlyMap<string, readonly Tri[]>,
  P: ReturnType<typeof projector>,
): string[] {
  const unwired = new Set<string>();
  if (!models.size) return [];
  for (const f of features) {
    const spans = f.properties["wire.spans"] as Record<string, Span> | undefined;
    const g = f.geometry as { type: string; coordinates: number[] };
    if (!spans || typeof spans !== "object" || g.type !== "Point") continue;
    const pole = P.toLocal(g.coordinates[0]!, g.coordinates[1]!, 0).slice(0, 2) as [number, number];
    for (const [key, span] of Object.entries(spans)) {
      const building = DROP.exec(key)?.[1];
      const tris = building === undefined ? undefined : models.get(building);
      if (!tris) continue;
      const lead = (f.properties._pe?.["wire.spans"] as Record<string, unknown[]> | undefined)?.[key]?.[0];
      if (lead === "seen") continue;
      const end = endOnModel(tris, pole, span.to_h_m);
      if (!end) {
        delete spans[key];
        const pe = f.properties._pe?.["wire.spans"] as Record<string, unknown> | undefined;
        if (pe) delete pe[key];
        unwired.add(building!);
        continue;
      }
      const was = P.toLocal(span.to[0], span.to[1], 0);
      const before = Math.hypot(was[0]! - pole[0], was[1]! - pole[1]);
      const after = Math.hypot(end.at[0] - pole[0], end.at[1] - pole[1]);
      const [lon, lat] = P.toLonLat(end.at[0], end.at[1], 0);
      span.to = [r8(lon!), r8(lat!)];
      span.to_h_m = r2(Math.max(0.5, end.h_m));
      if (before > 1e-6) span.sag_m = r2(span.sag_m * (after / before));
    }
  }
  // A pole left with no wire at all says nothing of wires.
  for (const f of features) {
    const spans = f.properties["wire.spans"] as Record<string, Span> | undefined;
    if (!spans || typeof spans !== "object" || Object.keys(spans).length) continue;
    delete f.properties["wire.spans"];
    delete f.properties._p?.["wire.spans"];
    delete f.properties._pe?.["wire.spans"];
  }
  return [...unwired].sort();
}

/**
 * The houses (by building key) that carry no service drop in the features and are not already listed as `unwired`:
 * those whose nearest pole that carries wires was past the farthest a drop may run, or that had no such pole.
 * `removed` are the houses whose drop a person removed: not counted. Sorted.
 */
export function housesWithoutDrop(
  features: readonly ChunkFeature[],
  houses: Iterable<string>,
  unwired: readonly string[],
  removed: Iterable<string> = [],
): string[] {
  const served = new Set<string>([...unwired, ...removed]);
  for (const f of features) {
    const spans = f.properties["wire.spans"] as Record<string, unknown> | undefined;
    if (!spans || typeof spans !== "object") continue;
    for (const key of Object.keys(spans)) {
      const building = DROP.exec(key)?.[1];
      if (building !== undefined) served.add(building);
    }
  }
  return [...new Set(houses)].filter((h) => !served.has(h)).sort();
}
