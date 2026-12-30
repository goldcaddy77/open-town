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
  /** Floor height: the ground under the front door. */
  y: number;
  /** The foundation: triangles [e, h, -n], from the floor down to the ground where the ground is lower. */
  skirt: number[];
  /** The lowest ground round the footprint. */
  lowest: number;
}

/**
 * `floor` fixes the floor height where something else already stood the building on the ground. `open` says
 * where the footprint has an opening (a garage under the house) that no foundation is carried across.
 */
export function footing(
  outline: readonly Pt[],
  bearingDeg: unknown,
  ground: Heights,
  floor?: number,
  open?: (e: number, n: number) => boolean,
): Footing {
  const door = frontPoint(outline, bearingDeg);
  const first = outline[0];
  const last = outline.at(-1);
  // Open or closed, the footprint's last side runs back to its first corner.
  const ring =
    first && last && (first[0] !== last[0] || first[1] !== last[1]) ? [...outline, first] : outline;
  const y = floor ?? ground(door[0], door[1]);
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
  return { y, skirt, lowest };
}
