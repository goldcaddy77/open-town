// A road, curb and sidewalk as one smooth strip of land: its own height along its length (the ground under the
// centreline, smoothed), a tilt across it, and a slight crown. The ground gives way to it: under the strip and
// 1.5 m beside it the ground is set a few centimetres lower and blended back to the scan. See docs/ground.md.
// Pure geometry, no three.js.
import { MIN_SEGMENT_M, vertexNormals } from "./driveway";
import { type Pt, segDistance } from "./ground";
import { Buckets } from "./spatial";

/** The ground under a way lies this far below the way's surface, metres. */
export const WAY_SINK_M = 0.03;
/** The ground beside a way is blended back to the scan over this distance, metres. */
export const WAY_BLEND_M = 1.5;
/** Distance between the nodes of a way's height profile, metres. */
export const WAY_NODE_M = 2;
/** A way's height is the mean of the ground this far each side along it, metres. */
const SMOOTH_M = 8;
/** How high a sidewalk stands above the road, metres: six inches (the 2021 scan read 13 to 15 cm). */
export const CURB_HEIGHT_M = 0.15;
/** The strips ride this far above the way's surface (their own lift, about), so what stands on them does not sink, metres. */
const DECK_LIFT_M = 0.01;
/** Steepest cross slope a way takes from the ground, metres per metre. */
const MAX_TILT = 0.1;
/** The surface is cut only where it bends by more than this from a straight run between two cuts, metres. */
export const BEND_M = 0.02;

export interface WayInput {
  /** The centreline, metres east/north. */
  line: readonly Pt[];
  /** Half the road surface's width. */
  half: number;
  /** Outer edge of the paved strip (road, curb, sidewalk) on the left, and on the right: both at least `half`. */
  left: number;
  right: number;
  /** How much higher the middle of the road is than its edges, metres. */
  crown_m: number;
  /** How high the curb and the sidewalk stand above the road's edge, metres. */
  curb_m?: number;
  /** A bridge or a road over another: a straight line between its ends, and the ground below is left alone. */
  straight?: boolean;
}

export class Way {
  readonly line: readonly Pt[];
  readonly half: number;
  readonly left: number;
  readonly right: number;
  readonly crown_m: number;
  readonly curb_m: number;
  readonly straight: boolean;
  /** Arclength at each vertex of the line. */
  readonly cum: number[] = [0];
  readonly total: number;
  /** The box the way and its blend lie in. */
  readonly lo: Pt;
  readonly hi: Pt;
  /** Whether the surface is level everywhere (a town with no heights): strips need no steps. */
  readonly level: boolean;
  private readonly nodes: { s: number; c: number; tilt: number }[] = [];
  private readonly seg: { len: number; ux: number; uy: number }[] = [];
  private quadList: { i: number; q: Pt[]; lo: Pt; hi: Pt }[] | null = null;
  private quadBuckets: Buckets<{ i: number; q: Pt[]; lo: Pt; hi: Pt }> | null = null;
  private normalList: Pt[] | null = null;

  constructor(input: WayInput, base: (e: number, n: number) => number) {
    this.line = input.line;
    this.half = input.half;
    this.left = Math.max(input.left, input.half);
    this.right = Math.max(input.right, input.half);
    this.crown_m = input.crown_m;
    this.curb_m = input.curb_m ?? CURB_HEIGHT_M;
    this.straight = !!input.straight;
    for (let i = 0; i + 1 < this.line.length; i++) {
      const [p, q] = [this.line[i]!, this.line[i + 1]!];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      this.seg.push({ len, ux: len ? (q[0] - p[0]) / len : 0, uy: len ? (q[1] - p[1]) / len : 0 });
      this.cum.push(this.cum[i]! + len);
    }
    this.total = this.cum[this.cum.length - 1] ?? 0;
    const pad = Math.max(this.left, this.right) + WAY_BLEND_M;
    const es = this.line.map((p) => p[0]);
    const ns = this.line.map((p) => p[1]);
    this.lo = [Math.min(...es) - pad, Math.min(...ns) - pad];
    this.hi = [Math.max(...es) + pad, Math.max(...ns) + pad];
    if (this.line.length < 2 || this.total < MIN_SEGMENT_M) {
      this.nodes.push({ s: 0, c: 0, tilt: 0 });
      this.level = true;
      return;
    }
    if (this.straight) {
      const a = this.line[0]!;
      const b = this.line[this.line.length - 1]!;
      this.nodes.push(
        { s: 0, c: base(a[0], a[1]), tilt: 0 },
        { s: this.total, c: base(b[0], b[1]), tilt: 0 },
      );
    } else {
      const count = Math.max(1, Math.ceil(this.total / WAY_NODE_M));
      const raw: { c: number; tilt: number; s: number }[] = [];
      for (let k = 0; k <= count; k++) {
        const s = (this.total * k) / count;
        const { p, n } = this.frameAt(s);
        const c = base(p[0], p[1]);
        const l = base(p[0] + n[0] * this.left, p[1] + n[1] * this.left);
        const r = base(p[0] - n[0] * this.right, p[1] - n[1] * this.right);
        const span = this.left + this.right;
        raw.push({ s, c, tilt: span > 0 ? (l - r) / span : 0 });
      }
      const smooth: { s: number; c: number; tilt: number }[] = [];
      for (const a of raw) {
        // A window that stays symmetric at the ends of the line, so a slope is not pulled off by them.
        const reach = Math.min(SMOOTH_M, a.s, this.total - a.s);
        const near = raw.filter((b) => Math.abs(b.s - a.s) <= reach + 1e-9);
        const mean = (f: (x: (typeof raw)[number]) => number) =>
          near.reduce((t, x) => t + f(x), 0) / near.length;
        smooth.push({
          s: a.s,
          c: mean((x) => x.c),
          tilt: Math.max(
            -MAX_TILT,
            Math.min(
              MAX_TILT,
              mean((x) => x.tilt),
            ),
          ),
        });
      }
      this.nodes.push(...this.keep(smooth));
    }
    this.level =
      this.crown_m === 0 &&
      this.nodes.every((n) => Math.abs(n.c - this.nodes[0]!.c) < 0.001 && Math.abs(n.tilt) < 1e-4);
  }

  /** The point at arclength s and the left normal there. */
  private frameAt(s: number): { p: Pt; n: Pt } {
    let i = 0;
    while (i + 1 < this.seg.length && (this.seg[i]!.len < MIN_SEGMENT_M || this.cum[i + 1]! < s)) i++;
    const g = this.seg[i]!;
    const t = g.len ? Math.min(1, Math.max(0, (s - this.cum[i]!) / g.len)) : 0;
    const p = this.line[i]!;
    return { p: [p[0] + g.ux * g.len * t, p[1] + g.uy * g.len * t], n: [-g.uy, g.ux] };
  }

  /**
   * The nodes that stay: the ends, and every node a straight run between its neighbours would miss by more than
   * `BEND_M` anywhere across the strip. The surface is the line between the kept nodes, so a strip cut at them lies on it.
   */
  private keep(all: { s: number; c: number; tilt: number }[]): { s: number; c: number; tilt: number }[] {
    const kept = new Set<number>([0, all.length - 1]);
    const miss = (a: number, b: number, k: number) => {
      const [x, y, m] = [all[a]!, all[b]!, all[k]!];
      const f = y.s === x.s ? 0 : (m.s - x.s) / (y.s - x.s);
      const dc = m.c - (x.c + (y.c - x.c) * f);
      const dt = m.tilt - (x.tilt + (y.tilt - x.tilt) * f);
      return Math.max(Math.abs(dc - dt * this.right), Math.abs(dc + dt * this.left));
    };
    const work: [number, number][] = [[0, all.length - 1]];
    while (work.length) {
      const [a, b] = work.pop()!;
      let worst = -1;
      let at = -1;
      for (let k = a + 1; k < b; k++) {
        const e = miss(a, b, k);
        if (e > worst) [worst, at] = [e, k];
      }
      if (at < 0 || worst <= BEND_M) continue;
      kept.add(at);
      work.push([a, at], [at, b]);
    }
    return all.filter((_, k) => kept.has(k));
  }

  private profile(s: number): { c: number; tilt: number } {
    const last = this.nodes.length - 1;
    if (last < 1) return this.nodes[0]!;
    const at = Math.min(this.total, Math.max(0, s));
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.nodes[mid]!.s <= at) lo = mid;
      else hi = mid;
    }
    const [a, b] = [this.nodes[lo]!, this.nodes[hi]!];
    const t = b.s === a.s ? 0 : (at - a.s) / (b.s - a.s);
    return { c: a.c + (b.c - a.c) * t, tilt: a.tilt + (b.tilt - a.tilt) * t };
  }

  /** The height of the way's surface at arclength `s` and offset `off` from the centreline (left positive). */
  surface(s: number, off: number): number {
    const { c, tilt } = this.profile(s);
    const o = Math.min(this.left, Math.max(-this.right, off));
    const crown = Math.abs(off) < this.half ? this.crown_m * (1 - (off / this.half) ** 2) : 0;
    return c + tilt * o + crown;
  }

  /**
   * The fractions of segment `i`, strictly between `t0` and `t1`, where the way's height profile bends: its nodes.
   * A strip or a face cut at these (and at the ends of its range) lies on the surface, so two pieces that meet
   * along an edge hold the same vertices there, however their ranges begin and end.
   */
  bends(i: number, t0: number, t1: number): number[] {
    if (this.nodes.length < 3 || this.level || this.straight) return [];
    const [s0, s1] = [this.along(i, t0), this.along(i, t1)];
    const out: number[] = [];
    for (const { s } of this.nodes) {
      if (s >= s1 - 1e-9) break;
      if (s > s0 + 1e-9) out.push((s - this.cum[i]!) / this.seg[i]!.len);
    }
    return out;
  }

  /** Arclength of the point `t` along segment `i`. */
  along(i: number, t: number): number {
    return this.cum[i]! + this.seg[i]!.len * t;
  }

  /** Each segment's mitered quad, the same one the strip is drawn in (corners: right at start, right at end, left at end, left at start). */
  private quads(): { i: number; q: Pt[]; lo: Pt; hi: Pt }[] {
    if (this.quadList) return this.quadList;
    const normals = vertexNormals(this.line);
    const out: { i: number; q: Pt[]; lo: Pt; hi: Pt }[] = [];
    for (let i = 0; i + 1 < this.line.length; i++) {
      if (this.seg[i]!.len < MIN_SEGMENT_M) continue;
      const [p, q] = [this.line[i]!, this.line[i + 1]!];
      const [np, nq] = [normals[i]!, normals[i + 1]!];
      const at = (v: Pt, nv: Pt, off: number): Pt => [v[0] + nv[0] * off, v[1] + nv[1] * off];
      const corners = [
        at(p, np, -this.right),
        at(q, nq, -this.right),
        at(q, nq, this.left),
        at(p, np, this.left),
      ];
      const es = corners.map((c) => c[0]);
      const ns = corners.map((c) => c[1]);
      out.push({
        i,
        q: corners,
        lo: [Math.min(...es) - WAY_BLEND_M, Math.min(...ns) - WAY_BLEND_M],
        hi: [Math.max(...es) + WAY_BLEND_M, Math.max(...ns) + WAY_BLEND_M],
      });
    }
    this.quadList = out;
    this.quadBuckets = new Buckets();
    for (const quad of out) this.quadBuckets.add(quad, quad.lo, quad.hi);
    return out;
  }

  /** The (t, off) of a point inside segment i's quad: fraction along the segment and offset from the line. */
  private inQuad(i: number, e: number, n: number): { t: number; off: number } {
    const normals = (this.normalList ??= vertexNormals(this.line));
    const [p, q] = [this.line[i]!, this.line[i + 1]!];
    const [a, nq] = [normals[i]!, normals[i + 1]!];
    const v = [q[0] - p[0], q[1] - p[1]];
    const b = [nq[0] - a[0], nq[1] - a[1]];
    const g = this.seg[i]!;
    let t = Math.min(1, Math.max(0, ((e - p[0]) * g.ux + (n - p[1]) * g.uy) / g.len));
    let off = -(e - p[0]) * g.uy + (n - p[1]) * g.ux;
    // P = p + t v + off (a + t b): a few Newton steps from the plain projection.
    for (let k = 0; k < 4; k++) {
      const fx = p[0] + t * v[0]! + off * (a[0] + t * b[0]!) - e;
      const fy = p[1] + t * v[1]! + off * (a[1] + t * b[1]!) - n;
      const [j00, j10] = [v[0]! + off * b[0]!, v[1]! + off * b[1]!];
      const [j01, j11] = [a[0] + t * b[0]!, a[1] + t * b[1]!];
      const det = j00 * j11 - j01 * j10;
      if (Math.abs(det) < 1e-12) break;
      t -= (fx * j11 - fy * j01) / det;
      off -= (j00 * fy - j10 * fx) / det;
    }
    return { t: Math.min(1, Math.max(0, t)), off: Math.min(this.left, Math.max(-this.right, off)) };
  }

  /**
   * The height of the way's top at a point, or null where no strip lies: what paint on the road lies on. The
   * surface across the crown, and the curb's height more on the sidewalk. Where strips overlap (a junction)
   * the highest wins, so paint is above every strip there.
   */
  faceAt(e: number, n: number): number | null {
    if (this.line.length < 2) return null;
    if (e < this.lo[0] || e > this.hi[0] || n < this.lo[1] || n > this.hi[1]) return null;
    this.quads();
    let best: number | null = null;
    for (const { i, q, lo, hi } of this.quadBuckets!.at(e, n)) {
      if (e < lo[0] || e > hi[0] || n < lo[1] || n > hi[1]) continue;
      let inn = false;
      for (let k = 0; k < 4; k++) {
        const [a, b] = [q[k]!, q[(k + 1) % 4]!];
        if (a[1] > n !== b[1] > n && e < a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inn = !inn;
      }
      if (!inn) continue;
      const { t, off } = this.inQuad(i, e, n);
      const h = this.surface(this.along(i, t), off) + (Math.abs(off) > this.half ? this.curb_m : 0);
      best = best === null ? h : Math.max(best, h);
    }
    return best;
  }

  /**
   * How strongly the ground gives way at a point (1 under the strip, falling to 0 over the blend) and the height
   * it is set to. The strip is the mitered quads the strips are drawn in, so a bend has no corner the ground ignores.
   */
  sample(
    e: number,
    n: number,
    tally?: { candidates: number },
  ): { w: number; target: number; top?: number } | null {
    if (this.straight || this.line.length < 2) return null;
    if (e < this.lo[0] || e > this.hi[0] || n < this.lo[1] || n > this.hi[1]) return null;
    let inside: number | null = null;
    let deck: number | null = null;
    let near: { d: number; s: number; off: number } | null = null;
    // Each corner of a quad in (t, off): along the segment, and across it.
    const cornerTO: [number, number][] = [
      [0, -this.right],
      [1, -this.right],
      [1, this.left],
      [0, this.left],
    ];
    this.quads();
    for (const { i, q, lo, hi } of this.quadBuckets!.at(e, n)) {
      if (tally) tally.candidates++;
      if (e < lo[0] || e > hi[0] || n < lo[1] || n > hi[1]) continue;
      let inn = false;
      let d = Number.POSITIVE_INFINITY;
      let edge = { t: 0, off: 0 };
      for (let k = 0; k < 4; k++) {
        const [a, b] = [q[k]!, q[(k + 1) % 4]!];
        if (a[1] > n !== b[1] > n && e < a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inn = !inn;
        const dk = segDistance([e, n], a, b);
        if (dk < d) {
          d = dk;
          // The nearest point on this edge, as a fraction of it, read off in the quad's own (t, off).
          const [vx, vy] = [b[0] - a[0], b[1] - a[1]];
          const len2 = vx * vx + vy * vy;
          const u = len2 ? Math.min(1, Math.max(0, ((e - a[0]) * vx + (n - a[1]) * vy) / len2)) : 0;
          const [ca, cb] = [cornerTO[k]!, cornerTO[(k + 1) % 4]!];
          edge = { t: ca[0] + (cb[0] - ca[0]) * u, off: ca[1] + (cb[1] - ca[1]) * u };
        }
      }
      if (inn) {
        const { t, off } = this.inQuad(i, e, n);
        const face = this.surface(this.along(i, t), off);
        const h = face - WAY_SINK_M;
        inside = inside === null ? h : Math.min(inside, h);
        // What stands on the strip stands on its top: the curb and the sidewalk are `curb_m` above the road.
        const top = face + (Math.abs(off) > this.half ? this.curb_m : 0) + DECK_LIFT_M;
        deck = deck === null ? top : Math.max(deck, top);
        continue;
      }
      if (d >= WAY_BLEND_M || d >= (near?.d ?? Number.POSITIVE_INFINITY)) continue;
      near = { d, s: this.along(i, edge.t), off: edge.off };
    }
    if (inside !== null) return { w: 1, target: inside, ...(deck !== null ? { top: deck } : {}) };
    if (!near) return null;
    return { w: 1 - near.d / WAY_BLEND_M, target: this.surface(near.s, near.off) - WAY_SINK_M };
  }

  /**
   * Whether the way shapes the land anywhere in a square: it reaches a segment's strip or its blend. Tested
   * against each segment's own box, not the whole line's, so a long diagonal road does not hold back the
   * coarse pieces over the empty land beside it. A straight way (a bridge) leaves the land alone.
   */
  touches(min: Pt, max: Pt): boolean {
    if (this.straight || this.line.length < 2) return false;
    return this.quads().some(
      ({ lo, hi }) => !(max[0] < lo[0] || min[0] > hi[0] || max[1] < lo[1] || min[1] > hi[1]),
    );
  }

  /** Convex pieces of the strip's outline, from the same mitered quads the strips are drawn in. */
  footprint(): Pt[][] {
    if (this.straight || this.line.length < 2) return [];
    const normals = vertexNormals(this.line);
    const out: Pt[][] = [];
    for (let i = 0; i + 1 < this.line.length; i++) {
      const [p, q] = [this.line[i]!, this.line[i + 1]!];
      if (this.seg[i]!.len < MIN_SEGMENT_M) continue;
      const [np, nq] = [normals[i]!, normals[i + 1]!];
      const at = (v: Pt, nv: Pt, off: number): Pt => [v[0] + nv[0] * off, v[1] + nv[1] * off];
      const quad = [
        at(p, np, -this.right),
        at(q, nq, -this.right),
        at(q, nq, this.left),
        at(p, np, this.left),
      ];
      const turns = quad.map((a, k) => {
        const [b, c] = [quad[(k + 1) % 4]!, quad[(k + 2) % 4]!];
        return Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
      });
      const convex = turns.every((t) => t >= 0) || turns.every((t) => t <= 0);
      if (convex) out.push(quad);
      else out.push([quad[0]!, quad[1]!, quad[2]!], [quad[0]!, quad[2]!, quad[3]!]);
    }
    return out;
  }
}
