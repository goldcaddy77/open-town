// Which way a building's front faces. The raw bearing toward the nearest road is taken in metres
// (never in degrees of longitude and latitude, which skew it); the front is then snapped to the
// longest run of footprint wall that looks toward that road, so doors and walks sit square to it.
// Pure: the resolver supplies the footprint ring and the roads in local metres (east, north).
import type { NearRoad } from "./entrances";

type Pt = [number, number];

const RAD = Math.PI / 180;
/** A wall faces the street when its outward normal is within this many degrees of the road bearing. */
const FACING_LIMIT_DEG = 45;
/** Only when no wall is that square to the road (a chamfered or irregular footprint) is this looser limit used. */
const FACING_FALLBACK_DEG = 60;
/** Consecutive walls turning less than this are one run (a wall drawn as several nearly straight edges). */
const RUN_TURN_DEG = 3;
const MIN_WALL_M = 0.5;

const mod360 = (d: number) => ((d % 360) + 360) % 360;
/** Smallest angle between two bearings, degrees in [0, 180]. */
const gap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** True bearing from a point to the nearest road line, in metres; null with no road. */
export function roadBearing(from: Pt, roads: Pick<NearRoad, "line">[]): number | null {
  let best: { d: number; to: Pt } | null = null;
  for (const r of roads)
    for (let i = 0; i + 1 < r.line.length; i++) {
      const a = r.line[i]!;
      const b = r.line[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t =
        len2 === 0 ? 0 : Math.max(0, Math.min(1, ((from[0] - a[0]) * dx + (from[1] - a[1]) * dy) / len2));
      const to: Pt = [a[0] + dx * t, a[1] + dy * t];
      const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (!best || d < best.d) best = { d, to };
    }
  if (!best || best.d < 1e-6) return null;
  return mod360(Math.atan2(best.to[0] - from[0], best.to[1] - from[1]) / RAD);
}

/** Middle of a ring's area (falls back to the mean of its corners for a degenerate ring). */
export function ringCentre(ring: Pt[]): Pt {
  const pts =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const w = p[0] * q[1] - q[0] * p[1];
    a += w;
    cx += (p[0] + q[0]) * w;
    cy += (p[1] + q[1]) * w;
  }
  if (Math.abs(a) < 1e-9)
    return [
      pts.reduce((t, p) => t + p[0], 0) / (pts.length || 1),
      pts.reduce((t, p) => t + p[1], 0) / (pts.length || 1),
    ];
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * The bearing of the longest run of wall that faces `raw` (within 45 degrees, else 60), as the wall's own
 * outward normal. Null when the ring has no such wall; the caller then keeps the raw bearing.
 */
export function snapFront(ring: Pt[], raw: number): number | null {
  const pts =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  const n = pts.length;
  if (n < 3) return null;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % n]!;
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (Math.abs(area) < 1e-9) return null;
  // Outward normal of edge p->q (east, north): to the right of p->q for a counter-clockwise ring
  // (area > 0), to the left of it for a clockwise one.
  const sign = area > 0 ? 1 : -1;
  const edges = pts.flatMap((p, i) => {
    const q = pts[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < MIN_WALL_M) return [];
    const nx = (sign * (q[1] - p[1])) / len;
    const ny = (-sign * (q[0] - p[0])) / len;
    return [{ len, bearing: mod360(Math.atan2(nx, ny) / RAD), nx, ny }];
  });
  // Join consecutive edges that run on straight into one wall.
  // Each edge is compared with the run's first edge, so a gentle curve cannot chain into one wall.
  const runs: { len: number; nx: number; ny: number; start: number }[] = [];
  for (const e of edges) {
    const last = runs.at(-1);
    if (last && gap(last.start, e.bearing) < RUN_TURN_DEG) {
      last.len += e.len;
      last.nx += e.nx * e.len;
      last.ny += e.ny * e.len;
    } else
      runs.push({
        len: e.len,
        nx: e.nx * e.len,
        ny: e.ny * e.len,
        start: e.bearing,
      });
  }
  const first = runs[0];
  const tail = runs.at(-1);
  if (runs.length > 1 && first && tail && edges.length && gap(tail.start, edges[0]!.bearing) < RUN_TURN_DEG) {
    first.len += tail.len;
    first.nx += tail.nx;
    first.ny += tail.ny;
    runs.pop();
  }
  const pick = (limit: number) => {
    let best: { len: number; bearing: number; off: number } | null = null;
    for (const r of runs) {
      const bearing = mod360(Math.atan2(r.nx, r.ny) / RAD);
      const off = gap(bearing, raw);
      if (off > limit) continue;
      if (!best || r.len > best.len + 1e-6 || (Math.abs(r.len - best.len) <= 1e-6 && off < best.off))
        best = { len: r.len, bearing, off };
    }
    return best;
  };
  const best = pick(FACING_LIMIT_DEG) ?? pick(FACING_FALLBACK_DEG);
  return best ? (Math.round(best.bearing * 10) / 10) % 360 : null;
}
