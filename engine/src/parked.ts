// Where cars may be parked, worked out by rule from the town's own roads, driveways, house outlines, trees and poles.
// Pure geometry in metres (east, north): no scene, no random draw. The same roads and the same clearances give the same
// rows of spaces every time, and none of it is seen in the town: every space here is made up. What stands in a space
// (which car, which paint, whether the space is taken at all) is drawn by Open Cambridge's own code from the row
// (`render/parked-cars.ts`); this file only says where a whole car can stand.
import { CORNER_RADIUS_M } from "./corner";
import type { Pt } from "./ground";
import { Buckets } from "./spatial";

/** Half the longest body an illustration is given, and the most it is shifted along its space, metres. */
export const CAR_HALF_LENGTH_M = 3.2;
/** Half the width the clearance is worked with, metres: a little wider than the drawn body. */
export const CAR_HALF_WIDTH_M = 1.1;
/** A car stands this far inside the face of the curb, metres. */
export const CURB_GAP_M = 0.3;
/** Each parked car leaves at least this half width of travel lane between the rows, metres. */
export const MIN_LANE_HALF_M = 1.2;
/** The distance from one space to the next along a row, metres: a van's length and a gap. */
export const SPACE_PITCH_M = 6.8;
/** A row begins this far from the end of its road, beyond the car's own half length, metres. */
export const END_GAP_M = 0.5;
/** A crosswalk's band at the mouth of a side road, metres. */
export const CROSSING_BAND_M = 3;
/** A car keeps this far beyond the side road's edge where the curb rounds a corner and the crosswalk lies, metres. */
export const JUNCTION_REACH_M = CORNER_RADIUS_M + CROSSING_BAND_M;
/** A car keeps this far from a driveway's outline and from the strip in front of it, metres. */
export const DRIVEWAY_GAP_M = 0.8;
/** A car keeps this far from a house outline, metres. */
export const HOUSE_GAP_M = 0.3;
/** A car keeps this far from a tree's middle (its trunk and its roots), metres. */
export const TREE_CLEAR_M = 0.9;
/** A car keeps this far from a pole's or a post's middle, metres. */
export const POST_CLEAR_M = 0.6;
/** A car's corners stay this far inside the edge of the paved road, metres. */
export const EDGE_MARGIN_M = 0.1;
/** Two pieces of one street whose ends lie this close are one joint, not a corner, metres. */
const JOIN_GAP_M = 0.5;
/** A road's end that lies this far inside another road's edge runs onto it, metres. */
const RUNS_ONTO_M = 1;
/** A driveway whose outline comes within this far beyond a road's sidewalk still opens onto that road, metres. */
const DRIVEWAY_SLACK_M = 1.5;

export type Side = "right" | "left";

/** A road that may have cars along it. Bridges and roads over others are not given: they have no curb to park at. */
export interface ParkedRoad {
  id: string;
  /** The street's name, or an empty string: two pieces with the same name that meet end to end are one street. */
  name: string;
  line: readonly Pt[];
  /** Half the width of the road's surface, metres. */
  half: number;
  /** How far from the line the sidewalk's outer edge lies, metres. */
  reach: number;
}

/** What a car must keep clear of. Outlines are rings, the rest are the middles of things standing. */
export interface Clearances {
  footprints: readonly (readonly Pt[])[];
  driveways: readonly (readonly Pt[])[];
  trees: readonly Pt[];
  posts: readonly Pt[];
}

/**
 * A row of spaces along one side of a road. Its line runs the way the cars on that side face, and each space is
 * `[along, offset]`: metres along the line and metres to the right of it (a negative offset is to the left), the
 * convention of Open Cambridge's curb spaces.
 */
export interface ParkingRow {
  id: string;
  side: Side;
  line: Pt[];
  spaces: [number, number][];
}

/** A body's footprint: its middle, the direction its front faces, and half its length and width. */
export interface Rect {
  x: number;
  y: number;
  dx: number;
  dy: number;
  hl: number;
  hw: number;
}

export const EMPTY_CLEARANCES: Clearances = { footprints: [], driveways: [], trees: [], posts: [] };

export function rectCorners(r: Rect): Pt[] {
  const [px, py] = [r.dy, -r.dx];
  return [
    [r.x + r.dx * r.hl + px * r.hw, r.y + r.dy * r.hl + py * r.hw],
    [r.x + r.dx * r.hl - px * r.hw, r.y + r.dy * r.hl - py * r.hw],
    [r.x - r.dx * r.hl - px * r.hw, r.y - r.dy * r.hl - py * r.hw],
    [r.x - r.dx * r.hl + px * r.hw, r.y - r.dy * r.hl + py * r.hw],
  ];
}

/** A point in the rectangle's own frame: `u` along its front, `v` across. */
const local = (r: Rect, p: Pt): Pt => {
  const [a, b] = [p[0] - r.x, p[1] - r.y];
  return [a * r.dx + b * r.dy, a * r.dy - b * r.dx];
};

/** Whether a circle touches the rectangle. */
export function rectHitsCircle(r: Rect, c: Pt, radius: number): boolean {
  const [u, v] = local(r, c);
  const [du, dv] = [Math.max(Math.abs(u) - r.hl, 0), Math.max(Math.abs(v) - r.hw, 0)];
  return du * du + dv * dv <= radius * radius;
}

/** Whether a segment crosses the box `[-hl, hl] x [-hw, hw]`. */
function segmentHitsBox(a: Pt, b: Pt, hl: number, hw: number): boolean {
  let [t0, t1] = [0, 1];
  const d: Pt = [b[0] - a[0], b[1] - a[1]];
  for (const [p, q, lo, hi] of [
    [d[0], a[0], -hl, hl],
    [d[1], a[1], -hw, hw],
  ] as const) {
    if (Math.abs(p) < 1e-12) {
      if (q < lo || q > hi) return false;
    } else {
      const [ta, tb] = [(lo - q) / p, (hi - q) / p];
      t0 = Math.max(t0, Math.min(ta, tb));
      t1 = Math.min(t1, Math.max(ta, tb));
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Whether a point lies inside a ring (even-odd). */
export function insideRing(ring: readonly Pt[], p: Pt): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/** Whether a ring touches the rectangle, each side of the rectangle grown by `margin`. */
export function rectHitsRing(r: Rect, ring: readonly Pt[], margin = 0): boolean {
  if (ring.length < 3) return false;
  const [hl, hw] = [r.hl + margin, r.hw + margin];
  const pts = ring.map((p) => local(r, p));
  if (pts.some(([u, v]) => Math.abs(u) <= hl && Math.abs(v) <= hw)) return true;
  for (let i = 0; i < pts.length; i++)
    if (segmentHitsBox(pts[i]!, pts[(i + 1) % pts.length]!, hl, hw)) return true;
  // No edge reaches the rectangle: it is either clear of the ring or wholly inside it.
  return insideRing(pts, [0, 0]);
}

/** Whether two rectangles overlap (separating axes). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  for (const [from, other] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const [ax, ay, half] of [
      [from.dx, from.dy, from.hl],
      [from.dy, -from.dx, from.hw],
    ] as const) {
      const centre = (other.x - from.x) * ax + (other.y - from.y) * ay;
      const reach =
        Math.abs(other.dx * ax + other.dy * ay) * other.hl +
        Math.abs(other.dy * ax - other.dx * ay) * other.hw;
      if (Math.abs(centre) > half + reach) return false;
    }
  }
  return true;
}

/** Arclength at each vertex of a line. */
function cumulative(line: readonly Pt[]): number[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++)
    cum.push(cum[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]));
  return cum;
}

/** The point at arclength `s` along a line, and the unit direction there. */
function pointAt(line: readonly Pt[], cum: readonly number[], s: number): { p: Pt; d: Pt } {
  let i = 1;
  while (i < line.length - 1 && cum[i]! < s) i++;
  const [a, b] = [line[i - 1]!, line[i]!];
  const size = cum[i]! - cum[i - 1]! || 1;
  const t = (s - cum[i - 1]!) / size;
  return {
    p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
    d: [(b[0] - a[0]) / size, (b[1] - a[1]) / size],
  };
}

/** The distance from a point to the nearest point of a line. */
export function distanceToLine(line: readonly Pt[], p: Pt): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
}

/** The nearest point of a line to `p`. */
function nearestOn(line: readonly Pt[], p: Pt): Pt {
  let best = Infinity;
  let at: Pt = line[0]!;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    const q: Pt = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best) {
      best = d;
      at = q;
    }
  }
  return at;
}

const boxOf = (pts: readonly Pt[], pad = 0): [Pt, Pt] => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    x0 = Math.min(x0, p[0] - pad);
    y0 = Math.min(y0, p[1] - pad);
    x1 = Math.max(x1, p[0] + pad);
    y1 = Math.max(y1, p[1] + pad);
  }
  return [
    [x0, y0],
    [x1, y1],
  ];
};

/** The convex hull of some points (monotone chain). */
function hull(points: readonly Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const out: Pt[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

/** Where two segments cross, or null. */
function crossing(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denom;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + rx * t, a[1] + ry * t] : null;
}

/** A place where roads meet, and how far from it no car stands: the corner's curb and the crosswalk. */
export interface Junction {
  at: Pt;
  radius: number;
}

/** Every place two of the roads cross, or one runs onto the other. Two pieces of one street meeting end to end are no junction. */
export function junctionsOf(roads: readonly ParkedRoad[]): Junction[] {
  const out: Junction[] = [];
  const order = new Map(roads.map((r, i) => [r, i]));
  const index = new Buckets<ParkedRoad>();
  for (const r of roads) {
    const [lo, hi] = boxOf(r.line, r.reach);
    index.add(r, lo, hi);
  }
  const endpoints = (r: ParkedRoad): Pt[] => [r.line[0]!, r.line[r.line.length - 1]!];
  const continues = (a: ParkedRoad, b: ParkedRoad, at: Pt): boolean =>
    a.name !== "" &&
    a.name === b.name &&
    endpoints(b).some((e) => Math.hypot(e[0] - at[0], e[1] - at[1]) <= JOIN_GAP_M);
  for (const a of roads) {
    const [lo, hi] = boxOf(a.line, a.reach);
    for (const b of index.within(lo, hi)) {
      if (b === a) continue;
      // Where the two lines cross (each pair once).
      if (order.get(a)! < order.get(b)!)
        for (let i = 1; i < a.line.length; i++)
          for (let j = 1; j < b.line.length; j++) {
            const at = crossing(a.line[i - 1]!, a.line[i]!, b.line[j - 1]!, b.line[j]!);
            if (at) out.push({ at, radius: Math.max(a.half, b.half) + JUNCTION_REACH_M });
          }
      // Where this road's end lies on the other road.
      for (const e of endpoints(a))
        if (distanceToLine(b.line, e) <= b.half + RUNS_ONTO_M && !continues(a, b, e))
          out.push({ at: e, radius: Math.max(a.half, b.half) + JUNCTION_REACH_M });
    }
  }
  return out;
}

/** The strip in front of a driveway onto one road: from the outline to the road's line. A car may not stand in it. */
interface Strip {
  roadId: string;
  ring: Pt[];
}

/** Whether the driveway belongs to a road: some of its outline lies within the road's sidewalk. */
function stripsOf(roads: readonly ParkedRoad[], driveways: readonly (readonly Pt[])[]): Strip[] {
  const index = new Buckets<ParkedRoad>();
  for (const r of roads) {
    const [lo, hi] = boxOf(r.line, r.reach + DRIVEWAY_SLACK_M);
    index.add(r, lo, hi);
  }
  const out: Strip[] = [];
  for (const ring of driveways) {
    if (ring.length < 3) continue;
    const [lo, hi] = boxOf(ring);
    for (const r of index.within(lo, hi)) {
      if (!ring.some((p) => distanceToLine(r.line, p) <= r.reach + DRIVEWAY_SLACK_M)) continue;
      // The outline and where each of its corners meets the road's line: what lies between is the driveway's front.
      const footing = ring.map((p) => nearestOn(r.line, p));
      out.push({ roadId: r.id, ring: hull([...ring, ...footing]) });
    }
  }
  return out;
}

/** The clearances, indexed so a car's footprint asks only what lies near it. */
class Keepers {
  private readonly junctions = new Buckets<Junction>();
  private readonly rings = new Buckets<{ ring: readonly Pt[]; gap: number }>();
  private readonly strips = new Buckets<Strip>();
  private readonly points = new Buckets<{ at: Pt; radius: number }>();

  constructor(roads: readonly ParkedRoad[], clear: Clearances) {
    for (const j of junctionsOf(roads))
      this.junctions.add(
        j,
        [j.at[0] - j.radius, j.at[1] - j.radius],
        [j.at[0] + j.radius, j.at[1] + j.radius],
      );
    for (const [list, gap] of [
      [clear.footprints, HOUSE_GAP_M],
      [clear.driveways, DRIVEWAY_GAP_M],
    ] as const)
      for (const ring of list) {
        const [lo, hi] = boxOf(ring, gap);
        this.rings.add({ ring, gap }, lo, hi);
      }
    for (const s of stripsOf(roads, clear.driveways)) {
      const [lo, hi] = boxOf(s.ring, DRIVEWAY_GAP_M);
      this.strips.add(s, lo, hi);
    }
    for (const [list, radius] of [
      [clear.trees, TREE_CLEAR_M],
      [clear.posts, POST_CLEAR_M],
    ] as const)
      for (const at of list)
        this.points.add({ at, radius }, [at[0] - radius, at[1] - radius], [at[0] + radius, at[1] + radius]);
  }

  /** Whether a car standing as `r` (on one road's side, or in the driveway `own`) keeps clear of everything. */
  clear(r: Rect, roadId: string | null, own?: readonly Pt[]): boolean {
    const [lo, hi] = boxOf(rectCorners(r));
    for (const j of this.junctions.within(lo, hi)) if (rectHitsCircle(r, j.at, j.radius)) return false;
    for (const x of this.rings.within(lo, hi))
      if (x.ring !== own && rectHitsRing(r, x.ring, x.gap)) return false;
    for (const s of this.strips.within(lo, hi))
      if (s.roadId === roadId && rectHitsRing(r, s.ring, DRIVEWAY_GAP_M)) return false;
    for (const p of this.points.within(lo, hi)) if (rectHitsCircle(r, p.at, p.radius)) return false;
    return true;
  }
}

/** The lateral place of a car's middle from its road's line, metres: against the curb, inside it. */
export const offsetOf = (half: number): number => half - CURB_GAP_M - CAR_HALF_WIDTH_M;

/** Whether a road is wide enough for a row along one side and a lane left between. */
export const hasRoomToPark = (half: number): boolean => offsetOf(half) - CAR_HALF_WIDTH_M >= MIN_LANE_HALF_M;

/** A box in local metres: west, south, east, north. */
export type Box = readonly [number, number, number, number];

/** The row of one space a driveway holds, or null when a whole car does not fit in it, clear of everything. */
function driveRow(ring: readonly Pt[], roads: readonly ParkedRoad[], keep: Keepers): ParkingRow | null {
  const pts =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  if (pts.length < 3) return null;
  // The drive's axis is its longest edge.
  let axis: Pt = [1, 0];
  let longest = 0;
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > longest) {
      longest = len;
      axis = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    }
  });
  if (!longest) return null;
  const us = pts.map((p) => p[0] * axis[0] + p[1] * axis[1]);
  const vs = pts.map((p) => p[1] * axis[0] - p[0] * axis[1]);
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  if (u1 - u0 < 2 * CAR_HALF_LENGTH_M + 0.6 || v1 - v0 < 2 * CAR_HALF_WIDTH_M + 0.4) return null;
  const [um, vm] = [(u0 + u1) / 2, (v0 + v1) / 2];
  const middle: Pt = [um * axis[0] - vm * axis[1], um * axis[1] + vm * axis[0]];
  // The nose points to the end nearer a road.
  const near = (p: Pt) => Math.min(Infinity, ...roads.map((r) => distanceToLine(r.line, p)));
  const ahead =
    near([middle[0] + axis[0] * 3, middle[1] + axis[1] * 3]) <=
    near([middle[0] - axis[0] * 3, middle[1] - axis[1] * 3]);
  const face: Pt = ahead ? axis : [-axis[0], -axis[1]];
  // Where the car stands: the drive's middle, or else the end of it farthest from the road (behind the sidewalk, when the
  // drive runs across it). Its whole body is inside the drive's outline, off every road's paving and sidewalk, and clear of all
  // else but that outline.
  const back = 1 - 2 * Number(ahead);
  const reach = CAR_HALF_LENGTH_M + 0.3;
  const spots: Pt[] = [
    middle,
    [
      middle[0] + axis[0] * back * ((u1 - u0) / 2 - reach),
      middle[1] + axis[1] * back * ((u1 - u0) / 2 - reach),
    ],
  ];
  let place: Pt | null = null;
  for (const at of spots) {
    const rect: Rect = {
      x: at[0],
      y: at[1],
      dx: face[0],
      dy: face[1],
      hl: CAR_HALF_LENGTH_M,
      hw: CAR_HALF_WIDTH_M,
    };
    const corners = rectCorners(rect);
    if (!corners.every((c) => insideRing(pts, c))) continue;
    const onWalk = roads.some((r) =>
      [...corners, at].some((c) => distanceToLine(r.line, c) <= r.reach + EDGE_MARGIN_M),
    );
    if (onWalk || !keep.clear(rect, null, ring)) continue;
    place = at;
    break;
  }
  if (!place) return null;
  const [mx, my] = place;
  return {
    id: `drive@${mx.toFixed(1)},${my.toFixed(1)}`,
    side: "right",
    line: [
      [mx - face[0], my - face[1]],
      [mx + face[0], my + face[1]],
    ],
    spaces: [[1, 0]],
  };
}

/** The point a space stands at: along its row, and offset to the right. */
function spaceAt(row: ParkingRow, [along, offset]: readonly [number, number]): Pt {
  const { p, d } = pointAt(row.line, cumulative(row.line), along);
  return [p[0] + d[1] * offset, p[1] - d[0] * offset];
}

/** The rows with only the spaces whose car stands inside the box (west and south edges in, east and north out). */
export function clipRows(rows: readonly ParkingRow[], box: Box): ParkingRow[] {
  const out: ParkingRow[] = [];
  for (const row of rows) {
    const spaces = row.spaces.filter((sp) => {
      const [e, n] = spaceAt(row, sp);
      return e >= box[0] && e < box[2] && n >= box[1] && n < box[3];
    });
    if (spaces.length) out.push({ ...row, spaces });
  }
  return out;
}

/**
 * Every row of spaces the roads allow, and one for each driveway a car fits in. A space is kept only where a whole
 * car, at the longest and widest the draw may give it, stands inside the road's own paving (so never on a sidewalk),
 * clear of every corner and crosswalk, of the strip in front of each driveway on its side, and of each house outline,
 * tree and pole. A car in a driveway stands behind the sidewalk, inside the drive's outline. A town that drives on the
 * left has its rows face the other way.
 */
export function planParking(
  roads: readonly ParkedRoad[],
  clear: Clearances = EMPTY_CLEARANCES,
  drivesOn: Side = "right",
): ParkingRow[] {
  const keep = new Keepers(roads, clear);
  const rows: ParkingRow[] = [];
  for (const road of roads) {
    if (road.line.length < 2 || !hasRoomToPark(road.half)) continue;
    // The cars on the right of the road's line face along it when the town drives on the right; the left side faces back.
    for (const side of ["right", "left"] as const) {
      const faces = (side === "right") === (drivesOn === "right");
      const line = faces ? [...road.line] : [...road.line].reverse();
      const cum = cumulative(line);
      const total = cum[cum.length - 1]!;
      const margin = CAR_HALF_LENGTH_M + END_GAP_M;
      const count = total < 2 * margin ? 0 : Math.floor((total - 2 * margin) / SPACE_PITCH_M) + 1;
      const first = (total - (count - 1) * SPACE_PITCH_M) / 2;
      // An offset is to the right of the row's own line: the road's right side is that only while the row runs along it.
      const lateral = offsetOf(road.half) * (side === "right" ? 1 : -1) * (faces ? 1 : -1);
      const spaces: [number, number][] = [];
      for (let k = 0; k < count; k++) {
        const s = first + k * SPACE_PITCH_M;
        const { p, d } = pointAt(line, cum, s);
        const rect: Rect = {
          x: p[0] + d[1] * lateral,
          y: p[1] - d[0] * lateral,
          dx: d[0],
          dy: d[1],
          hl: CAR_HALF_LENGTH_M,
          hw: CAR_HALF_WIDTH_M,
        };
        // Inside the paving: every corner of the body within the road's edge, also along a bend.
        if (rectCorners(rect).some((c) => distanceToLine(road.line, c) > road.half - EDGE_MARGIN_M)) continue;
        if (!keep.clear(rect, road.id)) continue;
        spaces.push([s, lateral]);
      }
      if (spaces.length) rows.push({ id: `${road.id}/${side}`, side, line, spaces });
    }
  }
  // And a car in each driveway a whole car fits in.
  for (const ring of clear.driveways) {
    const row = driveRow(ring, roads, keep);
    if (row) rows.push(row);
  }
  return rows;
}
