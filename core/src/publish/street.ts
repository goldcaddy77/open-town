// The street in front of a published home. Pure helpers: where each front walk ends, how far a published
// street must lie from that end to count as the walk's street, and how many walks have none.
import type { StreetQuality } from "@opentown/contracts";
import { nearOnLine } from "../estimators/entrances";
import { CURB_M, onPavement, onSidewalk, type Pavement } from "../estimators/road-place";
import { boxOf, Grid } from "../resolve/grid";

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

/** Side of the grid cells the town's streets are looked up by, metres. */
const CELL_M = 50;

/**
 * What lies near a point, without asking every street in town: each line is filed under its box, grown by how far from
 * the line it can still matter. What comes back still needs its own test.
 */
function byPlace<T>(items: readonly T[], lineOf: (t: T) => Pt[], reachOf: (t: T) => number): (p: Pt) => T[] {
  const grid = new Grid<T>(CELL_M);
  for (const t of items) {
    const [x0, y0, x1, y1] = boxOf(lineOf(t));
    const r = reachOf(t) + 0.01;
    grid.add(t, [x0 - r, y0 - r, x1 + r, y1 + r]);
  }
  return (p) => grid.near([p[0], p[1], p[0], p[1]], 0);
}

/** How many of the walk ends (local metres) have no published street within its reach. */
export function walksWithoutStreet(ends: readonly Pt[], streets: readonly PublishedStreet[]): number {
  const near = byPlace(
    streets.flatMap((s) => s.lines.map((line) => ({ line, reach_m: s.reach_m + STREET_SLACK_M }))),
    (r) => r.line,
    (r) => r.reach_m,
  );
  let none = 0;
  for (const end of ends) {
    const served = near(end).some((r) => {
      const on = nearOnLine(end, r.line);
      return on !== null && on.d <= r.reach_m;
    });
    if (!served) none++;
  }
  return none;
}

/** What the pavement did to the trees, poles and hydrants of a release: how many were moved, which were left out. */
export interface PlacedThings {
  moved: number;
  left_out_keys: readonly string[];
}

/** The roads whose pavement or sidewalk may lie under a point. */
const roadsNear = (roads: readonly Pavement[]) =>
  byPlace(
    roads,
    (r) => r.line,
    (r) => r.width_m / 2 + CURB_M + Math.max(r.walk_left_m ?? 0, r.walk_right_m ?? 0),
  );

/** How many of the points (local metres) stand on a published street's pavement. */
export function thingsOnPavement(points: readonly Pt[], streets: readonly PublishedStreet[]): number {
  const near = roadsNear(
    streets.flatMap((s) => s.lines.map((line) => ({ line, width_m: s.surface_m ?? 0 }))),
  );
  return points.filter((p) => onPavement(p, near(p))).length;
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
  const near = roadsNear(roads);
  return points.filter((p) => onSidewalk(p, near(p))).length;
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

/**
 * Half a road's pavement width, metres: its own recorded width when it has a positive one, else the default. The
 * backdrop draws a road outside every published area at this same width, so the apron meets what is drawn.
 */
export function halfWidthOf(recordedWidthM: unknown, defaultWidthM: number): number {
  return (typeof recordedWidthM === "number" && recordedWidthM > 0 ? recordedWidthM : defaultWidthM) / 2;
}

/** A road with its recorded lines, the lines it is drawn on (the same where it was not moved) and half its pavement's width. */
export interface RoadPair {
  recorded: readonly Pt[][];
  drawn: readonly Pt[][];
  half_width_m: number;
}

/** How far short of the recorded pavement edge the model's own apron end may stop for it to count as reaching the street, metres. */
const APRON_REACH_TOLERANCE_M = 1.5;

/**
 * A finished house's apron paved on to the drawn pavement's edge. It is laid along the drive's own direction
 * (from `start`, where the paving starts, through `at`, where the model's apron ends) and stops where it meets the
 * edge: half the road's width short of the drawn line. The length the model held is not used (its error would
 * stay); it only finds the street and tells whether the apron reaches one: the one road the house stands on is the
 * nearest by its recorded line to `at`, within `max_m`, and an apron whose end stops more than
 * `APRON_REACH_TOLERANCE_M` short of that road's recorded edge does not reach it and keeps its length, as does a house
 * with no such road. All in local metres.
 */
export function apronToPavementEdge(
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
  let own: { near: number; road: RoadPair } | null = null;
  for (const road of roads) {
    const near = nearest(at, road.recorded);
    if (near <= max_m && (!own || near < own.near)) own = { near, road };
  }
  if (!own) return apron_m;
  const { road } = own;
  // Only an apron that stops short of the recorded edge is left alone; one that runs past the edge reaches the street.
  if (own.near - road.half_width_m > APRON_REACH_TOLERANCE_M) return apron_m;
  const len = Math.hypot(at[0] - start[0], at[1] - start[1]);
  if (len === 0) return apron_m;
  const dir: Pt = [(at[0] - start[0]) / len, (at[1] - start[1]) / len];
  // How far into the pavement the point `t` metres out along the drive lies (above zero: on the road).
  const into = (t: number) =>
    road.half_width_m - nearest([start[0] + dir[0] * t, start[1] + dir[1] * t], road.drawn);
  if (!Number.isFinite(into(0))) return apron_m;
  if (into(0) >= 0) return 0;
  const STEP_M = 0.05;
  let lo = 0;
  let hi = Number.NaN;
  for (let t = STEP_M; t <= max_m + STEP_M; t += STEP_M) {
    if (into(t) >= 0) {
      hi = t;
      break;
    }
    lo = t;
  }
  if (Number.isNaN(hi)) return apron_m;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (into(mid) >= 0) hi = mid;
    else lo = mid;
  }
  return Math.round(hi * 100) / 100;
}

/** The line strings of a published geometry, whatever the cut left: one line, several, or a collection. */
export function linesOf(g: { type: string; coordinates?: unknown; geometries?: unknown[] }): number[][][] {
  if (g.type === "LineString") return [g.coordinates as number[][]];
  if (g.type === "MultiLineString") return g.coordinates as number[][][];
  if (g.type === "GeometryCollection")
    return (g.geometries ?? []).flatMap((x) => linesOf(x as Parameters<typeof linesOf>[0]));
  return [];
}
