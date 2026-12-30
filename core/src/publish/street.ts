// The street in front of a published home. Pure helpers: where each front walk ends, how far a published
// street must lie from that end to count as the walk's street, and how many walks have none.
import type { StreetQuality } from "@opentown/contracts";
import { nearOnLine } from "../estimators/entrances";

type Pt = [number, number];

/** How far along its street, each way from a walk's end, a home's street is published past the area's edge. */
export const STREET_STRETCH_M = 30;
/** The farthest a road may lie from a walk's end and still be the street that walk leads to. */
export const STREET_SEARCH_M = 20;
/** Slack on a walk's end: walks are rounded to a centimetre and roads are cut at vertices. */
export const STREET_SLACK_M = 0.5;

/** The last point of each front walk of a building's published properties, as `[lon, lat]`. Walks that stopped short are left out. */
export function walkEnds(props: Record<string, unknown>): [number, number][] {
  const paths = props["front_walk.paths"];
  if (!Array.isArray(paths)) return [];
  const ends: [number, number][] = [];
  for (const w of paths as { path?: unknown; reaches_sidewalk?: unknown }[]) {
    if (!w || w.reaches_sidewalk === false || !Array.isArray(w.path) || w.path.length < 2) continue;
    const p = w.path.at(-1) as unknown;
    if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) ends.push([p[0], p[1]]);
  }
  return ends;
}

/** A published street in local metres, with how far its sidewalk's edge lies from its centre line. */
export interface PublishedStreet {
  lines: Pt[][];
  reach_m: number;
}

/** Half the road's width plus its widest sidewalk: what a walk's end may be from the line and still be on the sidewalk. */
export function streetReach(props: Record<string, unknown>, defaultSurfaceM = 7): number {
  const n = (k: string) => {
    const v = props[k];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  return (
    (n("road.surface_width_m") ?? defaultSurfaceM) / 2 +
    Math.max(n("road.sidewalk_left_m") ?? 0, n("road.sidewalk_right_m") ?? 0)
  );
}

/** How many of the walk ends (local metres) have no published street within its reach. */
export function walksWithoutStreet(ends: readonly Pt[], streets: readonly PublishedStreet[]): number {
  let none = 0;
  for (const end of ends) {
    const served = streets.some((s) =>
      s.lines.some((line) => {
        const near = nearOnLine(end, line);
        return near !== null && near.d <= s.reach_m + STREET_SLACK_M;
      }),
    );
    if (!served) none++;
  }
  return none;
}

export function streetQuality(ends: readonly Pt[], streets: readonly PublishedStreet[]): StreetQuality {
  return { walks: ends.length, without_street: walksWithoutStreet(ends, streets) };
}

/** The line strings of a published geometry, whatever the cut left: one line, several, or a collection. */
export function linesOf(g: { type: string; coordinates?: unknown; geometries?: unknown[] }): number[][][] {
  if (g.type === "LineString") return [g.coordinates as number[][]];
  if (g.type === "MultiLineString") return g.coordinates as number[][][];
  if (g.type === "GeometryCollection")
    return (g.geometries ?? []).flatMap((x) => linesOf(x as Parameters<typeof linesOf>[0]));
  return [];
}
