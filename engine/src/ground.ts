// The ground: one height function, lowered by local cuts. See docs/ground.md.
// Pure geometry, no three.js: the viewer turns the arrays into meshes.
export type Pt = readonly [number, number];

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

/** Keeps the part of a convex polygon on the left of a->b (side = 1) or the right (side = -1). */
function clipHalf(poly: readonly Pt[], a: Pt, b: Pt, side: 1 | -1): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = pt(poly, i);
    const q = pt(poly, i + 1);
    const dp = side * cross(a, b, p);
    const dq = side * cross(a, b, q);
    if (dp >= 0) out.push(p);
    if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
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

export class Ground {
  readonly cuts: Cut[];
  private readonly base: Base;
  private collide: Wall[] | null = null;
  private collideCuts = -1;

  constructor(opts: { base?: Base; cuts?: Cut[] } = {}) {
    this.base = opts.base ?? flat;
    this.cuts = opts.cuts ?? [];
  }

  baseHeight(e: number, n: number): number {
    return this.base(e, n);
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
    let h = this.base(e, n);
    for (const c of this.cuts) {
      if (insidePolygon(c.polygon, e, n)) h = Math.min(h, this.base(e, n) - this.depth(c, e, n));
    }
    return h;
  }

  /** Floor height of one cut at a point. */
  private floorAt(c: Cut, p: Pt): number {
    return this.base(p[0], p[1]) - this.depth(c, p[0], p[1]);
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
   */
  mesh(min: Pt, max: Pt, cell: number): GroundMesh {
    const ground: number[] = [];
    const floor: number[] = [];
    const walls: number[] = [];
    // Town frame: x east, y up, z = -north. Counter-clockwise in (e, n) faces up.
    const emit = (into: number[], poly: readonly Pt[], h: (p: Pt) => number) => {
      for (let i = 1; i + 1 < poly.length; i++) {
        for (const p of [pt(poly, 0), pt(poly, i), pt(poly, i + 1)]) into.push(p[0], h(p), -p[1]);
      }
    };
    const rect: Pt[] = [min, [max[0], min[1]], max, [min[0], max[1]]];
    const nx = Math.max(1, Math.ceil((max[0] - min[0]) / cell));
    const ny = Math.max(1, Math.ceil((max[1] - min[1]) / cell));
    const cutBoxes = this.cuts.map((c) => ({
      c,
      lo: [Math.min(...c.polygon.map((p) => p[0])), Math.min(...c.polygon.map((p) => p[1]))] as Pt,
      hi: [Math.max(...c.polygon.map((p) => p[0])), Math.max(...c.polygon.map((p) => p[1]))] as Pt,
    }));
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
        let pieces = tris;
        for (const { c, lo, hi } of cutBoxes) {
          if (e1 < lo[0] || e0 > hi[0] || n1 < lo[1] || n0 > hi[1]) continue;
          pieces = pieces.flatMap((t) => subtractConvex(t, c.polygon).outside);
        }
        for (const t of pieces) emit(ground, t, (p) => this.base(p[0], p[1]));
      }
    }
    for (const c of this.cuts) {
      if (c.lined) continue;
      const f = clipToRect(ccw(c.polygon), rect);
      if (f.length >= 3 && polygonArea(f) > 1e-9) emit(floor, f, (p) => this.floorAt(c, p));
    }
    for (const w of this.wallPieces(0, rect)) {
      const top = (p: Pt) => this.base(p[0], p[1]);
      const A = [w.a[0], -w.a[1]] as const;
      const B = [w.b[0], -w.b[1]] as const;
      const ta = top(w.a);
      const tb = top(w.b);
      // Faces into the cut (to the left of a -> b).
      walls.push(A[0], ta, A[1], B[0], tb - w.depth_b, B[1], A[0], ta - w.depth_a, A[1]);
      walls.push(A[0], ta, A[1], B[0], tb, B[1], B[0], tb - w.depth_b, B[1]);
    }
    return { ground, floor, walls };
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
