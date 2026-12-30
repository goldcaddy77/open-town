// The roof part's overhang: the main roof's planes carried past the walls by `overhang_m`, along every
// edge of the footprint (eaves drop along the slope, rakes run on along the ridge). The form and ridge
// themselves are the part's override of the estimate, applied where the shell is built (`../roof.ts`).
import type { V2 } from "../frame";
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import { isConvex } from "./edges";
import type { Builder } from "./types";

/** Whether `p` lies inside the ring. */
function inside(ring: readonly V2[], p: V2): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** Outward overhang normal per ring edge, or null where the edge is an inner return with no room for one. */
export function overhangNormals(ring: readonly V2[], o: number): (V2 | null)[] {
  const n = ring.length;
  const area = ring.reduce((s, p, i) => s + (p[0] * ring[(i + 1) % n]![1] - ring[(i + 1) % n]![0] * p[1]), 0);
  return ring.map((p, i) => {
    const q = ring[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-6) return null;
    const tan: V2 = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const out: V2 = area > 0 ? [tan[1], -tan[0]] : [-tan[1], tan[0]];
    const mid: V2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return inside(ring, [mid[0] + out[0] * (o + 0.05), mid[1] + out[1] * (o + 0.05)]) ? null : out;
  });
}

/** Miter scale at a corner between two overhang normals, or null when the corner is too sharp to miter. */
export function miterScale(nPrev: V2, nCurr: V2, o: number): number | null {
  const d = 1 + nPrev[0] * nCurr[0] + nPrev[1] * nCurr[1];
  return d < 1e-3 ? null : o / d;
}

/** How far the mitered overhang at ring vertex `i` reaches along the edge with tangent `tan`, or 0 if none. */
export function miterReach(
  ring: readonly V2[],
  normals: readonly (V2 | null)[],
  o: number,
  i: number,
  tan: V2,
): number {
  const n = ring.length;
  const nPrev = normals[(i + n - 1) % n];
  const nCurr = normals[i];
  if (!nPrev || !nCurr || !isConvex(ring, i)) return 0;
  const k = miterScale(nPrev, nCurr, o);
  if (k === null) return 0;
  const m: V2 = [(nPrev[0] + nCurr[0]) * k, (nPrev[1] + nCurr[1]) * k];
  return Math.abs(m[0] * tan[0] + m[1] * tan[1]);
}

export const roof: Builder<"roof"> = (part, ctx) => {
  const o = part.overhang_m;
  if (o <= 0 || !ctx.roof.pitched) return;
  const color = rgb(ctx.finishes[part.finish].color);
  const ring = ctx.frame.ring;
  const n = ring.length;
  const normals = overhangNormals(ring, o);
  const y = (v: V2) => Math.min(ctx.top_m, ctx.roof.height(v));
  const P = (v: V2): P3 => [v[0], y(v), v[1]];
  // Every strip and corner patch is cut by the roof planes, so each piece lies on one plane and the
  // overhang stays on the roof surface wherever the planes cross.
  const draw = (poly: readonly V2[], up: P3) => {
    for (const piece of ctx.roof.clip(poly))
      for (let j = 2; j < piece.length; j++)
        ctx.mesh.tri(P(piece[0]!), P(piece[j - 1]!), P(piece[j]!), up, color);
  };
  ring.forEach((p, i) => {
    const out = normals[i];
    if (!out) return;
    const q = ring[(i + 1) % n]!;
    const far = (v: V2): V2 => [v[0] + out[0] * o, v[1] + out[1] * o];
    draw([p, q, far(q), far(p)], [out[0], 1, out[1]]);
  });
  // A mitered patch fills the corner between the two overhangs at every convex vertex.
  ring.forEach((v, i) => {
    const nPrev = normals[(i + n - 1) % n];
    const nCurr = normals[i];
    if (!nPrev || !nCurr || !isConvex(ring, i)) return;
    const k = miterScale(nPrev, nCurr, o);
    if (k === null) return;
    const e1: V2 = [v[0] + nPrev[0] * o, v[1] + nPrev[1] * o];
    const tip: V2 = [v[0] + (nPrev[0] + nCurr[0]) * k, v[1] + (nPrev[1] + nCurr[1]) * k];
    const e2: V2 = [v[0] + nCurr[0] * o, v[1] + nCurr[1] * o];
    draw([v, e1, tip, e2], [nPrev[0] + nCurr[0], 1, nPrev[1] + nCurr[1]]);
  });
};
