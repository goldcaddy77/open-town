// Planar geometry for conflation. Coordinates are metres in the town's working projection. Every
// incoming shape is snapped onto the integer centimetre grid first, so all later arithmetic is on
// integers and the same shape always gives the same numbers, whatever order rows arrive in.
import { createHash } from "node:crypto";

export interface Pt {
  x: number;
  y: number;
}
/** A ring on the centimetre grid: integer centimetres, no repeated closing vertex. */
export type Ring = Pt[];

export const snapCm = (m: number): number => Math.round(m * 100);

export function snapPoint(p: Pt): Pt {
  return { x: snapCm(p.x), y: snapCm(p.y) };
}

/** Twice the signed area (positive when counter-clockwise). */
function area2(r: Ring): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!;
    const q = r[(i + 1) % r.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a;
}

const cmpPt = (a: Pt, b: Pt) => a.x - b.x || a.y - b.y;
const cmpRing = (a: Ring, b: Ring): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = cmpPt(a[i]!, b[i]!);
    if (c) return c;
  }
  return a.length - b.length;
};

/** Snap a ring to the grid, drop repeats, wind it counter-clockwise and start at its lowest vertex. */
export function snapRing(ring: Pt[]): Ring {
  const snapped = ring.map(snapPoint);
  let r = snapped.filter((p, i) => i === 0 || cmpPt(p, snapped[i - 1]!) !== 0);
  while (r.length > 1 && cmpPt(r[0]!, r[r.length - 1]!) === 0) r = r.slice(0, -1);
  if (area2(r) < 0) r.reverse();
  // Start at the lowest vertex; when a ring touches itself there, the smallest rotation wins.
  let best: Ring | null = null;
  const lo = r.reduce((m, p) => (cmpPt(p, m) < 0 ? p : m), r[0]!);
  for (let i = 0; i < r.length; i++) {
    if (cmpPt(r[i]!, lo) !== 0) continue;
    const rot = [...r.slice(i), ...r.slice(0, i)];
    if (!best || cmpRing(rot, best) < 0) best = rot;
  }
  return best ?? r;
}

/** Area in square centimetres. */
export const ringArea = (r: Ring): number => Math.abs(area2(r)) / 2;

export function ringCentroid(r: Ring): Pt {
  const a = area2(r);
  if (a === 0) {
    const n = r.length || 1;
    return { x: r.reduce((s, p) => s + p.x, 0) / n, y: r.reduce((s, p) => s + p.y, 0) / n };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!;
    const q = r[(i + 1) % r.length]!;
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** Distance in whole centimetres between two grid points. */
export const distCm = (a: Pt, b: Pt): number => Math.round(Math.hypot(a.x - b.x, a.y - b.y));

/** A short, stable hash of a snapped geometry (a point or a normalised ring). */
export function geomHash(g: Pt | Ring): string {
  const pts = Array.isArray(g) ? g : [g];
  return createHash("sha1")
    .update(pts.map((p) => `${p.x},${p.y}`).join(";"))
    .digest("hex")
    .slice(0, 16);
}

/** Split a simple polygon into triangles by ear clipping (counter-clockwise ring in). */
function triangulate(r: Ring): Ring[] {
  const idx = r.map((_, i) => i);
  const tris: Ring[] = [];
  const cross = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const inside = (p: Pt, a: Pt, b: Pt, c: Pt) =>
    cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  let guard = idx.length * idx.length + 4;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = r[idx[(i + idx.length - 1) % idx.length]!]!;
      const b = r[idx[i]!]!;
      const c = r[idx[(i + 1) % idx.length]!]!;
      if (cross(a, b, c) <= 0) continue;
      if (
        idx.some((j) => {
          const p = r[j]!;
          return p !== a && p !== b && p !== c && inside(p, a, b, c);
        })
      )
        continue;
      tris.push([a, b, c]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push(idx.map((j) => r[j]!));
  return tris;
}

/** Sutherland–Hodgman: a subject polygon clipped by one convex counter-clockwise polygon. */
function clipConvex(subject: Pt[], clip: Ring): Pt[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const side = (p: Pt) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j]!;
      const q = input[(j + 1) % input.length]!;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      }
    }
  }
  return out;
}

/** Exact overlap area (cm²) of two simple polygons. */
export function intersectionArea(a: Ring, b: Ring): number {
  let sum = 0;
  for (const t of triangulate(b)) {
    const c = clipConvex(a, t);
    if (c.length >= 3) sum += Math.abs(area2(c)) / 2;
  }
  return sum;
}

export interface Overlap {
  inter: number;
  iou: number;
  ios: number;
}

export function overlap(a: Ring, b: Ring): Overlap {
  const aa = ringArea(a);
  const ab = ringArea(b);
  const inter = Math.min(intersectionArea(a, b), aa, ab);
  const union = aa + ab - inter;
  const small = Math.min(aa, ab);
  return { inter, iou: union > 0 ? inter / union : 0, ios: small > 0 ? inter / small : 0 };
}
