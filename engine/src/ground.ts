// The ground: one height function, lowered by local cuts. See docs/ground.md.
// Pure geometry, no three.js: the viewer turns the arrays into meshes.
import { insideSimple, ringCcw, triangulate, triangulateWithHoles } from "./driveway";
import { Buckets } from "./spatial";
import type { Way } from "./way";

export type Pt = readonly [number, number];

/**
 * The land round a finished house model: the ground is the model's own ground line `h` under its hull, and blends
 * back to the scan over `blend_m` beyond it, so the model's walls, drive and walks are not buried or left standing in air.
 */
export interface Lot {
  /** Convex outline of what the model covers, metres east/north. */
  polygon: readonly Pt[];
  /** The height the model stands at. */
  h: number;
  blend_m?: number;
}

/** How far a lot's ground line blends back to the scan, metres. */
export const LOT_BLEND_M = 3;

/**
 * A level body of water: the ground gives way to it as to a road. Inside the outline the ground is left open (the
 * water is drawn there), and at the shore it is set just below the water and blended back to the scan.
 */
export interface Water {
  /** The outline, metres east/north. */
  polygon: readonly Pt[];
  /** The water's surface (before its own small lift), metres. */
  level: number;
  /** Islands: outlines inside the polygon where the ground stays as the scan has it. */
  holes?: readonly (readonly Pt[])[];
}

/** The ground at a shore lies this far below the water, metres. */
export const WATER_SINK_M = 0.05;
/** The ground beside a pond is blended back to the scan over this distance, metres. */
export const WATER_BLEND_M = 1.5;

/**
 * Paving that is part of the ground: a driveway, walk or patio laid on land. The ground's own triangles are split along
 * its outline, the part inside is drawn as paving and the part outside as grass, both from the same points, so neither
 * can lie above the other at any distance.
 */
export interface Paving {
  /** The outline, metres east/north, either winding. It may bend (a curved walk). */
  polygon: readonly Pt[];
  /** Which paving wins where outlines overlap: the lower rank (driveway 0, walk 1, patio 2), then the earlier one. */
  rank: number;
  /** Which material draws it (an index the caller chooses). */
  group: number;
  /** What the caller calls it: `pavingAt` gives it back, so a tap names the paving. */
  tag: number;
  /** Drawn whole at every distance, never simplified or left to the grass (a far road, narrow and long). */
  keep?: boolean;
}

/**
 * An outline as few convex parts as a greedy merge finds: its triangles, joined along a shared edge while the two make a
 * convex polygon. Fewer parts cut the ground into fewer pieces.
 */
export function convexParts(outline: readonly Pt[]): Pt[][] {
  const ring = ringCcw(outline);
  const parts: number[][] = triangulate(ring).map((t) => [...t]);
  const convex = (idx: readonly number[]) =>
    idx.every(
      (_, k) =>
        cross(ring[idx[k]!]!, ring[idx[(k + 1) % idx.length]!]!, ring[idx[(k + 2) % idx.length]!]!) >= -1e-9,
    );
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < parts.length && !merged; i++)
      for (let j = i + 1; j < parts.length && !merged; j++) {
        const [p, q] = [parts[i]!, parts[j]!];
        for (let pi = 0; pi < p.length && !merged; pi++) {
          const [a, b] = [p[pi]!, p[(pi + 1) % p.length]!];
          const qi = q.findIndex((v, k) => v === b && q[(k + 1) % q.length] === a);
          if (qi < 0) continue;
          const rot = (list: number[], from: number) => list.map((_, k) => list[(from + k) % list.length]!);
          // P from b round to a, then Q's own vertices between a and b.
          const joined = [...rot(p, pi + 1), ...rot(q, qi + 2).slice(0, q.length - 2)];
          if (!convex(joined)) continue;
          parts[i] = joined;
          parts.splice(j, 1);
          merged = true;
        }
      }
  }
  return parts.map((idx) => idx.map((k) => ring[k]!));
}

type PavingItem = Paving & {
  ring: Pt[];
  lo: Pt;
  hi: Pt;
  /** Where it stands in `pavings` (lowest rank first). */
  order: number;
  /** Its convex parts by simplification (metres), made when first drawn at that level; `null` is "too small to draw". */
  levels: Map<number, Pt[][] | null>;
};

/** A paving whose box is under this many times the simplification is a few pixels across: it joins the grass. */
const DROP_BOX_FACTOR = 6;

/**
 * A closed ring with the corners dropped that move it less than `tol` from the line between the corners kept
 * (Douglas-Peucker from the first corner and the corner farthest from it).
 */
export function simplifyRing(ring: readonly Pt[], tol: number): Pt[] {
  if (tol <= 0 || ring.length <= 3) return [...ring];
  let far = 0;
  for (let i = 1; i < ring.length; i++)
    if (
      Math.hypot(ring[i]![0] - ring[0]![0], ring[i]![1] - ring[0]![1]) >
      Math.hypot(ring[far]![0] - ring[0]![0], ring[far]![1] - ring[0]![1])
    )
      far = i;
  const keep = new Set<number>([0, far]);
  const run = (from: number, to: number) => {
    // `from` and `to` are indices into the ring; `to` may wrap past the end.
    const n = ring.length;
    const [a, b] = [ring[from % n]!, ring[to % n]!];
    let worst = -1;
    let at = -1;
    for (let k = from + 1; k < to; k++) {
      const d = segDistance(ring[k % n]!, a, b);
      if (d > worst) [worst, at] = [d, k];
    }
    if (worst > tol) {
      keep.add(at % n);
      run(from, at);
      run(at, to);
    }
  };
  run(0, far);
  run(far, ring.length);
  return ring.filter((_, i) => keep.has(i));
}

/** Whether a closed ring is simple (does not cross or touch itself): no two sides that are not neighbours meet. */
export function isSimpleRing(ring: readonly Pt[]): boolean {
  const n = ring.length;
  const side = (o: Pt, a: Pt, b: Pt) => Math.sign(cross(o, a, b));
  for (let i = 0; i < n; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % n]!];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = [ring[j]!, ring[(j + 1) % n]!];
      const [s1, s2, s3, s4] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      if (s1 === 0 && s2 === 0) {
        // On one line: they meet only where their spans overlap.
        const k = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
        if (
          Math.max(Math.min(a[k], b[k]), Math.min(c[k], d[k])) <=
          Math.min(Math.max(a[k], b[k]), Math.max(c[k], d[k]))
        )
          return false;
      } else if (s1 * s2 <= 0 && s3 * s4 <= 0) return false;
    }
  }
  return true;
}

/** The paving of a point: its tag and the material it is drawn in. */
export interface PavingHit {
  tag: number;
  group: number;
}

export interface Cut {
  /** Convex outline, metres east/north, either winding. */
  polygon: readonly Pt[];
  /** Street end of the axis: the floor meets the base here. */
  from: Pt;
  /** House end of the axis: the floor sits at `sill_m` from the base here. */
  to: Pt;
  /** Floor height at `to` relative to the base there (negative is down). */
  sill_m: number;
  /** Something else draws this cut's floor and walls: the ground only opens, and the walker still goes down it. */
  lined?: boolean;
}

export interface Wall {
  a: Pt;
  b: Pt;
  /** Depth of the cut below the base at each end, metres. */
  depth_a: number;
  depth_b: number;
}

export interface GroundMesh {
  /** The base ground outside every cut: flat triangle lists, [e, h, -n] per vertex (the town
   * frame: x east, y up, z south), every triangle facing up. */
  ground: number[];
  /** The floors of the cuts. */
  floor: number[];
  /** The retaining walls of the cuts. */
  walls: number[];
  /** The paving, by material group: the ground's own triangles inside each outline. */
  paving: Record<number, number[]>;
}

export const WALL_MIN_M = 0.15;
export const WALL_COLLIDE_M = 0.5;

export type Base = (e: number, n: number) => number;
const flat: Base = () => 0;

const pt = (p: readonly Pt[], i: number): Pt => p[((i % p.length) + p.length) % p.length] as Pt;

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

export function polygonArea(p: readonly Pt[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = pt(p, i);
    const b = pt(p, i + 1);
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

/** Drops a closing vertex and consecutive repeats, and winds the ring counter-clockwise. */
function ccw(p: readonly Pt[]): Pt[] {
  const q: Pt[] = [];
  for (const v of p) {
    const last = q[q.length - 1];
    if (!last || last[0] !== v[0] || last[1] !== v[1]) q.push(v);
  }
  while (q.length > 1 && q[0]![0] === q[q.length - 1]![0] && q[0]![1] === q[q.length - 1]![1]) q.pop();
  let s = 0;
  for (let i = 0; i < q.length; i++) s += cross([0, 0], pt(q, i), pt(q, i + 1));
  return s < 0 ? q.reverse() : q;
}

export function insidePolygon(p: readonly Pt[], e: number, n: number): boolean {
  const q = ccw(p);
  if (q.length < 3) return false;
  for (let i = 0; i < q.length; i++) if (cross(pt(q, i), pt(q, i + 1), [e, n]) < 0) return false;
  return true;
}

/**
 * Where the edge p->q crosses the line a->b. The same point is computed whichever triangle holds the edge, whichever
 * way it runs, and however far it extends along a grid line, so two pieces that meet there hold the same vertex to the
 * last bit (a crack of one unit in the last place still sparkles on a screen).
 */
function crossing(a: Pt, b: Pt, p: Pt, q: Pt): Pt {
  for (const k of [0, 1] as const) {
    // An edge on a grid line: the line is fixed, the other coordinate comes from the cut's own edge alone.
    if (p[k] === q[k] && b[k] !== a[k]) {
      const o: 0 | 1 = k === 0 ? 1 : 0;
      const r = a[o] + ((b[o] - a[o]) * (p[k] - a[k])) / (b[k] - a[k]);
      return k === 0 ? [p[0], r] : [r, p[1]];
    }
  }
  const [u, v] = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? [p, q] : [q, p];
  const du = cross(a, b, u);
  const dv = cross(a, b, v);
  const t = du / (du - dv);
  return [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
}

/** Keeps the part of a convex polygon on the left of a->b (side = 1) or the right (side = -1). */
function clipHalf(poly: readonly Pt[], a: Pt, b: Pt, side: 1 | -1): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = pt(poly, i);
    const q = pt(poly, i + 1);
    const dp = side * cross(a, b, p);
    const dq = side * cross(a, b, q);
    if (dp >= 0) out.push(p);
    if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) out.push(crossing(a, b, p, q));
  }
  return out;
}

/** A convex polygon cut to a counter-clockwise rectangle. */
function clipToRect(poly: readonly Pt[], rect: readonly Pt[]): Pt[] {
  let f: Pt[] = [...poly];
  for (let i = 0; i < rect.length; i++) f = clipHalf(f, pt(rect, i), pt(rect, i + 1), 1);
  return f;
}

/**
 * Splits a convex polygon into the pieces outside a convex cut and the piece inside. The pieces
 * share their cut lines exactly, so together they cover the polygon once: no gap, no overlap.
 */
export function subtractConvex(
  poly: readonly Pt[],
  cut: readonly Pt[],
): { outside: Pt[][]; inside: Pt[] | null } {
  const c = ccw(cut);
  if (c.length < 3) return { outside: [[...poly]], inside: null };
  // A cut that does not reach the polygon splits nothing: cutting along the cut's lines would add vertices to its edges
  // that a neighbouring piece does not have.
  const reach = clipToRect(poly, c);
  if (reach.length < 3 || polygonArea(reach) <= 1e-9) return { outside: [[...poly]], inside: null };
  const outside: Pt[][] = [];
  let rest: Pt[] = [...poly];
  for (let i = 0; i < c.length && rest.length >= 3; i++) {
    const a = pt(c, i);
    const b = pt(c, i + 1);
    const out = clipHalf(rest, a, b, -1);
    if (out.length >= 3 && polygonArea(out) > 1e-9) outside.push(out);
    rest = clipHalf(rest, a, b, 1);
  }
  const inside = rest.length >= 3 && polygonArea(rest) > 1e-9 ? rest : null;
  return { outside, inside };
}

/** The part of segment a->b inside a convex polygon, as [s0, s1] along it, or null. */
function segInside(poly: readonly Pt[], a: Pt, b: Pt): [number, number] | null {
  const q = ccw(poly);
  if (q.length < 3) return null;
  const eps = 1e-9;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < q.length; i++) {
    const e0 = pt(q, i);
    const e1 = pt(q, i + 1);
    const d = cross(e0, e1, a);
    const dd = cross(e0, e1, b) - d;
    if (Math.abs(dd) < 1e-12) {
      if (d < -eps) return null;
    } else if (dd > 0) lo = Math.max(lo, (-eps - d) / dd);
    else hi = Math.min(hi, (-eps - d) / dd);
  }
  return lo < hi ? [lo, hi] : null;
}

/** Extra nodes along each side of a rectangle: east coordinates for `s` and `n`, north for `e` and `w`. */
export interface SharedSides {
  s?: readonly number[];
  e?: readonly number[];
  n?: readonly number[];
  w?: readonly number[];
}

const SIDE_EPS = 1e-9;

/** Distance from a point to a segment. */
export function segDistance(p: Pt, a: Pt, b: Pt): number {
  const [dx, dn] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dn * dn;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dn) / len2));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dn * t);
}

/**
 * Several things pull the land to their own heights, each with a weight from 0 to 1. Where one holds it fully (1) the
 * land is its height (the lowest of them for `lowest`, else their mean); short of that the targets are mixed by
 * `w / (1 - w)` and applied with the strongest weight, so the land has no step where one weight passes another.
 */
const FULL_EPS = 1e-9;

/** Most heights kept at once, so a long walk does not hold the town's every point. */
const MEMO_MAX = 400_000;

class Mix {
  private num = 0;
  private den = 0;
  private maxW = 0;
  private full = 0;
  private fullSum = 0;
  private fullMin = Number.POSITIVE_INFINITY;
  private lowest = false;

  add(w: number, target: number, lowest: boolean) {
    this.lowest = lowest;
    // On an edge the float noise of a distance must not decide whether a weight is full: within a nanometre it is.
    if (w >= 1 - FULL_EPS) {
      this.full++;
      this.fullSum += target;
      this.fullMin = Math.min(this.fullMin, target);
      return;
    }
    if (w <= 0) return;
    const u = w / (1 - w);
    this.num += u * target;
    this.den += u;
    this.maxW = Math.max(this.maxW, w);
  }

  over(h: number): number {
    if (this.full) return this.lowest ? this.fullMin : this.fullSum / this.full;
    if (!this.den) return h;
    return h + (this.num / this.den - h) * this.maxW;
  }
}

/** Whether a point is inside a ring already wound counter-clockwise (the edges' left side, borders count). */
function insideCcw(q: readonly Pt[], e: number, n: number): boolean {
  for (let i = 0; i < q.length; i++) if (cross(pt(q, i), pt(q, i + 1), [e, n]) < 0) return false;
  return true;
}

const boxOf = (poly: readonly Pt[], pad = 0): { lo: Pt; hi: Pt } => ({
  lo: [Math.min(...poly.map((p) => p[0])) - pad, Math.min(...poly.map((p) => p[1])) - pad],
  hi: [Math.max(...poly.map((p) => p[0])) + pad, Math.max(...poly.map((p) => p[1])) + pad],
});

/** Distance from a point to a ring: 0 inside it (any shape), else to its nearest edge. */
function distanceOutside(ring: readonly Pt[], e: number, n: number): number {
  let inn = false;
  let d = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [pt(ring, i), pt(ring, i + 1)];
    if (a[1] > n !== b[1] > n && e < a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inn = !inn;
    d = Math.min(d, segDistance([e, n], a, b));
  }
  return inn ? 0 : d;
}

export class Ground {
  readonly cuts: Cut[];
  readonly ways: Way[];
  readonly waters: (Water & { ring: Pt[]; lo: Pt; hi: Pt })[];
  readonly lots: readonly (Lot & { ring: Pt[]; lo: Pt; hi: Pt })[];
  private readonly base: Base;
  private collide: Wall[] | null = null;
  private collideCuts = -1;
  private boxes: Buckets<{ lo: Pt; hi: Pt }> | null = null;
  private boxesCuts = -1;
  private readonly holes = new Buckets<{ poly: Pt[]; lo: Pt; hi: Pt }>();
  /** Which ways, lots, ponds and cuts lie near a point: a height looks at those only, however many there are. */
  private readonly wayIndex = new Buckets<Way>();
  /** Bridge decks and roads over roads: left out of `wayIndex` (the ground under them is the scan's), found here for `onWay`. */
  private readonly deckIndex = new Buckets<Way>();
  private readonly lotIndex = new Buckets<Ground["lots"][number]>();
  private readonly waterIndex = new Buckets<Ground["waters"][number]>();
  private cutIndex: Buckets<{ ring: Pt[]; c: Cut }> | null = null;
  private cutIndexCuts = -1;
  /** Heights already worked out, by point. Cleared when it grows large. */
  private readonly landMemo = new Map<string, number>();
  private readonly heightMemo = new Map<string, number>();
  private heightMemoCuts = -1;
  /** What the lookups did: uncached `landHeight` lookups, and the road pieces, lots, ponds and cuts each one looked at. `clips` counts the paving triangles `mesh` cut ground pieces with. */
  readonly work = { lookups: 0, candidates: 0, clips: 0 };
  /** The paving, lowest rank first, each with its outline's convex parts and box. */
  readonly pavings: PavingItem[] = [];
  private readonly pavingIndex = new Buckets<PavingItem>();

  constructor(
    opts: {
      base?: Base;
      cuts?: Cut[];
      ways?: readonly Way[];
      lots?: readonly Lot[];
      waters?: readonly Water[];
      pavings?: readonly Paving[];
    } = {},
  ) {
    this.base = opts.base ?? flat;
    this.cuts = opts.cuts ?? [];
    this.ways = [];
    this.waters = [];
    this.addWays(opts.ways ?? []);
    this.addWaters(opts.waters ?? []);
    this.lots = (opts.lots ?? []).map((l) => {
      const ring = ccw(l.polygon);
      return { ...l, ring, ...boxOf(ring, l.blend_m ?? LOT_BLEND_M) };
    });
    for (const l of this.lots) this.lotIndex.add(l, l.lo, l.hi);
    this.layOut(opts.pavings ?? []);
  }

  /** Takes in ways after the ground is made: what a caller that builds in small steps adds a few at a time, before the first mesh or height is asked for. */
  addWays(ways: readonly Way[]): void {
    for (const w of ways) {
      this.ways.push(w);
      if (!w.straight && w.line.length >= 2) this.wayIndex.add(w, w.lo, w.hi);
      else if (w.line.length >= 2) this.deckIndex.add(w, w.lo, w.hi);
      // The ground is open under every way's strip: the outline is found here, in the step that adds the way, not in the first mesh.
      for (const poly of w.footprint()) this.addHole(poly);
    }
  }

  /** Takes in ways that only answer `onWay`: they shape nothing (a town with no heights is flat, and draws as it does). */
  addWayStrips(ways: readonly Way[]): void {
    for (const w of ways) if (w.line.length >= 2) this.deckIndex.add(w, w.lo, w.hi);
  }

  /** Takes in waters after the ground is made, as `addWays` does. */
  addWaters(waters: readonly Water[]): void {
    for (const w of waters) {
      const ring = ringCcw(w.polygon);
      const holes = w.holes?.map((h) => ringCcw(h)).filter((h) => h.length >= 3);
      const item = { ...w, ring, holes, ...boxOf(ring, WATER_BLEND_M) };
      this.waters.push(item);
      this.waterIndex.add(item, item.lo, item.hi);
      // A pond's outline in convex pieces: the ground is open inside it, and the water is drawn there.
      // An island keeps its ground: the opening is the pond less its islands.
      if (holes?.length) for (const t of triangulateWithHoles(ring, holes)) this.addHole([...t] as Pt[]);
      else for (const [a, b, c] of triangulate(ring)) this.addHole([ring[a]!, ring[b]!, ring[c]!]);
    }
  }

  private addHole(poly: Pt[]): void {
    const box = boxOf(poly);
    this.holes.add({ poly, ...box }, box.lo, box.hi);
  }

  /** Takes in paving, lowest rank first (the sort is stable, so the earlier of two equals): the order they take ground from the grass. */
  private layOut(pavings: readonly Paving[]): void {
    const ranked = pavings.map((p, i) => ({ p, i })).sort((a, b) => a.p.rank - b.p.rank || a.i - b.i);
    for (const { p } of ranked) {
      const ring = ringCcw(p.polygon);
      if (ring.length < 3 || polygonArea(ring) < 1e-6) continue;
      const item: PavingItem = { ...p, ring, order: this.pavings.length, levels: new Map(), ...boxOf(ring) };
      this.pavings.push(item);
      this.pavingIndex.add(item, item.lo, item.hi);
    }
  }

  /**
   * Adds paving after the ground was built (the town past the area, which arrives later): it ranks after all there is, and
   * the pieces already made must be made again (`Terrain.reset`).
   */
  addPavings(pavings: readonly Paving[]): void {
    this.layOut(pavings);
  }

  /** The paving over a point, the winning one where outlines overlap, or null. */
  pavingAt(e: number, n: number): PavingHit | null {
    // The lowest rank wins, as in `mesh`: the bucket's list is not in that order when a wide outline is kept apart.
    let win: PavingItem | null = null;
    for (const p of this.pavingIndex.at(e, n)) {
      if (win && win.order < p.order) continue;
      if (e < p.lo[0] || e > p.hi[0] || n < p.lo[1] || n > p.hi[1]) continue;
      if (insideSimple(p.ring, e, n)) win = p;
    }
    return win ? { tag: win.tag, group: win.group } : null;
  }

  /**
   * The convex parts of a paving drawn at a simplification (metres; 0 is the whole outline), or null when it is only a few
   * pixels across and joins the grass. Kept by level, so each outline is simplified and cut up once a level.
   */
  private partsAt(p: PavingItem, simplify: number): Pt[][] | null {
    const seen = p.levels.get(simplify);
    if (seen !== undefined) return seen;
    let parts: Pt[][] | null;
    if (p.keep) parts = convexParts(p.ring);
    else if (simplify > 0 && Math.max(p.hi[0] - p.lo[0], p.hi[1] - p.lo[1]) < DROP_BOX_FACTOR * simplify)
      parts = null;
    else {
      const ring = simplify > 0 ? simplifyRing(p.ring, simplify) : p.ring;
      // A simplified outline that crosses itself cannot be cut up: the whole outline is drawn.
      if (simplify > 0 && ring.length < p.ring.length && !isSimpleRing(ring)) parts = this.partsAt(p, 0);
      // Convex parts, so each can cut a convex triangle of ground cleanly.
      else parts = ring.length >= 3 && polygonArea(ring) >= 1e-6 ? convexParts(ring) : null;
    }
    p.levels.set(simplify, parts);
    return parts;
  }

  /** The scan itself: no cut, no way, no lot. */
  baseHeight(e: number, n: number): number {
    return this.base(e, n);
  }

  /**
   * The land before any cut: the scan, set to a model's ground line round a finished house, then lowered under
   * roads, curbs and sidewalks (which win where they meet a lot) and blended back. Every distance level and the
   * walker see this one function.
   */
  landHeight(e: number, n: number): number {
    const key = `${e},${n}`;
    const seen = this.landMemo.get(key);
    if (seen !== undefined) return seen;
    const h = this.landHeightAt(e, n);
    if (this.landMemo.size >= MEMO_MAX) this.landMemo.clear();
    this.landMemo.set(key, h);
    return h;
  }

  private landHeightAt(e: number, n: number): number {
    this.work.lookups++;
    let h = this.base(e, n);
    if (this.lots.length) {
      const mix = new Mix();
      for (const l of this.lotIndex.at(e, n)) {
        this.work.candidates++;
        if (e < l.lo[0] || e > l.hi[0] || n < l.lo[1] || n > l.hi[1] || l.ring.length < 3) continue;
        const blend = l.blend_m ?? LOT_BLEND_M;
        let d = 0;
        if (!insideCcw(l.ring, e, n)) {
          d = Number.POSITIVE_INFINITY;
          for (let i = 0; i < l.ring.length; i++)
            d = Math.min(d, segDistance([e, n], pt(l.ring, i), pt(l.ring, i + 1)));
        }
        if (d === 0) mix.add(1, l.h, false);
        else if (d < blend) mix.add(1 - d / blend, l.h, false);
      }
      h = mix.over(h);
    }
    if (this.ways.length) {
      const mix = new Mix();
      for (const way of this.wayIndex.at(e, n)) {
        const s = way.sample(e, n, this.work);
        if (s) mix.add(s.w, s.target, true);
      }
      h = mix.over(h);
    }
    if (this.waters.length) {
      const mix = new Mix();
      for (const w of this.waterIndex.at(e, n)) {
        this.work.candidates++;
        if (e < w.lo[0] || e > w.hi[0] || n < w.lo[1] || n > w.hi[1] || w.ring.length < 3) continue;
        let d = distanceOutside(w.ring, e, n);
        // On an island the land blends in from its shore, so every side of the island meets the water alike.
        const island = w.holes?.find((hole) => insideSimple(hole, e, n));
        if (island) {
          d = Number.POSITIVE_INFINITY;
          for (let i = 0; i < island.length; i++)
            d = Math.min(d, segDistance([e, n], pt(island, i), pt(island, i + 1)));
        }
        if (d < WATER_BLEND_M) mix.add(1 - d / WATER_BLEND_M, w.level - WATER_SINK_M, false);
      }
      h = mix.over(h);
    }
    return h;
  }

  /**
   * Where a person, a pole or a hydrant stands: the land, or on a road's strip the top of the curb or sidewalk
   * (the land is a few centimetres under the strip, and the sidewalk stands 15 cm above the road).
   */
  standHeight(e: number, n: number): number {
    let top: number | null = null;
    for (const way of this.wayIndex.at(e, n)) {
      const s = way.sample(e, n);
      if (s && s.w >= 1 && s.top !== undefined) top = Math.max(top ?? Number.NEGATIVE_INFINITY, s.top);
    }
    return top ?? this.height(e, n);
  }

  /** Whether a point lies on a way's strip (a road, a sidewalk or a bridge deck), where a person stands on the way. A walk drawn as flat paving is not a way. */
  onWay(e: number, n: number): boolean {
    for (const way of this.wayIndex.at(e, n)) {
      const s = way.sample(e, n);
      if (s && s.w >= 1) return true;
    }
    return this.deckIndex.at(e, n).some((w) => w.covers(e, n));
  }

  /** Whether anything shapes the land in a square: a cut, a way or a lot, so it is not a plain piece of the scan. */
  touches(min: Pt, max: Pt): boolean {
    if (!this.boxes || this.boxesCuts !== this.cuts.length) {
      this.boxes = new Buckets();
      for (const c of this.cuts) {
        const box = boxOf(c.polygon);
        this.boxes.add(box, box.lo, box.hi);
      }
      this.boxesCuts = this.cuts.length;
    }
    const hit = (b: { lo: Pt; hi: Pt }) =>
      !(max[0] < b.lo[0] || min[0] > b.hi[0] || max[1] < b.lo[1] || min[1] > b.hi[1]);
    return (
      this.boxes.within(min, max).some(hit) ||
      this.wayIndex.within(min, max).some((w) => w.touches(min, max)) ||
      this.lotIndex.within(min, max).some(hit) ||
      this.waterIndex.within(min, max).some(hit)
    );
  }

  /**
   * Whether a paving reaching a square can look different when simplified by `tol` metres: a curved or notched outline, or
   * one small enough to be left to the grass at that level. Straight, large outlines draw the same at every level, so a piece with only those
   * need not be rebuilt as the walker moves.
   */
  simplifiable(min: Pt, max: Pt, tol: number): boolean {
    return this.pavingIndex.within(min, max).some((p) => {
      if (p.hi[0] < min[0] || p.lo[0] > max[0] || p.hi[1] < min[1] || p.lo[1] > max[1]) return false;
      if (p.keep) return false;
      return p.ring.length > 4 || Math.max(p.hi[0] - p.lo[0], p.hi[1] - p.lo[1]) < DROP_BOX_FACTOR * tol;
    });
  }

  /** The outlines the ground is left open under (every way's strip) that reach a square. */
  private holesIn(min: Pt, max: Pt): Pt[][] {
    if (!this.ways.length && !this.waters.length) return [];
    return this.holes
      .within(min, max)
      .filter((h) => !(max[0] < h.lo[0] || min[0] > h.hi[0] || max[1] < h.lo[1] || min[1] > h.hi[1]))
      .map((h) => h.poly);
  }

  /** How far the cut's floor is below the base at a point on its axis (0 at the street end). */
  private depth(c: Cut, e: number, n: number): number {
    const dx = c.to[0] - c.from[0];
    const dn = c.to[1] - c.from[1];
    const len2 = dx * dx + dn * dn;
    const t = len2 === 0 ? 1 : Math.min(1, Math.max(0, ((e - c.from[0]) * dx + (n - c.from[1]) * dn) / len2));
    return Math.max(0, -c.sill_m * t);
  }

  height(e: number, n: number): number {
    if (this.heightMemoCuts !== this.cuts.length) {
      this.heightMemo.clear();
      this.heightMemoCuts = this.cuts.length;
    }
    const key = `${e},${n}`;
    const seen = this.heightMemo.get(key);
    if (seen !== undefined) return seen;
    const land = this.landHeight(e, n);
    let h = land;
    if (this.cutIndexCuts !== this.cuts.length || !this.cutIndex) {
      this.cutIndex = new Buckets();
      for (const c of this.cuts) {
        const ring = ccw(c.polygon);
        if (ring.length >= 3) {
          const box = boxOf(ring);
          this.cutIndex.add({ ring, c }, box.lo, box.hi);
        }
      }
      this.cutIndexCuts = this.cuts.length;
    }
    for (const { ring, c } of this.cutIndex.at(e, n)) {
      this.work.candidates++;
      if (insideCcw(ring, e, n)) h = Math.min(h, land - this.depth(c, e, n));
    }
    if (this.heightMemo.size >= MEMO_MAX) this.heightMemo.clear();
    this.heightMemo.set(key, h);
    return h;
  }

  /** Floor height of one cut at a point, given the height of the ground there. */
  private floorAt(c: Cut, p: Pt, top: (p: Pt) => number): number {
    return top(p) - this.depth(c, p[0], p[1]);
  }

  /**
   * Retaining wall pieces of every cut: the part of each edge deeper than `minDepth`, without the
   * stretches that lie inside another cut (a seam between two cuts is no wall). With `rect` the
   * pieces are also cut to that rectangle.
   */
  private wallPieces(minDepth: number, rect?: readonly Pt[]): Wall[] {
    const out: Wall[] = [];
    this.cuts.forEach((c, ci) => {
      // With a rectangle the pieces are for drawing.
      if (rect && c.lined) return;
      const p = ccw(c.polygon);
      if (p.length < 3) return;
      // A cut that only touches the rectangle has no floor in it, so it owns no wall there.
      if (rect && polygonArea(clipToRect(p, rect)) <= 1e-9) return;
      const dx = c.to[0] - c.from[0];
      const dn = c.to[1] - c.from[1];
      const len2 = dx * dx + dn * dn;
      const deep = -c.sill_m;
      for (let i = 0; i < p.length; i++) {
        const a = pt(p, i);
        const b = pt(p, i + 1);
        if (deep <= minDepth) continue;
        // Axis position at each end; the depth is deep * clamp(t), so it passes minDepth at t = k.
        const ta = len2 === 0 ? 1 : ((a[0] - c.from[0]) * dx + (a[1] - c.from[1]) * dn) / len2;
        const tb = len2 === 0 ? 1 : ((b[0] - c.from[0]) * dx + (b[1] - c.from[1]) * dn) / len2;
        const k = minDepth / deep;
        let lo = 0;
        let hi = 1;
        if (Math.abs(tb - ta) < 1e-12) {
          if (ta <= k) continue;
        } else if (tb > ta) lo = Math.max(lo, (k - ta) / (tb - ta));
        else hi = Math.min(hi, (k - ta) / (tb - ta));
        let spans: [number, number][] = lo < hi ? [[lo, hi]] : [];
        const sub = (poly: readonly Pt[], keepInside: boolean) => {
          const next: [number, number][] = [];
          for (const [s0, s1] of spans) {
            const at = (s: number): Pt => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
            const r = segInside(poly, at(s0), at(s1));
            const [r0, r1] = r ?? [0, 0];
            const w = s1 - s0;
            if (keepInside) {
              if (r && r1 > r0) next.push([s0 + r0 * w, s0 + r1 * w]);
            } else if (!r || r1 <= r0) next.push([s0, s1]);
            else {
              if (r0 > 0) next.push([s0, s0 + r0 * w]);
              if (r1 < 1) next.push([s0 + r1 * w, s1]);
            }
          }
          spans = next.filter(([x, y]) => y - x > 1e-9);
        };
        if (rect) sub(rect, true);
        this.cuts.forEach((o, oi) => {
          if (oi !== ci) sub(o.polygon, false);
        });
        for (const [s0, s1] of spans) {
          const pa: Pt = [a[0] + (b[0] - a[0]) * s0, a[1] + (b[1] - a[1]) * s0];
          const pb: Pt = [a[0] + (b[0] - a[0]) * s1, a[1] + (b[1] - a[1]) * s1];
          out.push({
            a: pa,
            b: pb,
            depth_a: this.depth(c, pa[0], pa[1]),
            depth_b: this.depth(c, pb[0], pb[1]),
          });
        }
      }
    });
    return out;
  }

  /**
   * Grid mesh over a rectangle, triangles clipped against every cut, plus cut floors and walls.
   * The drawn walls run all the way to where a floor meets the ground; `walls()` keeps its limit.
   *
   * `shared` are the extra nodes on each side that the neighbouring pieces have (`sharedNodes`): every triangle
   * with an edge on that side is split at them, so both pieces of a seam hold the same vertices, each at the true
   * base height. A point a cut adds on such a side takes the height on the straight line between the two side
   * nodes round it, for the ground, the wall tops and the floor alike. With none the mesh is the plain grid.
   *
   * `simplify` (metres, 0 near the walker) is how far a paving's outline may move: corners that move it less are dropped, and
   * a paving a few pixels across is left to the grass. Grass and paving are cut by the same simplified line.
   */
  mesh(min: Pt, max: Pt, cell: number, shared: SharedSides = {}, simplify = 0): GroundMesh {
    const ground: number[] = [];
    const floor: number[] = [];
    const walls: number[] = [];
    const paving: Record<number, number[]> = {};
    // Town frame: x east, y up, z = -north. Counter-clockwise in (e, n) faces up.
    const emit = (into: number[], poly: readonly Pt[], h: (p: Pt) => number) => {
      for (let i = 1; i + 1 < poly.length; i++) {
        for (const p of [pt(poly, 0), pt(poly, i), pt(poly, i + 1)]) into.push(p[0], h(p), -p[1]);
      }
    };
    const rect: Pt[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
    const nx = Math.max(1, Math.ceil((max[0] - min[0]) / cell - 1e-9));
    const ny = Math.max(1, Math.ceil((max[1] - min[1]) / cell - 1e-9));
    // Each side: the coordinate that is fixed on it, its value, and all the nodes along it (own and shared).
    const sides = (
      [
        { extra: shared.s, fixed: 1, line: min[1], from: min[0], to: max[0], parts: nx },
        { extra: shared.e, fixed: 0, line: max[0], from: min[1], to: max[1], parts: ny },
        { extra: shared.n, fixed: 1, line: max[1], from: min[0], to: max[0], parts: nx },
        { extra: shared.w, fixed: 0, line: min[0], from: min[1], to: max[1], parts: ny },
      ] as const
    )
      .filter((sd) => sd.extra)
      .map((sd) => ({
        ...sd,
        along: [
          ...Array.from({ length: sd.parts + 1 }, (_, k) => sd.from + ((sd.to - sd.from) * k) / sd.parts),
          ...sd.extra!,
        ].sort((a, b) => a - b),
      }));
    /** The height of the ground at a point: on a side with shared nodes, the straight line between two of them. */
    const top = (p: Pt): number => {
      // Where the ground meets a road's or a pond's opening it is the land there, not the line between two nodes: the
      // opening is set to the strip's or the water's height, and a piece across the side is split at the point.
      if (sides.length && onHoleEdge(p)) return this.landHeight(p[0], p[1]);
      for (const sd of sides) {
        if (Math.abs(p[sd.fixed] - sd.line) > SIDE_EPS) continue;
        const t = p[sd.fixed === 0 ? 1 : 0]!;
        if (t < sd.from - SIDE_EPS || t > sd.to + SIDE_EPS) continue;
        let k = 0;
        while (k + 2 < sd.along.length && sd.along[k + 1]! <= t) k++;
        const [t0, t1] = [sd.along[k]!, sd.along[k + 1]!];
        if (Math.abs(t - t0) < SIDE_EPS) return this.landHeight(...at(sd, t0));
        if (Math.abs(t - t1) < SIDE_EPS) return this.landHeight(...at(sd, t1));
        const f = (t - t0) / (t1 - t0);
        const [h0, h1] = [this.landHeight(...at(sd, t0)), this.landHeight(...at(sd, t1))];
        return h0 + (h1 - h0) * f;
      }
      return this.landHeight(p[0], p[1]);
    };
    const at = (sd: { fixed: number; line: number }, t: number): Pt =>
      sd.fixed === 0 ? [sd.line, t] : [t, sd.line];
    /** The interior edges the splits add, from a triangle's apex to a shared node: a wall is split where it crosses them. */
    const fans: [Pt, Pt][] = [];
    /** Splits a triangle's edge on a side at the shared nodes, keeping the winding. */
    const split = (tri: Pt[], sd: (typeof sides)[number]): Pt[][] => {
      for (let k = 0; k < 3; k++) {
        const [apex, a, b] = [tri[k]!, tri[(k + 1) % 3]!, tri[(k + 2) % 3]!];
        if (Math.abs(a[sd.fixed] - sd.line) > SIDE_EPS || Math.abs(b[sd.fixed] - sd.line) > SIDE_EPS)
          continue;
        const [ta, tb] = [a[sd.fixed === 0 ? 1 : 0]!, b[sd.fixed === 0 ? 1 : 0]!];
        const inner = sd
          .extra!.filter((v) => v > Math.min(ta, tb) + SIDE_EPS && v < Math.max(ta, tb) - SIDE_EPS)
          .sort((x, y) => (ta < tb ? x - y : y - x));
        if (!inner.length) return [tri];
        const chain: Pt[] = [a, ...inner.map((v) => at(sd, v)), b];
        const out: Pt[][] = [];
        for (let q = 0; q + 1 < chain.length; q++) out.push([apex, chain[q]!, chain[q + 1]!]);
        for (let q = 1; q + 1 < chain.length; q++) fans.push([apex, chain[q]!]);
        return out;
      }
      return [tri];
    };
    const cutBoxes = this.cuts.map((c) => ({
      c,
      lo: [Math.min(...c.polygon.map((p) => p[0])), Math.min(...c.polygon.map((p) => p[1]))] as Pt,
      hi: [Math.max(...c.polygon.map((p) => p[0])), Math.max(...c.polygon.map((p) => p[1]))] as Pt,
    }));
    const holes = this.holesIn(min, max);
    const holeBoxes = holes.map((poly) => ({ poly, ...boxOf(poly) }));
    const onHoleEdge = (p: Pt) =>
      holeBoxes.some(
        (h) =>
          p[0] >= h.lo[0] - SIDE_EPS &&
          p[0] <= h.hi[0] + SIDE_EPS &&
          p[1] >= h.lo[1] - SIDE_EPS &&
          p[1] <= h.hi[1] + SIDE_EPS &&
          h.poly.some((a, i) => segDistance(p, a, pt(h.poly, i + 1)) < 1e-7),
      );
    const holesHere = (e0: number, n0: number, e1: number, n1: number) =>
      holeBoxes
        .filter((h) => !(e1 < h.lo[0] || e0 > h.hi[0] || n1 < h.lo[1] || n0 > h.hi[1]))
        .map((h) => h.poly);
    const pavingsInRect = this.pavingIndex.within(min, max);
    /**
     * A convex piece with each of `corners` that lies on one of its edges added to that edge (the outline is the same),
     * started at a corner that neither of those edges touches, so a fan from it holds every added vertex in a real triangle.
     */
    const withCorners = (poly: readonly Pt[], corners: readonly Pt[]): Pt[] => {
      const out: Pt[] = [];
      const start: number[] = [];
      const touched: boolean[] = [];
      for (let k = 0; k < poly.length; k++) {
        const [a, b] = [pt(poly, k), pt(poly, k + 1)];
        start.push(out.length);
        out.push(a);
        const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
        const on = corners
          .map((v) => ({
            v,
            u: len2 ? ((v[0] - a[0]) * (b[0] - a[0]) + (v[1] - a[1]) * (b[1] - a[1])) / len2 : 0,
          }))
          .filter(({ v, u }) => u > 1e-9 && u < 1 - 1e-9 && segDistance(v, a, b) < 1e-7)
          .sort((x, y) => x.u - y.u);
        let added = 0;
        for (const { v } of on)
          if (!out.some((o) => o[0] === v[0] && o[1] === v[1])) {
            out.push(v);
            added++;
          }
        touched.push(added > 0);
      }
      const apex = poly.findIndex((_, k) => !touched[k] && !touched[(k + poly.length - 1) % poly.length]);
      if (apex <= 0) return out;
      return [...out.slice(start[apex]!), ...out.slice(0, start[apex]!)];
    };
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const e0 = min[0] + ((max[0] - min[0]) * i) / nx;
        const e1 = min[0] + ((max[0] - min[0]) * (i + 1)) / nx;
        const n0 = min[1] + ((max[1] - min[1]) * j) / ny;
        const n1 = min[1] + ((max[1] - min[1]) * (j + 1)) / ny;
        const tris: Pt[][] = [
          [
            [e0, n0],
            [e1, n0],
            [e1, n1],
          ],
          [
            [e0, n0],
            [e1, n1],
            [e0, n1],
          ],
        ];
        // Triangles with an edge on a side that has shared nodes are split at them, before any cut.
        const grid = sides.reduce((ts, sd) => ts.flatMap((t) => split(t, sd)), tris);
        let pieces = grid;
        for (const { c, lo, hi } of cutBoxes) {
          if (e1 < lo[0] || e0 > hi[0] || n1 < lo[1] || n0 > hi[1]) continue;
          // The floor is cut from the same triangles, so floor, ground and walls share every vertex on a cut line.
          if (!c.lined)
            for (const t of grid) {
              const inside = subtractConvex(t, c.polygon).inside;
              if (inside) emit(floor, inside, (p) => this.floorAt(c, p, top));
            }
          pieces = pieces.flatMap((t) => subtractConvex(t, c.polygon).outside);
        }
        // Under a road, curb or sidewalk the ground is left open: the strip is drawn there, and no coarse triangle can lie above it.
        for (const hole of holesHere(e0, n0, e1, n1))
          pieces = pieces.flatMap((t) => subtractConvex(t, hole).outside);
        pieces = this.layPaving(
          pavingsInRect.filter((p) => !(e1 < p.lo[0] || e0 > p.hi[0] || n1 < p.lo[1] || n0 > p.hi[1])),
          simplify,
          pieces,
          (group, poly) => emit((paving[group] ??= []), poly, top),
        );
        // Where the land bends along a hole's edge (over the curb), the ground's edge there holds the bend's vertex.
        const corners = holesHere(e0, n0, e1, n1).flatMap((h) =>
          h.filter((v, k) => Math.abs(cross(pt(h, k - 1), v, pt(h, k + 1))) < 1e-9),
        );
        for (const t of pieces) emit(ground, corners.length ? withCorners(t, corners) : t, top);
      }
    }
    // A wall is split where it crosses the grid lines and cell diagonals, so its top follows the ground triangles.
    const dx = (max[0] - min[0]) / nx || 1;
    const dn = (max[1] - min[1]) / ny || 1;
    for (const w of this.wallPieces(0, rect)) {
      const u = (p: Pt) => (p[0] - min[0]) / dx;
      const v = (p: Pt) => (p[1] - min[1]) / dn;
      const cuts = new Set<number>([0, 1]);
      const cross1 = (f0: number, f1: number) => {
        const lo = Math.min(f0, f1);
        const hi = Math.max(f0, f1);
        if (Math.abs(f1 - f0) < 1e-12) return;
        for (let k = Math.floor(lo) + 1; k <= hi; k++) {
          const t = (k - f0) / (f1 - f0);
          if (t > 1e-9 && t < 1 - 1e-9) cuts.add(t);
        }
      };
      cross1(u(w.a), u(w.b));
      cross1(v(w.a), v(w.b));
      cross1(u(w.a) - v(w.a), u(w.b) - v(w.b));
      // Where it crosses a fan edge of a split triangle.
      for (const [f0, f1] of fans) {
        const r = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
        const q = [f1[0] - f0[0], f1[1] - f0[1]];
        const den = r[0]! * q[1]! - r[1]! * q[0]!;
        if (Math.abs(den) < 1e-12) continue;
        const d = [f0[0] - w.a[0], f0[1] - w.a[1]];
        const t = (d[0]! * q[1]! - d[1]! * q[0]!) / den;
        const s = (d[0]! * r[1]! - d[1]! * r[0]!) / den;
        if (t > 1e-9 && t < 1 - 1e-9 && s >= -1e-9 && s <= 1 + 1e-9) cuts.add(t);
      }
      // A wall that runs along a side is split at the side's shared nodes.
      for (const sd of sides) {
        const [fa, fb] = [w.a[sd.fixed] - sd.line, w.b[sd.fixed] - sd.line];
        if (Math.abs(fa) > SIDE_EPS || Math.abs(fb) > SIDE_EPS) continue;
        const k = sd.fixed === 0 ? 1 : 0;
        if (Math.abs(w.b[k]! - w.a[k]!) < 1e-12) continue;
        for (const x of sd.extra!) {
          const t = (x - w.a[k]!) / (w.b[k]! - w.a[k]!);
          if (t > 1e-9 && t < 1 - 1e-9) cuts.add(t);
        }
      }
      const ts = [...cuts].sort((x, y) => x - y);
      const along = (t: number): Pt => [w.a[0] + (w.b[0] - w.a[0]) * t, w.a[1] + (w.b[1] - w.a[1]) * t];
      for (let k = 0; k + 1 < ts.length; k++) {
        const [pa, pb] = [along(ts[k]!), along(ts[k + 1]!)];
        const A = [pa[0], -pa[1]] as const;
        const B = [pb[0], -pb[1]] as const;
        const ta = top(pa);
        const tb = top(pb);
        const da = w.depth_a + (w.depth_b - w.depth_a) * ts[k]!;
        const db = w.depth_a + (w.depth_b - w.depth_a) * ts[k + 1]!;
        // Faces into the cut (to the left of a -> b).
        walls.push(A[0], ta, A[1], B[0], tb - db, B[1], A[0], ta - da, A[1]);
        walls.push(A[0], ta, A[1], B[0], tb, B[1], B[0], tb - db, B[1]);
      }
    }
    return { ground, floor, walls, paving };
  }

  /**
   * Takes each paving's part of the ground pieces: what lies inside an outline goes to `lay` (with its material group),
   * what lies outside stays and is returned. Outlines go lowest rank first, each taking only what the ones before left, so
   * where two overlap one wins the same way every time. A piece is found through a grid of its box, so a cell holding
   * many outlines tests each against the few pieces near it, not against all of them.
   */
  private layPaving(
    pavings: readonly PavingItem[],
    simplify: number,
    pieces: Pt[][],
    lay: (group: number, poly: Pt[]) => void,
  ): Pt[][] {
    if (!pavings.length || !pieces.length) return pieces;
    const GRID_M = 4;
    const live = new Map<number, { poly: Pt[]; lo: Pt; hi: Pt }>();
    const grid = new Map<string, Set<number>>();
    let next = 0;
    const cellsOf = (lo: Pt, hi: Pt) => {
      const out: string[] = [];
      for (let a = Math.floor(lo[0] / GRID_M); a <= Math.floor(hi[0] / GRID_M); a++)
        for (let b = Math.floor(lo[1] / GRID_M); b <= Math.floor(hi[1] / GRID_M); b++) out.push(`${a},${b}`);
      return out;
    };
    const put = (poly: Pt[]) => {
      const box = boxOf(poly);
      const id = next++;
      live.set(id, { poly, ...box });
      for (const k of cellsOf(box.lo, box.hi)) {
        const cell = grid.get(k);
        if (cell) cell.add(id);
        else grid.set(k, new Set([id]));
      }
    };
    const drop = (id: number) => {
      const piece = live.get(id)!;
      live.delete(id);
      for (const k of cellsOf(piece.lo, piece.hi)) grid.get(k)?.delete(id);
    };
    for (const t of pieces) put(t);
    for (const p of pavings)
      for (const part of this.partsAt(p, simplify) ?? []) {
        const box = boxOf(part);
        const near = new Set<number>();
        for (const k of cellsOf(box.lo, box.hi)) for (const id of grid.get(k) ?? []) near.add(id);
        this.work.clips++;
        for (const id of [...near].sort((a, b) => a - b)) {
          const piece = live.get(id)!;
          if (
            piece.hi[0] < box.lo[0] ||
            piece.lo[0] > box.hi[0] ||
            piece.hi[1] < box.lo[1] ||
            piece.lo[1] > box.hi[1]
          )
            continue;
          const cut = subtractConvex(piece.poly, part);
          if (!cut.inside) continue;
          drop(id);
          lay(p.group, cut.inside);
          for (const o of cut.outside) put(o);
        }
      }
    return [...live.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v.poly);
  }

  /** Retaining walls of every cut where it is deeper than 15 cm. */
  walls(): Wall[] {
    return this.wallPieces(WALL_MIN_M);
  }

  /** Whether a step from one point to another crosses a wall that stops a walker. */
  blocks(from: Pt, to: Pt): boolean {
    for (const w of this.collisionWalls()) {
      const d1 = cross(w.a, w.b, from);
      const d2 = cross(w.a, w.b, to);
      const d3 = cross(from, to, w.a);
      const d4 = cross(from, to, w.b);
      if (((d1 > 0 && d2 <= 0) || (d1 < 0 && d2 >= 0)) && ((d3 >= 0 && d4 <= 0) || (d3 <= 0 && d4 >= 0)))
        return true;
    }
    return false;
  }

  /** Only the stretches of wall deeper than half a metre stop a walker. */
  collisionWalls(): Wall[] {
    // Cached: `blocks` runs every step. A cut added to `cuts` later drops the cache.
    if (!this.collide || this.collideCuts !== this.cuts.length) {
      this.collide = this.wallPieces(WALL_COLLIDE_M);
      this.collideCuts = this.cuts.length;
    }
    return this.collide;
  }
}
