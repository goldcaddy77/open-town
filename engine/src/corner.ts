// Rounded corners: where two streets with sidewalks meet, the curb follows an arc (5 m, smaller where the block is short)
// and one sidewalk runs round it. The road fills the space outside the arc, and the curb ramps down to its lip at the
// arc's middle. Pure geometry, no three.js; `ribbon.ts` draws it and `Way` lets the ground give way to it.
// See docs/street-ground.md.
import { insideSimple, MIN_SEGMENT_M, ringCcw } from "./driveway";
import { convexParts, type Pt, polygonArea, segDistance, subtractConvex } from "./ground";
import { Buckets } from "./spatial";
import { CURB_W_M, DECK_LIFT_M, ROAD_INSET_M, WALK_SINK_M, WAY_BLEND_M, WAY_SINK_M, type Way } from "./way";

/** The curb's radius at a corner, metres, where the block is long enough. */
export const CORNER_RADIUS_M = 5;
/** Streets that meet at a sharper slant than this (sine of the angle between them: 30 degrees) keep their square corner. */
const MIN_SINE = 0.5;
/** The curb's ramp: it drops from full height to the lip over this far along the curb, metres. */
export const RAMP_M = 1.5;
/** The lip lies this long between the two slopes of the ramp, metres. */
export const LANDING_M = 1.5;
/** An arc is cut in pieces no wider than this (20 degrees: the chord is off the curve by under 8 cm at 5 m, and the triangles stay within 5% more). */
const ARC_STEP_RAD = Math.PI / 9;
/** The road under the corner runs this far under each road it meets, so its edge there is hidden, metres. */
const UNDER_M = 0.3;
/** The round sidewalk needs at least this much room inside its arc, metres. */
const MIN_INNER_M = 0.4;
/** Cuts along an arc lie at least this far apart, metres. */
const NEAR_CUT_M = 0.15;
/** The most a strip's cut end may lie off square to its edge, where a round begins: how far it slides across the strip, metres. It limits the slide; the bound on each arc point, measured from the true back line, is what keeps the back edge off the lawn. */
const SLANT_M = 0.3;
/** A round's footprint may lie this far (square metres) over another road before it is moved off it. */
const OVERLAP_M2 = 1e-4;
/** The most sidewalk a round may take away without covering it again, square metres. */
const UNCOVERED_M2 = 1e-3;
/** A round that does not keep clear is tried again this much smaller. */
const SHRINK = 0.8;

/** One street's part of a corner: where its curb and sidewalk end, and where the crossing road's mouth begins. */
export interface CornerSide {
  key: string;
  way: Way;
  /** The segment of the way's line the corner lies on, and the side of it (left is 1). */
  segment: number;
  side: 1 | -1;
  /** The sidewalk's width, metres. */
  width: number;
  /** Where the round begins: the fraction along the segment of the cut across curb and sidewalk (square to the street). */
  t: number;
  /** Where the crossing road's edge cuts the segment, at the curb's inner edge and at the sidewalk's outer edge (fractions). */
  near: number;
  far: number;
}

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Pt, b: Pt) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];
const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** The parameter along `p0` to `p1` where it meets the line through `q0` and `q1`, or null when they run parallel. */
function meet(p0: Pt, p1: Pt, q0: Pt, q1: Pt): number | null {
  const [d, e] = [sub(p1, p0), sub(q1, q0)];
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  return cross(sub(q0, p0), e) / den;
}

/** The nearest point of the segment `a` to `b` to `p`. */
function nearestOn(p: Pt, a: Pt, b: Pt): Pt {
  const [v, w] = [sub(b, a), sub(p, a)];
  const len2 = dot(v, v);
  const u = len2 ? Math.min(1, Math.max(0, dot(w, v) / len2)) : 0;
  return [a[0] + v[0] * u, a[1] + v[1] * u];
}

const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/** The point on a segment's offset line: `off` metres left of the line (right when negative), at fraction `t`. */
function offsetPoint(way: Way, i: number, t: number, off: number): Pt {
  const [p, q] = [way.line[i]!, way.line[i + 1]!];
  const [np, nq] = [way.normals[i]!, way.normals[i + 1]!];
  const at = lerp(p, q, t);
  const n = lerp(np, nq, t);
  return [at[0] + n[0] * off, at[1] + n[1] * off];
}

export class Corner {
  readonly lo: Pt;
  readonly hi: Pt;
  /** The fractions (0 to 1) along the arc where it is cut: even steps, and where the ramp bends. */
  readonly us: number[] = [];
  /** The three arcs (road edge, curb's outer edge, sidewalk's outer edge), each a point for every `us`. */
  readonly arcs: Pt[][] = [];
  /** The road under the corner: the arc's road edge, closed under both roads (counter-clockwise or not: triangulate it). */
  readonly fan: Pt[];
  /** The corner's whole footprint (road, curb and sidewalk) and its convex parts, which the ground is open under. */
  readonly outline: Pt[];
  readonly parts: Pt[][];
  /** What of the footprint the two streets' own strips do not already open in the ground: the parts less their outlines. */
  readonly holes: Pt[][];
  /** The arc's length along the road edge, metres. */
  readonly arcLength: number;
  private readonly sweep: number;
  private readonly ramp: number;
  private readonly landing: number;
  private readonly curbM: number;
  private readonly angle0: number;
  private readonly spin: number;

  constructor(
    readonly a: CornerSide,
    readonly b: CornerSide,
    readonly x: Pt,
    readonly centre: Pt,
    readonly radius: number,
  ) {
    this.curbM = a.way.curb_m;
    const offs = (s: CornerSide) => [s.way.half, s.way.half + CURB_W_M, s.way.half + CURB_W_M + s.width];
    const [oa, ob] = [offs(a), offs(b)];
    const ends = oa.map((o, j) => ({
      pa: offsetPoint(a.way, a.segment, a.t, a.side * o),
      pb: offsetPoint(b.way, b.segment, b.t, b.side * ob[j]!),
    }));
    const angles = ends.map(({ pa, pb }) => {
      const [ta, tb] = [
        Math.atan2(pa[1] - centre[1], pa[0] - centre[0]),
        Math.atan2(pb[1] - centre[1], pb[0] - centre[0]),
      ];
      return { ta, delta: wrap(tb - ta) };
    });
    this.sweep = Math.abs(angles[0]!.delta);
    this.spin = Math.sign(angles[0]!.delta) || 1;
    this.angle0 = angles[0]!.ta;
    this.arcLength = radius * this.sweep;
    // The ramp takes the middle of the arc: the lip, with a slope each side. On a short arc it shrinks to fit.
    const fit = Math.min(1, this.arcLength / (LANDING_M + 2 * RAMP_M));
    [this.landing, this.ramp] = [LANDING_M * fit, RAMP_M * fit];
    const steps = Math.max(2, Math.ceil(this.sweep / ARC_STEP_RAD));
    // The ramp's bends are kept; an even step that falls within 15 cm of one is dropped, so no two cuts lie a hair apart.
    const bends = [this.landing / 2, this.landing / 2 + this.ramp].flatMap((d) =>
      [-1, 1].map((sign) => Math.min(1, Math.max(0, 0.5 + (sign * d) / this.arcLength))),
    );
    const near = (u: number) => bends.some((v) => Math.abs(u - v) * this.arcLength < NEAR_CUT_M);
    const sorted = [
      ...Array.from({ length: steps + 1 }, (_, k) => k / steps).filter((u) => u === 0 || u === 1 || !near(u)),
      ...bends,
    ].sort((p, q) => p - q);
    for (const u of sorted)
      if (!this.us.length || (u - this.us.at(-1)!) * this.arcLength > 1e-3) this.us.push(u);
    this.us[this.us.length - 1] = 1;
    for (let j = 0; j < 3; j++) {
      const { pa, pb } = ends[j]!;
      const [ra, rb] = [
        Math.hypot(pa[0] - centre[0], pa[1] - centre[1]),
        Math.hypot(pb[0] - centre[0], pb[1] - centre[1]),
      ];
      const { ta, delta } = angles[j]!;
      this.arcs.push(
        this.us.map((u, k): Pt => {
          if (k === 0) return pa;
          if (k === this.us.length - 1) return pb;
          const th = ta + delta * u;
          // Between two sidewalks of different widths the back edge runs from one radius to the other, but never to the
          // road's side of either street's straight back edge: a bulge there would leave a bare gap in the lawn beside it.
          // The bound is measured from the true back line, not from the slanted end of the cut.
          const [toA, toB] = [wrap(th - angles[0]!.ta), wrap(th - angles[0]!.ta - angles[0]!.delta)];
          const bound = (q: number, off: number) =>
            Math.cos(q) > 0.05 ? off / Math.cos(q) : Number.POSITIVE_INFINITY;
          const r = Math.min(
            ra + (rb - ra) * u,
            bound(toA, this.radius - (oa[j]! - oa[0]!)),
            bound(toB, this.radius - (ob[j]! - ob[0]!)),
          );
          return [centre[0] + Math.cos(th) * r, centre[1] + Math.sin(th) * r];
        }),
      );
    }
    const away = (s: CornerSide): Pt => {
      const n = lerp(s.way.normals[s.segment]!, s.way.normals[s.segment + 1]!, s.t);
      const len = Math.hypot(n[0], n[1]) || 1;
      return [(n[0] / len) * s.side, (n[1] / len) * s.side];
    };
    const [na, nb] = [away(a), away(b)];
    const under = (p: Pt, ...ns: Pt[]): Pt => [
      p[0] - ns.reduce((t, n) => t + n[0], 0) * UNDER_M,
      p[1] - ns.reduce((t, n) => t + n[1], 0) * UNDER_M,
    ];
    const [x2, ta2, tb2] = [under(x, na, nb), under(this.arcs[0]![0]!, na), under(this.arcs[0]!.at(-1)!, nb)];
    this.fan = [x2, ta2, ...this.arcs[0]!, tb2];
    this.outline = [x2, ta2, ...this.arcs[2]!, tb2];
    this.parts = convexParts(this.outline);
    const strips = [...a.way.footprintOf(a.segment), ...b.way.footprintOf(b.segment)];
    this.holes = strips.reduce(
      (pieces, strip) => pieces.flatMap((part) => subtractConvex(part, strip).outside),
      this.parts,
    );
    const all = this.outline;
    this.lo = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))];
    this.hi = [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  }

  /** How far the curb stands above its lip at the fraction `u` along the arc: 0 at the lip, 1 at full height. */
  rise(u: number): number {
    const d = Math.abs(u - 0.5) * this.arcLength;
    if (d <= this.landing / 2 + 1e-9) return 0;
    if (d >= this.landing / 2 + this.ramp - 1e-9) return 1;
    return (d - this.landing / 2) / this.ramp;
  }

  /** How far along the arc, 0 to 1, a point is by its angle round the centre (beyond the ends, the end it lies past). */
  fraction(p: Pt): number {
    const th = Math.atan2(p[1] - this.centre[1], p[0] - this.centre[0]);
    return Math.min(1, Math.max(0, (this.spin * wrap(th - this.angle0)) / this.sweep));
  }

  /** Whether the corner shapes the land anywhere in the square `min` to `max`: its footprint, or its blend, reaches it. Tested against the footprint's convex parts, not its box, so the land beside the round stays coarse. */
  touches(min: Pt, max: Pt): boolean {
    if (max[0] < this.lo[0] - WAY_BLEND_M || min[0] > this.hi[0] + WAY_BLEND_M) return false;
    if (max[1] < this.lo[1] - WAY_BLEND_M || min[1] > this.hi[1] + WAY_BLEND_M) return false;
    const [e0, n0, e1, n1] = [
      min[0] - WAY_BLEND_M,
      min[1] - WAY_BLEND_M,
      max[0] + WAY_BLEND_M,
      max[1] + WAY_BLEND_M,
    ];
    return this.parts.some((part) => {
      // Separating axes of two convex shapes: the square's two, and each edge of the part.
      if (part.every((p) => p[0] < e0) || part.every((p) => p[0] > e1)) return false;
      if (part.every((p) => p[1] < n0) || part.every((p) => p[1] > n1)) return false;
      const box: Pt[] = [
        [e0, n0],
        [e1, n0],
        [e1, n1],
        [e0, n1],
      ];
      for (let k = 0; k < part.length; k++) {
        const [a, b] = [part[k]!, part[(k + 1) % part.length]!];
        const axis: Pt = [-(b[1] - a[1]), b[0] - a[0]];
        const [lo, hi] = [
          Math.min(...part.map((p) => dot(p, axis))),
          Math.max(...part.map((p) => dot(p, axis))),
        ];
        const on = box.map((p) => dot(p, axis));
        if (Math.max(...on) < lo - 1e-9 || Math.min(...on) > hi + 1e-9) return false;
      }
      return true;
    });
  }

  /** The height of the road under a point at the fraction `u` along the arc: both streets' surfaces there, blended from one to the other. */
  heightAt(p: Pt, u: number): number {
    const [ha, hb] = [
      this.a.way.surfaceNear(this.a.segment, p[0], p[1]),
      this.b.way.surfaceNear(this.b.segment, p[0], p[1]),
    ];
    return ha + (hb - ha) * u;
  }

  /** The height of the road under a point, with `u` read from its angle round the centre. */
  surfaceAt(p: Pt): number {
    return this.heightAt(p, this.fraction(p));
  }

  /** How far up to the sidewalk's level the land is at a point: 0 on the road side of the curb's arc, 1 past its outer edge. */
  private up(p: Pt): number {
    const r = Math.hypot(p[0] - this.centre[0], p[1] - this.centre[1]);
    return Math.min(1, Math.max(0, (this.radius - r) / CURB_W_M));
  }

  /** The land's height under (or at the edge of) the corner at a point: a little under the road, or under the sidewalk's top. */
  private landAt(p: Pt): number {
    const h = this.surfaceAt(p);
    return h - WAY_SINK_M + this.up(p) * (this.curbM + DECK_LIFT_M + WAY_SINK_M - WALK_SINK_M);
  }

  /** How strongly the ground gives way at a point (1 under the corner, falling to 0 over the blend), its height and what stands on it. */
  sample(e: number, n: number): { w: number; target: number; top?: number } | null {
    if (e < this.lo[0] - WAY_BLEND_M || e > this.hi[0] + WAY_BLEND_M) return null;
    if (n < this.lo[1] - WAY_BLEND_M || n > this.hi[1] + WAY_BLEND_M) return null;
    const p: Pt = [e, n];
    if (insideSimple(this.outline, e, n)) {
      const h = this.surfaceAt(p);
      const top = h + this.up(p) * this.curbM + DECK_LIFT_M;
      return { w: 1, target: this.landAt(p), top };
    }
    let best = Number.POSITIVE_INFINITY;
    let at: Pt = p;
    for (let k = 0; k < this.outline.length; k++) {
      const [u, v] = [this.outline[k]!, this.outline[(k + 1) % this.outline.length]!];
      const d = segDistance(p, u, v);
      if (d < best) [best, at] = [d, nearestOn(p, u, v)];
    }
    if (best >= WAY_BLEND_M) return null;
    return { w: 1 - best / WAY_BLEND_M, target: this.landAt(at) };
  }
}

/** A segment of a way, for finding the corners. */
interface Seg {
  key: string;
  /** Whether the way has a sidewalk on either side (only those make corners; every road keeps the others' rounds off it). */
  walk: boolean;
  way: Way;
  i: number;
  lo: Pt;
  hi: Pt;
}

/** The first place the segment `a` to `b` enters one of the convex rings, as a fraction of its length, or null. */
function firstEntry(a: Pt, b: Pt, rings: readonly (readonly Pt[])[]): number | null {
  let first: number | null = null;
  for (const ring of rings) {
    if (ring.length < 3) continue;
    let area = 0;
    for (let k = 0; k < ring.length; k++) area += cross(ring[k]!, ring[(k + 1) % ring.length]!);
    const sign = area < 0 ? -1 : 1;
    let [lo, hi] = [0, 1];
    for (let k = 0; k < ring.length && lo < hi; k++) {
      const [u, v] = [ring[k]!, ring[(k + 1) % ring.length]!];
      const edge = sub(v, u);
      const c0 = sign * cross(edge, sub(a, u));
      const c1 = sign * cross(edge, sub(b, a));
      if (Math.abs(c1) < 1e-12) {
        if (c0 < 0) hi = lo;
      } else if (c1 > 0) lo = Math.max(lo, -c0 / c1);
      else hi = Math.min(hi, -c0 / c1);
    }
    if (hi - lo > 1e-9 && (first === null || lo < first)) first = lo;
  }
  return first;
}

export interface CornerOptions {
  /** Two roads whose surfaces differ by more than this where they meet are an overpass: no corner. */
  overpass_m: number;
  /** Whether two ways are pieces of one street, which have no corner between them. */
  sameStreet(a: string, b: string): boolean;
  /** The curb's radius, metres. */
  radius_m?: number;
  /** Driveway outlines: a round never takes the curb a driveway drops across. */
  driveways?: readonly (readonly Pt[])[];
  /**
   * The side of the squares a street is built in, metres. A square draws only the streets whose line lies in it, so a round
   * is made only where both its streets, from where they cross to where the round begins, lie in one square: else it is left square.
   */
  lattice_m?: number;
  /**
   * Corners found earlier on the whole roads, where these are the same roads cut at a square's edge: only those corners
   * are made, each with its radius, so the ground (cut for the whole roads) and the drawing (of the cut ones) agree.
   */
  wholeRoadCorners?: readonly Corner[];
  /**
   * Called once for each place two sidewalks meet, at the end, with what came of it (`CornerReport`). Off by default, and
   * nothing is worked out for it when it is.
   */
  report?: (report: CornerReport) => void;
}

/** Why a place where two sidewalks meet has no round: the one reason, the first that stopped the smallest round tried. */
export type CornerReason =
  /** The streets meet at a slant under 30 degrees (sine under `MIN_SINE`), or their edges lead into the block at under 0.2 radian to each other. */
  | "slant"
  /** The two roads' surfaces differ by more than `overpass_m` where they meet. */
  | "overpass"
  /** A crossing road's edge never cuts a street's curb and sidewalk (no mouth). */
  | "no-mouth"
  /** Another road is so near the junction that the round would need to be smaller than its sidewalk. */
  | "no-room"
  /** A street's segment ends before the round does (a piece cut short, or a bend so near that the next segment would carry it). */
  | "segment-end"
  /** The street bends soon after the junction, so the cut across its strip is slanted. */
  | "bend"
  /** The two streets, or the round, lie in different squares of the lattice. */
  | "lattice"
  /** The round's footprint or the curb it takes lies on another road. */
  | "other-road"
  /** The sidewalk the round takes away would not be covered again. */
  | "uncovered"
  /** A driveway lies on the round or on the curb it takes. */
  | "driveway"
  /** Corners found on the whole roads hold none here. */
  | "not-on-whole-roads";

/** What `CornerOptions.report` is given for each place two sidewalks meet: its round (radius, metres) or the one reason it has none. */
export interface CornerReport {
  a: string;
  b: string;
  sideA: 1 | -1;
  sideB: 1 | -1;
  x: Pt;
  /** The angle the two streets' edges make, degrees, 0 to 90 (the sharper of the two the lines make). */
  angle_deg: number;
  radius: number | null;
  reason: CornerReason | null;
}

/** A way's sidewalk width on a side (0 where there is none). */
const walkWidth = (way: Way, side: 1 | -1) =>
  Math.max(0, (side > 0 ? way.left : way.right) - way.half - CURB_W_M);

/**
 * Finds the corners of a town's ways and gives each way the ones it is part of. A corner lies where the edge of one
 * street's road crosses the edge of another's (a T, a cross, a slanted junction), with a sidewalk beside both. Streets
 * that meet at less than 30 degrees, pieces of one street, bridges and overpasses keep the square corner they have.
 */
export function findCorners(ways: ReadonlyMap<string, Way>, options: CornerOptions): Corner[] {
  const steps = findCornersSteps(ways, options, Number.POSITIVE_INFINITY);
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value;
}

/** `findCorners` as a generator: it yields the number of segments it has looked at after each `batch` of them, so the page gets a turn between. */
export function* findCornersSteps(
  ways: ReadonlyMap<string, Way>,
  options: CornerOptions,
  batch = 8,
): Generator<number, Corner[]> {
  const radius0 = options.radius_m ?? CORNER_RADIUS_M;
  // Every road is indexed: a lane or service road with no sidewalk still keeps a round off its surface.
  const index = new Buckets<Seg>();
  const roads = new Map<Way, Pt[][]>();
  const rings = (w: Way) => {
    let r = roads.get(w);
    if (!r) roads.set(w, (r = w.footprint(true)));
    return r;
  };
  const segs: Seg[] = [];
  for (const [key, way] of ways) {
    if (way.straight || way.line.length < 2) continue;
    const walk = way.left > way.half + CURB_W_M || way.right > way.half + CURB_W_M;
    for (let i = 0; i + 1 < way.line.length; i++) {
      const [p, q] = [way.line[i]!, way.line[i + 1]!];
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < MIN_SEGMENT_M) continue;
      const pad = Math.max(way.left, way.right);
      const seg: Seg = {
        key,
        walk,
        way,
        i,
        lo: [Math.min(p[0], q[0]) - pad, Math.min(p[1], q[1]) - pad],
        hi: [Math.max(p[0], q[0]) + pad, Math.max(p[1], q[1]) + pad],
      };
      if (walk) segs.push(seg);
      index.add(seg, seg.lo, seg.hi);
    }
  }
  const out: Corner[] = [];
  const seen = (ka: string, kb: string, sa: number, sb: number, x: Pt) =>
    out.some(
      (c) =>
        c.a.key === ka &&
        c.b.key === kb &&
        c.a.side === sa &&
        c.b.side === sb &&
        Math.hypot(c.x[0] - x[0], c.x[1] - x[1]) < 0.25,
    );
  // Reports, when asked for: a place is met once for each pair of segments it lies on, and is reported once, as made if any was.
  const places: CornerReport[] = [];
  const note = options.report
    ? (r: CornerReport) => {
        const same = places.findIndex(
          (p) =>
            p.a === r.a &&
            p.b === r.b &&
            p.sideA === r.sideA &&
            p.sideB === r.sideB &&
            Math.hypot(p.x[0] - r.x[0], p.x[1] - r.x[1]) < 0.25,
        );
        if (same < 0) places.push(r);
        else if (r.radius !== null && places[same]!.radius === null) places[same] = r;
      }
    : undefined;
  let looked = 0;
  for (const sa of segs) {
    if (++looked % batch === 0) yield batch;
    for (const sb of index.within(sa.lo, sa.hi)) {
      if (
        !sb.walk ||
        sb.key <= sa.key ||
        sb.lo[0] > sa.hi[0] ||
        sb.hi[0] < sa.lo[0] ||
        sb.lo[1] > sa.hi[1] ||
        sb.hi[1] < sa.lo[1]
      )
        continue;
      if (options.sameStreet(sa.key, sb.key)) continue;
      for (const sideA of [1, -1] as const)
        for (const sideB of [1, -1] as const) {
          const c = cornerOf(sa, sb, sideA, sideB, radius0, options, rings, index, note);
          if (c && !seen(c.a.key, c.b.key, c.a.side, c.b.side, c.x)) out.push(c);
        }
    }
  }
  const all = new Map<Way, Corner[]>();
  const holds = new Map<Way, Corner[]>();
  for (const c of out) {
    for (const s of [c.a, c.b]) all.set(s.way, [...(all.get(s.way) ?? []), c]);
    holds.set(c.a.way, [...(holds.get(c.a.way) ?? []), c]);
  }
  for (const way of new Set(ways.values())) way.setCorners(all.get(way) ?? [], holds.get(way) ?? []);
  for (const r of places) options.report!(r);
  return out;
}

/** The road a key names: the feature's id without the number of its piece. */
const roadOf = (key: string) => key.split("#")[0]!;

/** Whether two simple rings overlap anywhere (an edge crosses an edge, or one holds a point of the other). */
function ringsOverlap(a: readonly Pt[], b: readonly Pt[]): boolean {
  const [ra, rb] = [ringCcw(a as Pt[]), ringCcw(b as Pt[])];
  if (ra.some((p) => insideSimple(rb, p[0], p[1])) || rb.some((p) => insideSimple(ra, p[0], p[1])))
    return true;
  for (let i = 0; i < ra.length; i++)
    for (let j = 0; j < rb.length; j++) {
      const [p, q, u, v] = [ra[i]!, ra[(i + 1) % ra.length]!, rb[j]!, rb[(j + 1) % rb.length]!];
      const [d1, d2] = [cross(sub(q, p), sub(u, p)), cross(sub(q, p), sub(v, p))];
      const [d3, d4] = [cross(sub(v, u), sub(p, u)), cross(sub(v, u), sub(q, u))];
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    }
  return false;
}

/** How far a street's cut across its strip, at a fraction of a segment, lies from square to the segment's edge (the sine of the angle). */
function slant(s: Seg, t: number, edgeDir: Pt): number {
  const n = lerp(s.way.normals[s.i]!, s.way.normals[s.i + 1]!, t);
  const len = Math.hypot(n[0], n[1]) || 1;
  return Math.abs(dot([n[0] / len, n[1] / len], edgeDir));
}

/** The corner where segment `sa`'s edge on `sideA` meets segment `sb`'s edge on `sideB`, or null where there is none. */
function cornerOf(
  sa: Seg,
  sb: Seg,
  sideA: 1 | -1,
  sideB: 1 | -1,
  radius0: number,
  options: CornerOptions,
  rings: (w: Way) => Pt[][],
  index: Buckets<Seg>,
  note?: (report: CornerReport) => void,
): Corner | null {
  const [wa, wb] = [walkWidth(sa.way, sideA), walkWidth(sb.way, sideB)];
  if (wa <= 0.01 || wb <= 0.01) return null;
  const edge = (s: Seg, side: number, off = s.way.half): [Pt, Pt] => [
    offsetPoint(s.way, s.i, 0, side * off),
    offsetPoint(s.way, s.i, 1, side * off),
  ];
  const [[e0, e1], [f0, f1]] = [edge(sa, sideA), edge(sb, sideB)];
  const [ta, tb] = [meet(e0, e1, f0, f1), meet(f0, f1, e0, e1)];
  if (ta === null || tb === null || ta < -1e-6 || ta > 1 + 1e-6 || tb < -1e-6 || tb > 1 + 1e-6) return null;
  const [lenA, lenB] = [Math.hypot(...sub(e1, e0)), Math.hypot(...sub(f1, f0))];
  const [ua, ub]: [Pt, Pt] = [
    [(e1[0] - e0[0]) / lenA, (e1[1] - e0[1]) / lenA],
    [(f1[0] - f0[0]) / lenB, (f1[1] - f0[1]) / lenB],
  ];
  const x = lerp(e0, e1, ta);
  const said = (radius: number | null, reason: CornerReason | null) =>
    note?.({
      a: sa.key,
      b: sb.key,
      sideA,
      sideB,
      x,
      angle_deg: (Math.acos(Math.min(1, Math.abs(dot(ua, ub)))) * 180) / Math.PI,
      radius,
      reason,
    });
  const fail = (reason: CornerReason): null => {
    said(null, reason);
    return null;
  };
  if (Math.abs(cross(ua, ub)) < MIN_SINE) return fail("slant");
  // Corners found earlier on the whole roads are the only ones made, each with the radius it was given there.
  let forced: number | undefined;
  if (options.wholeRoadCorners) {
    const same = options.wholeRoadCorners.find(
      (c) =>
        roadOf(c.a.key) === roadOf(sa.key) &&
        roadOf(c.b.key) === roadOf(sb.key) &&
        c.a.side === sideA &&
        c.b.side === sideB &&
        Math.hypot(c.x[0] - x[0], c.x[1] - x[1]) < 0.25,
    );
    if (!same) return fail("not-on-whole-roads");
    forced = same.radius;
  }
  // The direction of each edge that leads into the block: away from the other street's road.
  const [awayA, awayB]: [Pt, Pt] = [
    [-ua[1] * sideA, ua[0] * sideA],
    [-ub[1] * sideB, ub[0] * sideB],
  ];
  const [signA, signB] = [dot(ua, awayB) > 0 ? 1 : -1, dot(ub, awayA) > 0 ? 1 : -1];
  const [da, db]: [Pt, Pt] = [
    [ua[0] * signA, ua[1] * signA],
    [ub[0] * signB, ub[1] * signB],
  ];
  const phi = Math.acos(Math.min(1, Math.max(-1, dot(da, db))));
  if (phi < 0.2 || phi > Math.PI - 0.2) return fail("slant");
  // Two roads that lie at different heights where they meet are an overpass.
  const [ha, hb] = [
    sa.way.surface(sa.way.along(sa.i, ta), sideA * sa.way.half),
    sb.way.surface(sb.way.along(sb.i, tb), sideB * sb.way.half),
  ];
  if (Math.abs(ha - hb) > options.overpass_m) return fail("overpass");
  const dirA = dot(da, ua) > 0;
  const dirB = dot(db, ub) > 0;
  const half = Math.tan(phi / 2);
  // Room for the round along each edge: to the segment's end, and half the way to the next road that crosses it.
  const room = (s: Seg, from: Pt, d: Pt, end: number, other: Seg) => {
    let limit = end;
    const far: Pt = [from[0] + d[0] * radius0 * 4, from[1] + d[1] * radius0 * 4];
    for (const o of index.within(
      [Math.min(from[0], far[0]), Math.min(from[1], far[1])],
      [Math.max(from[0], far[0]), Math.max(from[1], far[1])],
    )) {
      if (o.way === s.way || o.way === other.way || options.sameStreet(o.key, s.key)) continue;
      const hit = firstEntry(from, far, rings(o.way));
      if (hit !== null) limit = Math.min(limit, (hit * radius0 * 4) / 2);
    }
    return limit;
  };
  const limA = forced === undefined ? room(sa, x, da, dirA ? (1 - ta) * lenA : ta * lenA, sb) : Infinity;
  const limB = forced === undefined ? room(sb, x, db, dirB ? (1 - tb) * lenB : tb * lenB, sa) : Infinity;
  const smallest = CURB_W_M + Math.max(wa, wb) + MIN_INNER_M;
  // Where the crossing road's (inset) edge cuts each street's curb and sidewalk: the mouth's own end, which the corner carries on from.
  const mouth = (
    s: Seg,
    side: number,
    w: number,
    o: Seg,
    oside: number,
  ): { near: number; far: number } | null => {
    const g = edge(o, oside, o.way.half - ROAD_INSET_M);
    const [n, f] = [edge(s, side), edge(s, side, s.way.half + CURB_W_M + w)];
    const [tn, tf] = [meet(n[0], n[1], g[0], g[1]), meet(f[0], f[1], g[0], g[1])];
    return tn === null || tf === null ? null : { near: tn, far: tf };
  };
  const [ma, mb] = [mouth(sa, sideA, wa, sb, sideB), mouth(sb, sideB, wb, sa, sideA)];
  if (!ma || !mb) return fail("no-mouth");
  // The round, at a radius: the reason where it does not fit, or would stand where it must not.
  const make = (radius: number): Corner | CornerReason => {
    const length = radius / half;
    const centre: Pt = [x[0] + da[0] * length + awayA[0] * radius, x[1] + da[1] * length + awayA[1] * radius];
    const cutA = ta + ((dirA ? 1 : -1) * length) / lenA;
    const cutB = tb + ((dirB ? 1 : -1) * length) / lenB;
    if (cutA < 0 || cutA > 1 || cutB < 0 || cutB > 1) return "segment-end";
    // Where a street bends soon after the junction, the cut across its strip is not square to the edge: the round stays clear of it.
    if (slant(sa, cutA, ua) * (CURB_W_M + wa) > SLANT_M || slant(sb, cutB, ub) * (CURB_W_M + wb) > SLANT_M)
      return "bend";
    const corner = new Corner(
      { key: sa.key, way: sa.way, segment: sa.i, side: sideA, width: wa, t: cutA, ...ma },
      { key: sb.key, way: sb.way, segment: sb.i, side: sideB, width: wb, t: cutB, ...mb },
      x,
      centre,
      radius,
    );
    // A square draws the corner only if both its streets, from where they cross to where the round begins, lie in it.
    if (options.lattice_m) {
      const size = options.lattice_m;
      const anchors = [
        ...[ta, corner.a.near, corner.a.t].map((t) => lerp(sa.way.line[sa.i]!, sa.way.line[sa.i + 1]!, t)),
        ...[tb, corner.b.near, corner.b.t].map((t) => lerp(sb.way.line[sb.i]!, sb.way.line[sb.i + 1]!, t)),
      ];
      const cell = (p: Pt) => `${Math.floor(p[0] / size)},${Math.floor(p[1] / size)}`;
      if (anchors.some((p) => cell(p) !== cell(anchors[0]!))) return "lattice";
    }
    if (forced !== undefined) return corner;
    // The round's footprint and the strips it leaves (the mouths, on each street) stay off every road but its own two.
    const stretch = (s: CornerSide): Pt[] => {
      const [t0, t1] = [Math.min(s.near, s.t), Math.max(s.near, s.t)];
      const w = s.way;
      return [
        offsetPoint(w, s.segment, t0, s.side * w.half),
        offsetPoint(w, s.segment, t1, s.side * w.half),
        offsetPoint(w, s.segment, t1, s.side * (w.half + CURB_W_M + s.width)),
        offsetPoint(w, s.segment, t0, s.side * (w.half + CURB_W_M + s.width)),
      ];
    };
    for (const o of index.within(corner.lo, corner.hi)) {
      if (
        o.way === sa.way ||
        o.way === sb.way ||
        options.sameStreet(o.key, sa.key) ||
        options.sameStreet(o.key, sb.key)
      )
        continue;
      for (const part of corner.parts)
        for (const ring of rings(o.way)) {
          const inside = subtractConvex(part, ring).inside;
          if (inside && polygonArea(inside) > OVERLAP_M2) return "other-road";
        }
    }
    // The sidewalk the round takes away, on each street, is covered by the round, the two roads or nothing: where it
    // is not, the ground stays open under a strip no surface is drawn on, so the round is left out.
    const taken = (s: CornerSide): Pt[] => {
      const w = s.way;
      const [inner, outer] = [s.side * w.half, s.side * (w.half + CURB_W_M + s.width)];
      return [
        offsetPoint(w, s.segment, s.near, inner),
        offsetPoint(w, s.segment, s.t, inner),
        offsetPoint(w, s.segment, s.t, outer),
        offsetPoint(w, s.segment, s.far, outer),
      ];
    };
    // The sidewalk each street keeps beyond its cut is drawn too, and lies under the other's strip in a wide-angled block.
    const kept = (s: CornerSide): Pt[] => {
      const w = s.way;
      const end = s.t > s.near ? 1 : 0;
      const [inner, outer] = [s.side * (w.half - ROAD_INSET_M), s.side * (w.half + CURB_W_M + s.width)];
      return [
        offsetPoint(w, s.segment, s.t, inner),
        offsetPoint(w, s.segment, end, inner),
        offsetPoint(w, s.segment, end, outer),
        offsetPoint(w, s.segment, s.t, outer),
      ];
    };
    const covers = [...corner.parts, ...rings(sa.way), ...rings(sb.way), kept(corner.a), kept(corner.b)];
    for (const s of [corner.a, corner.b]) {
      let left: Pt[][] = [taken(s)];
      for (const cover of covers) left = left.flatMap((piece) => subtractConvex(piece, cover).outside);
      if (left.reduce((sum, piece) => sum + polygonArea(piece), 0) > UNCOVERED_M2) return "uncovered";
    }
    for (const drive of options.driveways ?? [])
      if (
        ringsOverlap(drive, corner.outline) ||
        ringsOverlap(drive, stretch(corner.a)) ||
        ringsOverlap(drive, stretch(corner.b))
      )
        return "driveway";
    return corner;
  };
  const done = (made: Corner | CornerReason): Corner | null => {
    if (typeof made === "string") return fail(made);
    said(made.radius, null);
    return made;
  };
  if (forced !== undefined) return done(make(forced));
  // The most the round can be, then smaller until it keeps clear; the reason given is the smallest round's.
  // No round was tried: the segments end, or another road stands, too near the junction for one as big as the sidewalk.
  const ends = Math.min(dirA ? (1 - ta) * lenA : ta * lenA, dirB ? (1 - tb) * lenB : tb * lenB) * half;
  let made: Corner | CornerReason = ends < smallest ? "segment-end" : "no-room";
  for (let radius = Math.min(radius0, Math.min(limA, limB) * half); radius >= smallest; radius *= SHRINK) {
    made = make(radius);
    if (typeof made !== "string") break;
  }
  return done(made);
}
