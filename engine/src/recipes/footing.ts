// Where a building stands on sloping ground: its floor at the ground under the front door, and a foundation
// carried down from there to the ground all round it, so no wall floats and none shows a gap. Pure.
import type { Pt } from "../ground";

export type Heights = (e: number, n: number) => number;

/** The point of a footprint nearest its front: the middle of the stretch furthest along the facing, or the centre with none. */
export function frontPoint(ring: readonly Pt[], bearingDeg: unknown): Pt {
  const pts =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cn = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  if (typeof bearingDeg !== "number" || !Number.isFinite(bearingDeg)) return [cx, cn];
  const d: Pt = [Math.sin((bearingDeg * Math.PI) / 180), Math.cos((bearingDeg * Math.PI) / 180)];
  const dot = (p: Pt) => p[0] * d[0] + p[1] * d[1];
  const far = Math.max(...pts.map(dot));
  const front = pts.filter((p) => dot(p) > far - 0.3);
  return [
    front.reduce((s, p) => s + p[0], 0) / front.length,
    front.reduce((s, p) => s + p[1], 0) / front.length,
  ];
}

/** A door of the building: where it is on the footprint (town metres) and the way it faces, degrees from north. */
export interface Door {
  at: Pt;
  bearing_deg: number | null;
}

/** The ground is read at columns about this far apart along a front, metres. */
const COLUMN_M = 1.5;
/**
 * How far either way of a door its front is read, metres: far enough past a smoothed drive (about 4 m either side
 * of its middle) that a door beside one still has ground clear of it on each side.
 */
const REACH_M = 9;
/** A front is first read this far either way; it is read out to REACH_M only where a real trough lies within this. */
const NEAR_M = 6;
/**
 * Ground at a place that is lower than the level of its two sides by no more than this is a bend in the land,
 * not a dip, and the place keeps its own height, metres.
 */
const BEND_M = 0.3;

/**
 * The height of the ground at `at`, read from columns across the front along `side` (unit, metres from `at`).
 * A drive or dip only ever lowers the ground, so the line through the highest column on each side (the nearer on
 * a tie, so mirror-image land gives the same) is the ground without the dip: a plain slope gives back exactly
 * its height at `at`. Land that merely bends (a rising yard, a gentle hollow) is no deeper than BEND_M under
 * that line and keeps the height at `at`; so does a front with columns on one side only.
 */
function levelAcross(
  ground: Heights,
  at: Pt,
  side: Pt,
  offsets: readonly number[],
  wider?: readonly number[],
): number {
  const wall = ground(at[0], at[1]);
  const cols = offsets.map((o) => ({ o, z: ground(at[0] + side[0] * o, at[1] + side[1] * o) }));
  const best = (sign: number) => {
    let top: { o: number; z: number } | undefined;
    for (const c of cols) {
      if (c.o * sign <= 1e-9) continue;
      if (!top || c.z > top.z + 1e-9 || (Math.abs(c.z - top.z) <= 1e-9 && Math.abs(c.o) < Math.abs(top.o)))
        top = c;
    }
    return top;
  };
  const [lo, hi] = [best(-1), best(1)];
  if (!lo || !hi) return wall;
  const lineAt = (o: number) => lo.z + ((hi.z - lo.z) * (o - lo.o)) / (hi.o - lo.o);
  // A column well off the chord shows a drive: one below it (a trough), or one strictly between the two highest columns above it
  // (the bank out of a trough). A column past either end is not read against the chord, which only extrapolates there.
  if (
    wider &&
    cols.some((c) => lineAt(c.o) - c.z > BEND_M || (c.o > lo.o && c.o < hi.o && c.z - lineAt(c.o) > BEND_M))
  )
    return levelAcross(ground, at, side, wider);
  const line = lineAt(0);
  return line - wall > BEND_M ? line : wall;
}

/** Columns from `lo` to `hi`, evenly spaced about COLUMN_M apart and always taking both ends. */
const range = (lo: number, hi: number) => {
  const n = Math.max(1, Math.round((hi - lo) / COLUMN_M));
  return Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
};

/** The ground round a footprint is read this far out from it, a point every RING_STEP_M along it, metres. */
const RING_OUT_M = 1.5;
const RING_STEP_M = 1;

/** The middle (median) height of the ground RING_OUT_M out all round the footprint. */
function ringMedian(ring: readonly Pt[], ground: Heights): number | undefined {
  let area = 0;
  for (let i = 0; i + 1 < ring.length; i++)
    area += ring[i]![0] * ring[i + 1]![1] - ring[i + 1]![0] * ring[i]![1];
  if (!Number.isFinite(area) || area === 0) return undefined;
  const turn = area > 0 ? 1 : -1;
  const hs: number[] = [];
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const nx = (turn * (b[1] - a[1])) / len;
    const nn = (-turn * (b[0] - a[0])) / len;
    const parts = Math.max(1, Math.round(len / RING_STEP_M));
    for (let k = 0; k < parts; k++) {
      const t = (k + 0.5) / parts;
      hs.push(ground(a[0] + (b[0] - a[0]) * t + nx * RING_OUT_M, a[1] + (b[1] - a[1]) * t + nn * RING_OUT_M));
    }
  }
  if (!hs.length) return undefined;
  hs.sort((x, y) => x - y);
  const m = hs.length >> 1;
  return hs.length % 2 ? hs[m]! : (hs[m - 1]! + hs[m]!) / 2;
}

/**
 * The lifted floor, held to the middle ground round the house: where the ground at the place is already at or above that
 * the floor stays at the place's ground, and otherwise it may not go above it.
 */
function held(lifted: number, wall: number, middle: number | undefined): number {
  if (middle === undefined || wall >= middle) return wall;
  return Math.min(lifted, middle);
}

/**
 * The ground a front door is reached from: the ground across the front either side of it, with a drive sunk
 * beside the door (smoothed into the ground at its wall) taken out. A door that faces nowhere has only the
 * ground at its place.
 */
function doorGround(d: Door, ground: Heights, middle: number | undefined): number {
  const b = d.bearing_deg;
  if (b === null || !Number.isFinite(b)) return ground(d.at[0], d.at[1]);
  const side: Pt = [Math.cos((b * Math.PI) / 180), -Math.sin((b * Math.PI) / 180)];
  const lifted = levelAcross(ground, d.at, side, range(-NEAR_M, NEAR_M), range(-REACH_M, REACH_M));
  return held(lifted, ground(d.at[0], d.at[1]), middle);
}

/**
 * The floor of a building with no known door: the level of the ground across its front, so one dip against the
 * wall cannot pull it down.
 */
function frontGround(ring: readonly Pt[], bearingDeg: unknown, ground: Heights): number {
  const mid = frontPoint(ring, bearingDeg);
  if (typeof bearingDeg !== "number" || !Number.isFinite(bearingDeg)) return ground(mid[0], mid[1]);
  const side: Pt = [Math.cos((bearingDeg * Math.PI) / 180), -Math.sin((bearingDeg * Math.PI) / 180)];
  const along = ring.map((p) => p[0] * side[0] + p[1] * side[1]);
  const m = mid[0] * side[0] + mid[1] * side[1];
  const lifted = levelAcross(ground, mid, side, range(Math.min(...along) - m, Math.max(...along) - m));
  return held(lifted, ground(mid[0], mid[1]), ringMedian(ring, ground));
}

/** A skirt node every this far along the footprint, metres. */
const STEP_M = 2;
/** Samples this far apart find an opening's ends along a stretch, then each end is found to a millimetre. */
const PROBE_M = 0.1;

/** The parts of a stretch with no opening, as [s0, s1] along it. */
function closedSpans(a: Pt, b: Pt, open: (e: number, n: number) => boolean): [number, number][] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / PROBE_M));
  const gap = (s: number) => open(a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s);
  const edge = (lo: number, hi: number) => {
    // `lo` and `hi` differ in openness; the end is between them.
    const was = gap(lo);
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      if (gap(mid) === was) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const out: [number, number][] = [];
  let start: number | null = gap(0) ? null : 0;
  for (let i = 1; i <= n; i++) {
    const [s0, s1] = [(i - 1) / n, i / n];
    const [g0, g1] = [gap(s0), gap(s1)];
    if (g0 === g1) continue;
    const at = edge(s0, s1);
    if (g1) {
      if (start !== null) out.push([start, at]);
      start = null;
    } else start = at;
  }
  if (start !== null) out.push([start, 1]);
  return out.filter(([x, y]) => y - x > 1e-6);
}

/** The foundation reaches this far above the floor, so it overlaps the wall it carries on. */
const LAP_M = 0.02;

export interface Footing {
  /** Floor height: the ground its front door is reached from. */
  y: number;
  /** The foundation: triangles [e, h, -n], from the floor down to the ground where the ground is lower. */
  skirt: number[];
  /** The lowest ground round the footprint. */
  lowest: number;
}

/** The footprint with its last side run back to its first corner. */
function closedRing(outline: readonly Pt[]): readonly Pt[] {
  const first = outline[0];
  const last = outline.at(-1);
  return first && last && (first[0] !== last[0] || first[1] !== last[1]) ? [...outline, first] : outline;
}

/**
 * The floor height of a building: `floor` where something else already stood it on the ground, else the ground
 * under its doors, else across its front. The cheap half of `footing`: no foundation is made.
 */
export function floorOf(
  outline: readonly Pt[],
  bearingDeg: unknown,
  ground: Heights,
  floor?: number,
  doors?: readonly Door[],
): number {
  const ring = closedRing(outline);
  const known = doors?.filter((d) => Number.isFinite(d.at[0]) && Number.isFinite(d.at[1])) ?? [];
  const middle = floor === undefined && known.length ? ringMedian(ring, ground) : undefined;
  return (
    floor ??
    (known.length
      ? known.reduce((t, d) => t + doorGround(d, ground, middle), 0) / known.length
      : frontGround(ring, bearingDeg, ground))
  );
}

/**
 * The foundation of a building whose floor is at `y`: triangles from the floor down to the ground where the ground
 * is lower. `open` says where the footprint has an opening (a garage under the house) that none is carried across.
 * The costly half of `footing`, so a page can build it after its first frame.
 */
export function skirtOf(
  outline: readonly Pt[],
  y: number,
  ground: Heights,
  open?: (e: number, n: number) => boolean,
): { skirt: number[]; lowest: number } {
  const ring = closedRing(outline);
  const skirt: number[] = [];
  let lowest = y;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const parts = Math.max(1, Math.ceil(len / STEP_M));
    let prev: { p: Pt; g: number } | null = null;
    for (let k = 0; k <= parts; k++) {
      const p: Pt = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts];
      const g = ground(p[0], p[1]);
      lowest = Math.min(lowest, g);
      if (prev) {
        const tb = y + LAP_M;
        // The foundation stops where the opening begins, not at the node before it.
        const spans = open ? closedSpans(prev.p, p, open) : [[0, 1] as [number, number]];
        for (const [s0, s1] of spans) {
          const A: Pt = [prev.p[0] + (p[0] - prev.p[0]) * s0, prev.p[1] + (p[1] - prev.p[1]) * s0];
          const B: Pt = [prev.p[0] + (p[0] - prev.p[0]) * s1, prev.p[1] + (p[1] - prev.p[1]) * s1];
          const [ba, bb] = [
            Math.min(s0 === 0 ? prev.g : ground(A[0], A[1]), y),
            Math.min(s1 === 1 ? g : ground(B[0], B[1]), y),
          ];
          // Only where the ground is lower than the floor is there anything to carry down.
          if (ba < y || bb < y) {
            skirt.push(A[0], tb, -A[1], A[0], ba, -A[1], B[0], bb, -B[1]);
            skirt.push(A[0], tb, -A[1], B[0], bb, -B[1], B[0], tb, -B[1]);
          }
        }
      }
      prev = { p, g };
    }
  }
  return { skirt, lowest };
}

/** `floor` fixes the floor height where something else already stood the building on the ground. */
export function footing(
  outline: readonly Pt[],
  bearingDeg: unknown,
  ground: Heights,
  floor?: number,
  open?: (e: number, n: number) => boolean,
  doors?: readonly Door[],
): Footing {
  const y = floorOf(outline, bearingDeg, ground, floor, doors);
  return { y, ...skirtOf(outline, y, ground, open) };
}
