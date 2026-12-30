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

/** Extra nodes along each side of a rectangle: east coordinates for `s` and `n`, north for `e` and `w`. */
export interface SharedSides {
  s?: readonly number[];
  e?: readonly number[];
  n?: readonly number[];
  w?: readonly number[];
}

const SIDE_EPS = 1e-9;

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
   */
  mesh(min: Pt, max: Pt, cell: number, shared: SharedSides = {}): GroundMesh {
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
      for (const sd of sides) {
        if (Math.abs(p[sd.fixed] - sd.line) > SIDE_EPS) continue;
        const t = p[sd.fixed === 0 ? 1 : 0]!;
        if (t < sd.from - SIDE_EPS || t > sd.to + SIDE_EPS) continue;
        let k = 0;
        while (k + 2 < sd.along.length && sd.along[k + 1]! <= t) k++;
        const [t0, t1] = [sd.along[k]!, sd.along[k + 1]!];
        if (Math.abs(t - t0) < SIDE_EPS) return this.base(...at(sd, t0));
        if (Math.abs(t - t1) < SIDE_EPS) return this.base(...at(sd, t1));
        const f = (t - t0) / (t1 - t0);
        const [h0, h1] = [this.base(...at(sd, t0)), this.base(...at(sd, t1))];
        return h0 + (h1 - h0) * f;
      }
      return this.base(p[0], p[1]);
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
        for (const t of pieces) emit(ground, t, top);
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
