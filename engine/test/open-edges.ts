// Shared by the ground tests: the edges of a set of triangle lists that are left open to the sky.

export type Tri = number[];

const EPS = 1e-3;

export type V = readonly [number, number, number];

function closestDistance(p: V, t: readonly V[]): number {
  // Closest point on a triangle (Ericson, Real-Time Collision Detection).
  const [a, b, c] = t as [V, V, V];
  const sub = (u: V, v: V): V => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: V, v: V) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const add = (u: V, v: V, s: number): V => [u[0] + v[0] * s, u[1] + v[1] * s, u[2] + v[2] * s];
  const [ab, ac, ap] = [sub(b, a), sub(c, a), sub(p, a)];
  const [d1, d2] = [dot(ab, ap), dot(ac, ap)];
  let q: V;
  const bp = sub(p, b);
  const [d3, d4] = [dot(ab, bp), dot(ac, bp)];
  const cp = sub(p, c);
  const [d5, d6] = [dot(ab, cp), dot(ac, cp)];
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) q = a;
  else if (d3 >= 0 && d4 <= d3) q = b;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = add(a, ab, d1 / (d1 - d3));
  else if (d6 >= 0 && d5 <= d6) q = c;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = add(a, ac, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) q = add(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  else {
    const den = 1 / (va + vb + vc);
    q = add(add(a, ab, vb * den), ac, vc * den);
  }
  return Math.hypot(...sub(p, q));
}

/**
 * The edges that are left open to the sky: the sub-edges (cut at any vertex that lies on them) used by one triangle
 * only, which do not lie on the region's outer edge and are neither on another surface nor hidden under one.
 */
export function openEdges(
  groups: readonly (readonly Tri[])[],
  /** The groups that are the ground itself (the first by default): they hide an edge from their own edge inward. */
  ground: readonly number[] = [0],
): { at: V; owner: number; group: number }[] {
  const tris: V[][] = [];
  const groupOf: number[] = [];
  for (const [gi, group] of groups.entries())
    for (const t of group) {
      const v = [0, 3, 6].map((o) => [t[o]!, t[o + 1]!, t[o + 2]!] as V);
      const area = Math.hypot(
        (v[1]![1] - v[0]![1]) * (v[2]![2] - v[0]![2]) - (v[1]![2] - v[0]![2]) * (v[2]![1] - v[0]![1]),
        (v[1]![2] - v[0]![2]) * (v[2]![0] - v[0]![0]) - (v[1]![0] - v[0]![0]) * (v[2]![2] - v[0]![2]),
        (v[1]![0] - v[0]![0]) * (v[2]![1] - v[0]![1]) - (v[1]![1] - v[0]![1]) * (v[2]![0] - v[0]![0]),
      );
      if (area > 1e-7) {
        tris.push(v);
        groupOf.push(gi);
      }
    }
  // Vertices welded within a millimetre (a rounded key splits two points that lie either side of a rounding step),
  // and found by cell for the search of those on an edge.
  const cells = new Map<string, V[]>();
  const ids = new Map<V, number>();
  const cellOf = (x: number, z: number) => `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
  const weld = (v: V): V => {
    const [cx, cz] = [Math.floor(v[0] / 2), Math.floor(v[2] / 2)];
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cz - 1; j <= cz + 1; j++)
        for (const w of cells.get(`${i},${j}`) ?? []) if (dist(v, w) < EPS) return w;
    const bucket = cells.get(cellOf(v[0], v[2]));
    if (bucket) bucket.push(v);
    else cells.set(cellOf(v[0], v[2]), [v]);
    ids.set(v, ids.size);
    return v;
  };
  for (const t of tris) for (let i = 0; i < 3; i++) t[i] = weld(t[i]!);
  const onEdge = (a: V, b: V): V[] => {
    const out: V[] = [];
    const [lx, hx] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [lz, hz] = [Math.min(a[2], b[2]), Math.max(a[2], b[2])];
    for (let cx = Math.floor((lx - 0.01) / 2); cx <= Math.floor((hx + 0.01) / 2); cx++)
      for (let cz = Math.floor((lz - 0.01) / 2); cz <= Math.floor((hz + 0.01) / 2); cz++)
        for (const v of cells.get(`${cx},${cz}`) ?? []) {
          const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const len2 = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2;
          const s = ((v[0] - a[0]) * ab[0]! + (v[1] - a[1]) * ab[1]! + (v[2] - a[2]) * ab[2]!) / len2;
          if (s <= 1e-6 || s >= 1 - 1e-6) continue;
          const d = Math.hypot(a[0] + ab[0]! * s - v[0], a[1] + ab[1]! * s - v[1], a[2] + ab[2]! * s - v[2]);
          if (d < 2 * EPS) out.push(v);
        }
    return out;
  };
  const count = new Map<string, { a: V; b: V; owner: number; n: number }>();
  tris.forEach((t, owner) => {
    for (let k = 0; k < 3; k++) {
      const [a, b] = [t[k]!, t[(k + 1) % 3]!];
      const chain = [a, ...onEdge(a, b).sort((p, q) => dist(a, p) - dist(a, q)), b];
      for (let j = 0; j + 1 < chain.length; j++) {
        const [p, q] = [chain[j]!, chain[j + 1]!];
        const [kp, kq] = [ids.get(p)!, ids.get(q)!];
        if (kp === kq) continue;
        const id = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
        const seen = count.get(id);
        if (seen) seen.n++;
        else count.set(id, { a: p, b: q, owner, n: 1 });
      }
    }
  });
  const bucketsOfTri = new Map<string, number[]>();
  tris.forEach((t, i) => {
    const xs = t.map((v) => v[0]);
    const zs = t.map((v) => v[2]);
    for (let cx = Math.floor(Math.min(...xs) / 4); cx <= Math.floor(Math.max(...xs) / 4); cx++)
      for (let cz = Math.floor(Math.min(...zs) / 4); cz <= Math.floor(Math.max(...zs) / 4); cz++) {
        const k = `${cx},${cz}`;
        const b = bucketsOfTri.get(k);
        if (b) b.push(i);
        else bucketsOfTri.set(k, [i]);
      }
  });
  const open: { at: V; owner: number; group: number }[] = [];
  for (const { a, b, owner, n } of count.values()) {
    if (n > 1) continue;
    const m: V = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    // The town's outer edge is not open: the block ends there.
    const outer =
      [a, b].every((v) => Math.abs(Math.abs(v[0]) - 64) < EPS) ||
      [a, b].every((v) => Math.abs(Math.abs(v[2]) - 64) < EPS);
    if (outer) continue;
    let closed = false;
    // The cell of the edge's middle and the cells beside it: a point on a cell's line may fall either side by a rounding.
    const [cx, cz] = [Math.floor(m[0] / 4), Math.floor(m[2] / 4)];
    const near = new Set<number>();
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1])
        for (const i of bucketsOfTri.get(`${cx + dx},${cz + dz}`) ?? []) near.add(i);
    for (const i of near) {
      if (i === owner) continue;
      const t = tris[i]!;
      // On another surface: the edge touches it.
      if (closestDistance(m, t) < 2 * EPS) {
        closed = true;
        break;
      }
      // Hidden: another surface passes over it, strictly across the edge's own place.
      const [an, bn, cn] = [-t[0]![2], -t[1]![2], -t[2]![2]];
      const d = (bn - cn) * (t[0]![0] - t[2]![0]) + (t[2]![0] - t[1]![0]) * (an - cn);
      if (Math.abs(d) < 1e-12) continue;
      const u = ((bn - cn) * (m[0] - t[2]![0]) + (t[2]![0] - t[1]![0]) * (-m[2] - cn)) / d;
      const v = ((cn - an) * (m[0] - t[2]![0]) + (t[0]![0] - t[2]![0]) * (-m[2] - cn)) / d;
      const w = 1 - u - v;
      // Ground meets what hangs under its open edge exactly there: it hides the edge from its own edge inward.
      const slack = ground.includes(groupOf[i]!) ? -1e-4 : 1e-4;
      if (
        u > slack &&
        v > slack &&
        w > slack &&
        u * t[0]![1] + v * t[1]![1] + w * t[2]![1] > m[1] + 2 * EPS
      ) {
        closed = true;
        break;
      }
    }
    if (!closed) open.push({ at: m, owner, group: groupOf[owner]!, a, b } as never);
  }
  return open;
}

const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
