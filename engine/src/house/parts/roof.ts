// The roof part's overhang: the main roof's planes carried past the walls by `overhang_m`, along every
// edge of the footprint (eaves drop along the slope, rakes run on along the ridge). The form and ridge
// themselves are the part's override of the estimate, applied where the shell is built (`../roof.ts`).
import type { V2 } from "../frame";
import { rgb } from "../materials";
import type { P3 } from "../mesh";
import { uniqueFractions } from "../roof";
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
  ring.forEach((p, i) => {
    const out = normals[i];
    if (!out) return;
    const q = ring[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const tan: V2 = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const far = (v: V2): V2 => [v[0] + out[0] * o, v[1] + out[1] * o];
    const at = (t: number): V2 => [p[0] + tan[0] * t, p[1] + tan[1] * t];
    // Split at the creases of both the wall line and the outer line: between two splits each edge of the
    // strip lies on one roof plane, so a crease crosses a quad corner to corner.
    const cuts = uniqueFractions([...ctx.roof.breaks(p, q), ...ctx.roof.breaks(far(p), far(q))]);
    const fr = [0, ...cuts, 1];
    for (let k = 0; k + 1 < fr.length; k++) {
      const [a, b] = [at(len * fr[k]!), at(len * fr[k + 1]!)];
      const [fa, fb] = [far(a), far(b)];
      const P = (v: V2): P3 => [v[0], y(v), v[1]];
      const mid = (u: V2, v: V2): V2 => [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];
      const across = (u: V2, v: V2, t: number): V2 => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
      // A crease running along the strip, between the wall line and the outer line, splits it lengthwise.
      const levels = [0, ...uniqueFractions([...ctx.roof.breaks(a, fa), ...ctx.roof.breaks(b, fb)]), 1];
      for (let l = 0; l + 1 < levels.length; l++) {
        const [a0, b0] = [across(a, fa, levels[l]!), across(b, fb, levels[l]!)];
        const [a1, b1] = [across(a, fa, levels[l + 1]!), across(b, fb, levels[l + 1]!)];
        // The diagonal that follows the crease is the one whose midpoint lies on the roof.
        const miss = (u: V2, v: V2) => Math.abs((y(u) + y(v)) / 2 - y(mid(u, v)));
        const corners =
          miss(a0, b1) <= miss(b0, a1) ? [P(a0), P(b0), P(b1), P(a1)] : [P(b0), P(b1), P(a1), P(a0)];
        ctx.mesh.quad(corners[0]!, corners[1]!, corners[2]!, corners[3]!, [out[0], 1, out[1]], color);
      }
    }
  });
  // A mitered patch fills the corner between the two overhangs at every convex vertex.
  ring.forEach((v, i) => {
    const nPrev = normals[(i + n - 1) % n];
    const nCurr = normals[i];
    if (!nPrev || !nCurr || !isConvex(ring, i)) return;
    const k = miterScale(nPrev, nCurr, o);
    if (k === null) return;
    const [e1, tip, e2]: V2[] = [
      [v[0] + nPrev[0] * o, v[1] + nPrev[1] * o],
      [v[0] + (nPrev[0] + nCurr[0]) * k, v[1] + (nPrev[1] + nCurr[1]) * k],
      [v[0] + nCurr[0] * o, v[1] + nCurr[1] * o],
    ] as [V2, V2, V2];
    const P = (q: V2): P3 => [q[0], y(q), q[1]];
    const up: P3 = [nPrev[0] + nCurr[0], 1, nPrev[1] + nCurr[1]];
    const flat = (t: readonly [V2, V2, V2]) => {
      const [A, B, C] = t;
      const sample = (u: V2, w: V2, x: number) =>
        y(u) * (1 - x) + y(w) * x - y([u[0] + (w[0] - u[0]) * x, u[1] + (w[1] - u[1]) * x]);
      return [sample(A, B, 0.5), sample(B, C, 0.5), sample(C, A, 0.5)].every((m) => Math.abs(m) < 1e-9);
    };
    // A triangle a crease runs through is split at the crease's point on one of its edges, until each piece
    // lies on one roof plane. Corner creases (hip, valley) and ones parallel to an edge are both found.
    const draw = (t: readonly [V2, V2, V2], depth: number) => {
      if (depth < 6 && !flat(t)) {
        for (let e = 0; e < 3; e++) {
          const [u, w, o3] = [t[e]!, t[(e + 1) % 3]!, t[(e + 2) % 3]!];
          const [f] = ctx.roof.breaks(u, w);
          if (f === undefined) continue;
          const d: V2 = [u[0] + f * (w[0] - u[0]), u[1] + f * (w[1] - u[1])];
          draw([u, d, o3], depth + 1);
          draw([d, w, o3], depth + 1);
          return;
        }
      }
      ctx.mesh.tri(P(t[0]), P(t[1]), P(t[2]), up, color);
    };
    draw([v, e1, tip], 0);
    draw([v, tip, e2], 0);
  });
};
