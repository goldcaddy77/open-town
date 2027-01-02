// A road, curb and sidewalk as one smooth strip of land: its own height along its length (the ground under the
// centreline, smoothed), a tilt across it, and a slight crown. The ground gives way to it: under the strip and
// 1.5 m beside it the ground is set a few centimetres lower and blended back to the scan. See docs/ground.md.
// Pure geometry, no three.js.

import type { Corner } from "./corner";
import { insideSimple, MIN_SEGMENT_M, vertexNormals } from "./driveway";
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
/** The curb's width, metres. */
export const CURB_W_M = 0.15;
/** The land under a sidewalk lies this far below the sidewalk's lowest top (the curb and the strips' lift, 1 cm), metres, so the lawn beside it meets its top. */
export const WALK_SINK_M = 0.005;
/** The strips ride this far above the way's surface (their own lift, about), so what stands on them does not sink, metres. */
export const DECK_LIFT_M = 0.01;
/** Past the road a way lies on, its crown comes back over this distance, metres. */
const FOLLOW_FADE_M = WAY_NODE_M;
/** Past a road that crosses it, a way comes back to its own height over this distance, metres. */
const CROSS_EASE_M = 12;
/** Steepest cross slope a way takes from the ground, metres per metre. */
const MAX_TILT = 0.1;
/** A road's footprint for cutting what crosses it is this much narrower than its surface, so a cut end lies under the road and shows no edge, metres. */
export const ROAD_INSET_M = 0.02;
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
  /**
   * The unit left normal at the line's first and last vertex, where it meets the next piece of the same street: both
   * pieces take the same one, so their strips share one mitered edge and no wedge opens between them.
   */
  endNormals?: { start?: Pt; end?: Pt };
  /**
   * Where a side street runs onto another road: the other road's surface height at a point, or null off it. From each end
   * the way's centreline takes that height at every node it reaches while the road is under it, so the two surfaces are one there.
   */
  follow?: { start?: (e: number, n: number) => Under | null; end?: (e: number, n: number) => Under | null };
  /**
   * Roads that cross this one along its length: each gives its surface height at a point, or null where it does not lie
   * under it. The way takes that height across the whole crossing, so both roads share one surface there, or leaves the
   * crossing alone where the two lie more than `overpass_m` apart at its middle (an overpass).
   */
  over?: { overpass_m: number; roads: readonly ((e: number, n: number) => Under | null)[] };
}

/** Another road's surface height at a point, and how much of it is that road's crown (the rest is its uncrowned height). */
export interface Under {
  h: number;
  crown: number;
}

/** Where the way lies on a crowned road its curb meets the road's edge: the crest sag is halved, the crown drop is whole. */
function meetHeight(m: Under, l: Under, r: Under): number {
  const [u, ul, ur] = [m.h - m.crown, l.h - l.crown, r.h - r.crown];
  return (u + Math.min(u, (ul + ur) / 2)) / 2 + Math.min(m.crown, (l.crown + r.crown) / 2);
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
  lo: Pt;
  hi: Pt;
  /** Whether the surface is level everywhere (a town with no heights): strips need no steps. */
  readonly level: boolean;
  private readonly nodes: { s: number; c: number; tilt: number }[] = [];
  private readonly seg: { len: number; ux: number; uy: number }[] = [];
  private quadList: { i: number; q: Pt[]; lo: Pt; hi: Pt }[] | null = null;
  private quadBuckets: Buckets<{ i: number; q: Pt[]; lo: Pt; hi: Pt }> | null = null;
  /** Unit left normal at each vertex: the mean direction of its two segments, but for an end that meets another piece. */
  readonly normals: Pt[];
  /** How far along the way, from each end, it lies on the road it runs onto and takes that road's height (no crown there). */
  private readonly followReach = { start: -1, end: -1 };
  /** The stretches (arclength from, to) where the way lies on a road that crosses it, and takes that road's height (no crown there). */
  private readonly lies: [number, number][] = [];
  /**
   * The corners this way takes part in (set by `roadWays` once every way is made): each rounds the curb where this way's
   * sidewalk meets another street's. The ground is open under, and gives way to, every one of them.
   */
  corners: readonly Corner[] = [];
  /** The corners among them whose hole in the ground this way holds (each corner's is held once). */
  holds: readonly Corner[] = [];
  /** Whether the line's first and last vertex meet another piece of the same street: no face closes the end. */
  readonly joinedStart: boolean;
  readonly joinedEnd: boolean;

  constructor(input: WayInput, base: (e: number, n: number) => number) {
    this.line = input.line;
    this.half = input.half;
    this.left = Math.max(input.left, input.half);
    this.right = Math.max(input.right, input.half);
    this.crown_m = input.crown_m;
    this.curb_m = input.curb_m ?? CURB_HEIGHT_M;
    this.straight = !!input.straight;
    this.normals = vertexNormals(this.line);
    this.joinedStart = !!input.endNormals?.start;
    this.joinedEnd = !!input.endNormals?.end;
    if (input.endNormals?.start && this.normals.length) this.normals[0] = input.endNormals.start;
    if (input.endNormals?.end && this.normals.length)
      this.normals[this.normals.length - 1] = input.endNormals.end;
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
        const { p, n: along } = this.frameAt(s);
        // The ends that meet another piece of the street are measured across its one shared normal, so both read one tilt.
        const n =
          k === 0 && this.joinedStart
            ? this.normals[0]!
            : k === count && this.joinedEnd
              ? this.normals.at(-1)!
              : along;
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
      // A side street takes the height of the road it runs onto, at each node the road is under.
      const own = smooth.map((x) => x.c);
      const followed = smooth.map(() => false);
      const follow = (
        order: number[],
        at: ((e: number, n: number) => Under | null) | undefined,
        end: "start" | "end",
      ) => {
        if (!at) return;
        for (const k of order) {
          const { p, n } = this.frameAt(smooth[k]!.s);
          const h = at(p[0], p[1]);
          if (h === null) return;
          this.followReach[end] = end === "start" ? smooth[k]!.s : this.total - smooth[k]!.s;
          followed[k] = true;
          smooth[k]!.c = h.h;
          // Across the way, the other road's own slope there, read at the way's edges and, failing that, a metre out.
          for (const d of [this.half, 1]) {
            const [l, r] = [at(p[0] + n[0] * d, p[1] + n[1] * d), at(p[0] - n[0] * d, p[1] - n[1] * d)];
            if (l === null || r === null) continue;
            smooth[k]!.tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, (l.h - r.h) / (2 * d)));
            // Where the other road is crowned the way is level with its edges there, not its crest: its curb meets the road.
            smooth[k]!.c = meetHeight(h, l, r);
            break;
          }
        }
      };
      const idx = smooth.map((_, k) => k);
      follow(idx, input.follow?.start, "start");
      follow([...idx].reverse(), input.follow?.end, "end");
      this.easeFollow(smooth, own, followed);
      if (input.over) this.cross(smooth, input.over, followed);
      this.nodes.push(...this.keep(smooth));
    }
    this.level =
      this.crown_m === 0 &&
      this.nodes.every((n) => Math.abs(n.c - this.nodes[0]!.c) < 0.001 && Math.abs(n.tilt) < 1e-4);
  }

  /**
   * Past the road a way runs onto, it comes back to its own height over `CROSS_EASE_M`, as it does past a road that
   * crosses it: a side street that drops down a bank just outside the main street's sidewalk does not step at the first node beyond.
   */
  private easeFollow(
    nodes: { s: number; c: number; tilt: number }[],
    own: readonly number[],
    followed: readonly boolean[],
  ): void {
    for (const dir of [1, -1]) {
      // The last node held from the end the walk starts at: the edge the ease leaves from.
      const order = dir > 0 ? nodes.map((_, k) => k) : nodes.map((_, k) => nodes.length - 1 - k);
      let edge = -1;
      for (const k of order) {
        if (!followed[k]) break;
        edge = k;
      }
      if (edge < 0) continue;
      const lift = nodes[edge]!.c - own[edge]!;
      for (let k = edge + dir; k >= 0 && k < nodes.length && !followed[k]; k += dir) {
        const d = Math.abs(nodes[k]!.s - nodes[edge]!.s);
        if (d >= CROSS_EASE_M) break;
        const t = 1 - d / CROSS_EASE_M;
        nodes[k]!.c = own[k]! + lift * t * t * (3 - 2 * t);
      }
    }
  }

  /**
   * Lays the way on the roads that cross it. A crossing is judged once, at its middle: judged node by node, a bank
   * beside the crossed road let the way drop under that road's own edge and left a wall across the mouth. Past each side
   * the way runs on from the crossed road's height and eases back to its own.
   */
  private cross(
    nodes: { s: number; c: number; tilt: number }[],
    over: NonNullable<WayInput["over"]>,
    followed: readonly boolean[],
  ): void {
    const own = nodes.map((x) => x.c);
    // The nodes a road it ends on holds keep its height: a crossing does not move them.
    const held = [...followed];
    const runs: [number, number][] = [];
    for (const at of over.roads) {
      const under = nodes.map(({ s }) => {
        const { p } = this.frameAt(s);
        return at(p[0], p[1]);
      });
      for (let a = 0; a < nodes.length; a++) {
        if (!under[a]) continue;
        let b = a;
        while (b + 1 < nodes.length && under[b + 1]) b++;
        const mid = (a + b) >> 1;
        if (Math.abs(under[mid]!.h - own[mid]!) <= over.overpass_m) {
          for (let k = a; k <= b; k++) {
            if (held[k]) continue;
            held[k] = true;
            const { p, n } = this.frameAt(nodes[k]!.s);
            nodes[k]!.c = under[k]!.h;
            for (const d of [this.half, 1]) {
              const [l, r] = [at(p[0] + n[0] * d, p[1] + n[1] * d), at(p[0] - n[0] * d, p[1] - n[1] * d)];
              if (!l || !r) continue;
              nodes[k]!.tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, (l.h - r.h) / (2 * d)));
              nodes[k]!.c = meetHeight(under[k]!, l, r);
              break;
            }
          }
          runs.push([a, b]);
          this.lies.push([nodes[a]!.s, nodes[b]!.s]);
        }
        a = b;
      }
    }
    // How far the crossed road lifts or lowers the way at each side, faded out along it. Of two crossings in reach the nearer counts.
    const reach = nodes.map(() => CROSS_EASE_M);
    for (const [a, b] of runs)
      for (const [edge, dir] of [
        [a, -1],
        [b, 1],
      ] as const) {
        const lift = nodes[edge]!.c - own[edge]!;
        for (let k = edge + dir; k >= 0 && k < nodes.length && !held[k]; k += dir) {
          const d = Math.abs(nodes[k]!.s - nodes[edge]!.s);
          if (d >= reach[k]!) break;
          reach[k] = d;
          const t = 1 - d / CROSS_EASE_M;
          nodes[k]!.c = own[k]! + lift * t * t * (3 - 2 * t);
        }
      }
  }

  /** Takes in the corners this way is part of, and widens its box to hold them (the ground looks a way up by its box). */
  setCorners(all: readonly Corner[], holds: readonly Corner[]): void {
    this.corners = all;
    this.holds = holds;
    for (const c of all) {
      this.lo = [Math.min(this.lo[0], c.lo[0] - WAY_BLEND_M), Math.min(this.lo[1], c.lo[1] - WAY_BLEND_M)];
      this.hi = [Math.max(this.hi[0], c.hi[0] + WAY_BLEND_M), Math.max(this.hi[1], c.hi[1] + WAY_BLEND_M)];
    }
  }

  /** The surface height at a point read across segment `i` (its nearest place on the strip), sidewalk and all, as the corner's edges meet it. */
  surfaceNear(i: number, e: number, n: number): number {
    const { t, off } = this.inQuad(i, e, n);
    return this.surface(this.along(i, t), off);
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
      // The crown, which fades where the way lies on another road, is a height too.
      const crown = (n: { s: number }) => this.crown_m * this.crownScale(n.s);
      const dk = crown(m) - (crown(x) + (crown(y) - crown(x)) * f);
      return Math.max(Math.abs(dc - dt * this.right), Math.abs(dc + dt * this.left), Math.abs(dc + dk));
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
    const crown =
      Math.abs(off) < this.half ? this.crown_m * this.crownScale(s) * (1 - (off / this.half) ** 2) : 0;
    return c + tilt * o + crown;
  }

  /**
   * The strip's height at a point under it (the lowest where pieces overlap, as `sample` has it) and the crown part of it,
   * or null off the strip. Not on the ground's path: only the roads that lie on one another ask.
   */
  under(e: number, n: number): Under | null {
    if (this.straight || this.line.length < 2) return null;
    if (e < this.lo[0] || e > this.hi[0] || n < this.lo[1] || n > this.hi[1]) return null;
    this.quads();
    let best: Under | null = null;
    for (const { i, q, lo, hi } of this.quadBuckets!.at(e, n)) {
      if (e < lo[0] || e > hi[0] || n < lo[1] || n > hi[1]) continue;
      let inn = false;
      for (let k = 0; k < 4; k++) {
        const [a, b] = [q[k]!, q[(k + 1) % 4]!];
        if (a[1] > n !== b[1] > n && e < a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inn = !inn;
      }
      if (!inn) continue;
      const { t, off } = this.inQuad(i, e, n);
      const s = this.along(i, t);
      const h = this.surface(s, off) - WAY_SINK_M;
      if (best && best.h <= h) continue;
      const crown =
        Math.abs(off) < this.half ? this.crown_m * this.crownScale(s) * (1 - (off / this.half) ** 2) : 0;
      best = { h, crown };
    }
    return best;
  }

  /** The crown's share at arclength `s`: none where the way lies on the road it runs onto, full `FOLLOW_FADE_M` beyond. */
  private crownScale(s: number): number {
    let k = 1;
    for (const [reach, d] of [
      [this.followReach.start, s],
      [this.followReach.end, this.total - s],
    ] as const)
      if (reach >= 0) k = Math.min(k, Math.max(0, Math.min(1, (d - reach) / FOLLOW_FADE_M)));
    for (const [a, b] of this.lies) k = Math.min(k, Math.min(1, Math.max(0, a - s, s - b) / FOLLOW_FADE_M));
    return k;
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
    const normals = this.normals;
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
    const normals = this.normals;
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
        const h = this.landAt(face, off);
        inside = inside === null ? h : Math.min(inside, h);
        // What stands on the strip stands on its top: the curb and the sidewalk are `curb_m` above the road.
        const top = face + (Math.abs(off) > this.half ? this.curb_m : 0) + DECK_LIFT_M;
        deck = deck === null ? top : Math.max(deck, top);
        continue;
      }
      if (d >= WAY_BLEND_M || d >= (near?.d ?? Number.POSITIVE_INFINITY)) continue;
      near = { d, s: this.along(i, edge.t), off: edge.off };
    }
    let own: { w: number; target: number; top?: number } | null = null;
    if (inside !== null) own = { w: 1, target: inside, ...(deck !== null ? { top: deck } : {}) };
    else if (near)
      own = { w: 1 - near.d / WAY_BLEND_M, target: this.landAt(this.surface(near.s, near.off), near.off) };
    // A corner's own surface replaces the strips' where they overlap, and its edge blends like theirs.
    for (const c of this.corners) {
      const s = c.sample(e, n);
      if (s && (!own || s.w >= 1 || s.w > own.w)) own = s;
    }
    return own;
  }

  /**
   * Where the land lies under a strip at offset `off` whose surface is `face`: a little under the road, and a little
   * under the sidewalk's top, so the lawn beside a sidewalk is level with it and blends back to the scan from there.
   * The curb stands on the side that has a sidewalk only: a side with none is road height to its edge.
   */
  private landAt(face: number, off: number): number {
    const up = Math.min(1, Math.max(0, (Math.abs(off) - this.half) / CURB_W_M));
    return face - WAY_SINK_M + up * (this.curb_m + DECK_LIFT_M + WAY_SINK_M - WALK_SINK_M);
  }

  /**
   * Whether the way shapes the land anywhere in a square: it reaches a segment's strip or its blend. Tested
   * against each segment's own box, not the whole line's, so a long diagonal road does not hold back the
   * coarse pieces over the empty land beside it. A straight way (a bridge) leaves the land alone.
   */
  touches(min: Pt, max: Pt): boolean {
    if (this.straight || this.line.length < 2) return false;
    const hit = ({ lo, hi }: { lo: Pt; hi: Pt }) =>
      !(max[0] < lo[0] || min[0] > hi[0] || max[1] < lo[1] || min[1] > hi[1]);
    return this.quads().some(hit) || this.corners.some((c) => c.touches(min, max));
  }

  /** Whether a point lies in the way's mitered strip in plan view, a straight way (a bridge deck) as well. */
  covers(e: number, n: number): boolean {
    if (this.line.length < 2) return false;
    return this.quads().some(({ q, lo, hi }) => {
      const pad = WAY_BLEND_M;
      return (
        e >= lo[0] + pad && e <= hi[0] - pad && n >= lo[1] + pad && n <= hi[1] - pad && insideSimple(q, e, n)
      );
    });
  }

  /** Convex pieces of the strip's outline, from the same mitered quads the strips are drawn in. */
  footprint(roadOnly = false): Pt[][] {
    if (this.straight || this.line.length < 2) return [];
    const out: Pt[][] = [];
    for (let i = 0; i + 1 < this.line.length; i++) out.push(...this.footprintOf(i, roadOnly));
    // The corners this way holds: their round sidewalk reaches past the strips' own corner.
    if (!roadOnly) for (const c of this.holds) out.push(...c.holes);
    return out;
  }

  /** The convex pieces of segment `i`'s outline (none where the segment is too short to draw). */
  footprintOf(i: number, roadOnly = false): Pt[][] {
    if (this.straight || this.line.length < 2 || this.seg[i]!.len < MIN_SEGMENT_M) return [];
    const [right, left] = roadOnly
      ? [this.half - ROAD_INSET_M, this.half - ROAD_INSET_M]
      : [this.right, this.left];
    const [p, q] = [this.line[i]!, this.line[i + 1]!];
    const [np, nq] = [this.normals[i]!, this.normals[i + 1]!];
    const at = (v: Pt, nv: Pt, off: number): Pt => [v[0] + nv[0] * off, v[1] + nv[1] * off];
    // Across the strip's cut ends, where the land rises over the curb to the sidewalk, the outline has a vertex at each end of
    // the rise (on the same straight edge), so the ground beside the end holds the bend and meets the strip's end there.
    const rise = roadOnly
      ? []
      : [
          ...(right > this.half ? [-this.half - CURB_W_M, -this.half] : []),
          ...(left > this.half ? [this.half, this.half + CURB_W_M] : []),
        ];
    const quad = [at(p, np, -right), at(q, nq, -right), at(q, nq, left), at(p, np, left)];
    const atQ = rise.map((off) => at(q, nq, off));
    const atP = rise.map((off) => at(p, np, off)).reverse();
    // Along each outer edge, a vertex at every height node: the land there follows the strip's edge, which bends at them.
    const nodes = roadOnly ? [] : this.bends(i, 0, 1);
    const along = (t: number, off: number): Pt => [
      p[0] + (q[0] - p[0]) * t + (np[0] + (nq[0] - np[0]) * t) * off,
      p[1] + (q[1] - p[1]) * t + (np[1] + (nq[1] - np[1]) * t) * off,
    ];
    const onRight = nodes.map((t) => along(t, -right));
    const onLeft = nodes.map((t) => along(t, left)).reverse();
    const turns = quad.map((a, k) => {
      const [b, c] = [quad[(k + 1) % 4]!, quad[(k + 2) % 4]!];
      return Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
    });
    const convex = turns.every((t) => t >= 0) || turns.every((t) => t <= 0);
    if (convex) return [[quad[0]!, ...onRight, quad[1]!, ...atQ, quad[2]!, ...onLeft, quad[3]!, ...atP]];
    return [
      [quad[0]!, ...onRight, quad[1]!, ...atQ, quad[2]!],
      [quad[0]!, quad[2]!, ...onLeft, quad[3]!, ...atP],
    ];
  }
}
