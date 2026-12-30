// The street in front of a published home. Pure helpers: where each front walk ends, how far a published
// street must lie from that end to count as the walk's street, and how many walks have none.
import type { StreetQuality } from "@opentown/contracts";
import { nearOnLine } from "../estimators/entrances";
import { onPavement, onSidewalk } from "../estimators/road-place";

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
  /** The width of its pavement, metres; with it the street counts what stands on it. */
  surface_m?: number;
  /** The widths of its sidewalks, metres, left and right of its line's direction. */
  walk_left_m?: number;
  walk_right_m?: number;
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

/** What the pavement did to the trees, poles and hydrants of a release: how many were moved, which were left out. */
export interface PlacedThings {
  moved: number;
  left_out_keys: readonly string[];
}

/** How many of the points (local metres) stand on a published street's pavement. */
export function thingsOnPavement(points: readonly Pt[], streets: readonly PublishedStreet[]): number {
  const roads = streets.flatMap((s) => s.lines.map((line) => ({ line, width_m: s.surface_m ?? 0 })));
  return points.filter((p) => onPavement(p, roads)).length;
}

/** How many of the points (local metres) stand on a published street's sidewalk. */
export function thingsOnSidewalk(points: readonly Pt[], streets: readonly PublishedStreet[]): number {
  const roads = streets.flatMap((s) =>
    s.lines.map((line) => ({
      line,
      width_m: s.surface_m ?? 0,
      walk_left_m: s.walk_left_m ?? 0,
      walk_right_m: s.walk_right_m ?? 0,
    })),
  );
  return points.filter((p) => onSidewalk(p, roads)).length;
}

export function streetQuality(
  ends: readonly Pt[],
  streets: readonly PublishedStreet[],
  things: { points: readonly Pt[]; placed: PlacedThings } = {
    points: [],
    placed: { moved: 0, left_out_keys: [] },
  },
  unwired: readonly string[] = [],
  tooFar: readonly string[] = [],
): StreetQuality {
  return {
    walks: ends.length,
    without_street: walksWithoutStreet(ends, streets),
    on_pavement: thingsOnPavement(things.points, streets),
    on_sidewalk: thingsOnSidewalk(things.points, streets),
    moved: things.placed.moved,
    left_out: things.placed.left_out_keys.length,
    left_out_keys: [...things.placed.left_out_keys],
    unwired: unwired.length,
    unwired_keys: [...unwired],
    too_far: tooFar.length,
    too_far_keys: [...tooFar],
  };
}

/** A road with its recorded lines and the lines it is drawn on (the same where it was not moved). */
export interface RoadPair {
  recorded: readonly Pt[][];
  drawn: readonly Pt[][];
}

/**
 * A finished house's apron after the road moved: it paves on to the street, so it grows by how much
 * farther the drawn road lies from the house than the recorded one did, and shrinks when it came nearer.
 * Only the one road the house stands on counts: the nearest by its recorded line, within `max_m`;
 * a road elsewhere in town that moved says nothing of this house. `at` is where the apron meets the street
 * (the drive's street end), `start` where its paving starts (default `at`), all in local metres.
 */
export function apronAfterShift(
  apron_m: number,
  at: Pt,
  roads: readonly RoadPair[],
  max_m = 20,
  start: Pt = at,
): number {
  const nearest = (p: Pt, lines: readonly Pt[][]) =>
    lines.reduce(
      (d, l) => Math.min(d, nearOnLine(p, l)?.d ?? Number.POSITIVE_INFINITY),
      Number.POSITIVE_INFINITY,
    );
  // The street is the one nearest the apron's street end (`at`); the change is measured from the paving's start.
  let own: { near: number; road: RoadPair } | null = null;
  for (const road of roads) {
    const near = nearest(at, road.recorded);
    if (near <= max_m && (!own || near < own.near)) own = { near, road };
  }
  if (!own) return apron_m;
  const was = nearest(start, own.road.recorded);
  const now = nearest(start, own.road.drawn);
  if (!Number.isFinite(was) || !Number.isFinite(now)) return apron_m;
  return Math.round(Math.max(0, Math.min(max_m, apron_m + (now - was))) * 100) / 100;
}

/** The line strings of a published geometry, whatever the cut left: one line, several, or a collection. */
export function linesOf(g: { type: string; coordinates?: unknown; geometries?: unknown[] }): number[][][] {
  if (g.type === "LineString") return [g.coordinates as number[][]];
  if (g.type === "MultiLineString") return g.coordinates as number[][][];
  if (g.type === "GeometryCollection")
    return (g.geometries ?? []).flatMap((x) => linesOf(x as Parameters<typeof linesOf>[0]));
  return [];
}
