// Chunk clipping on the global centimetre grid. Input is snapped to integer centimetres BEFORE any
// clipping, and every border crossing is computed from the original snapped segment against the
// border line alone, so two neighbouring chunks derive the identical border vertex bit-for-bit.
import { CHUNK_CM, type Cm, chunkCellOfCm, chunkIdOfCm, packCellId, snapCm } from "@opentown/contracts";

export interface ClippedPart {
  entity_id: number;
  part_idx: number;
  chunk_id: number;
  points_cm: Cm[];
}

export function snapPoints(points: [number, number][]): Cm[] {
  return points.map(([e, n]) => [snapCm(e), snapCm(n)]);
}

/** The point where segment a-b meets the vertical (axis 0) or horizontal (axis 1) border line. */
function crossing(a: Cm, b: Cm, axis: 0 | 1, border: number): Cm {
  const o = axis === 0 ? 1 : 0;
  const t = a[o] + Math.round(((border - a[axis]) * (b[o] - a[o])) / (b[axis] - a[axis]));
  return axis === 0 ? [border, t] : [t, border];
}

function borderCrossings(a: Cm, b: Cm): { t: number; p: Cm }[] {
  const out: { t: number; p: Cm }[] = [];
  for (const axis of [0, 1] as const) {
    const da = b[axis] - a[axis];
    if (da === 0) continue;
    const lo = Math.min(a[axis], b[axis]);
    const hi = Math.max(a[axis], b[axis]);
    for (let k = Math.floor(lo / CHUNK_CM) + 1; k * CHUNK_CM < hi; k++) {
      const border = k * CHUNK_CM;
      out.push({ t: (border - a[axis]) / da, p: crossing(a, b, axis, border) });
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

/**
 * Clip a polyline (global metres) to 200 m chunks. A feature that leaves and re-enters a chunk
 * yields several parts, numbered by `part_idx` per chunk, all under the same `entity_id`.
 */
export function clipLineToChunks(entityId: number, points: [number, number][]): Map<number, ClippedPart[]> {
  const snapped = snapPoints(points);
  const out = new Map<number, ClippedPart[]>();
  let open: ClippedPart | null = null;
  const place = (a: Cm, b: Cm) => {
    // The piece's chunk comes from its midpoint, which is never on a border for a non-degenerate piece.
    const chunk = chunkIdOfCm((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    if (open && open.chunk_id === chunk) {
      open.points_cm.push(b);
      return;
    }
    const list = out.get(chunk) ?? [];
    out.set(chunk, list);
    open = { entity_id: entityId, part_idx: list.length, chunk_id: chunk, points_cm: [a, b] };
    list.push(open);
  };
  for (let i = 0; i + 1 < snapped.length; i++) {
    const a = snapped[i] as Cm;
    const b = snapped[i + 1] as Cm;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    let from = a;
    for (const c of borderCrossings(a, b)) {
      if (c.p[0] === from[0] && c.p[1] === from[1]) continue;
      place(from, c.p);
      from = c.p;
    }
    if (from[0] !== b[0] || from[1] !== b[1]) place(from, b);
  }
  return out;
}

/** The chunk that owns a polygon: the one holding the centre of its bounding box. */
export function ownerChunkOfPolygon(points: Cm[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return chunkIdOfCm(Math.floor((minX + maxX) / 2), Math.floor((minY + maxY) / 2));
}

/** One half-plane step of Sutherland-Hodgman: keep what lies on the inside of a border line. */
function clipRingToSide(ring: Cm[], axis: 0 | 1, border: number, keepAbove: boolean): Cm[] {
  const inside = (p: Cm) => (keepAbove ? p[axis] >= border : p[axis] <= border);
  const out: Cm[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as Cm;
    const b = ring[(i + 1) % ring.length] as Cm;
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) out.push(crossing(a, b, axis, border));
  }
  return out;
}

/**
 * Cut a closed ring (global centimetres, not repeated at the end) to every 200 m chunk it touches, so each
 * piece stays near its own chunk. The border vertices come from the original segment against the border
 * alone, as for lines. Pieces with no area are left out.
 */
export function clipPolygonToChunks(ring: Cm[]): Map<number, Cm[]> {
  const out = new Map<number, Cm[]>();
  if (ring.length < 3) return out;
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [cx0, cy0] = chunkCellOfCm(Math.min(...xs), Math.min(...ys));
  const [cx1, cy1] = chunkCellOfCm(Math.max(...xs), Math.max(...ys));
  for (let cx = cx0; cx <= cx1; cx++)
    for (let cy = cy0; cy <= cy1; cy++) {
      let r = ring;
      r = clipRingToSide(r, 0, cx * CHUNK_CM, true);
      if (r.length) r = clipRingToSide(r, 0, (cx + 1) * CHUNK_CM, false);
      if (r.length) r = clipRingToSide(r, 1, cy * CHUNK_CM, true);
      if (r.length) r = clipRingToSide(r, 1, (cy + 1) * CHUNK_CM, false);
      if (r.length < 3) continue;
      out.set(packCellId(cx, cy), r);
    }
  return out;
}
