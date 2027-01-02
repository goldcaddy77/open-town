// Seams: where a vertex of one triangle lies on the edge of another, a screen can show a hairline crack however close
// the two are, so every such edge is split at the vertex and both sides hold the same points. Pure arrays, no three.js.

/** Distance in the plane within which a vertex counts as on an edge, metres. */
const ON_EDGE_M = 1e-6;
/** A triangle whose twice-area (square metres) is under this lies on one line and is dropped. */
const FLAT_TRIANGLE_M2 = 1e-7;
/** Cell of the hash the vertices are found by, metres. */
const CELL_M = 2;
/** Cell numbers are made from the two cell indices, each shifted to be positive and spread so no two cells share one. */
const CELL_OFFSET = 2 ** 25;
const CELL_SPAN = 2 ** 26;

/**
 * Splits every triangle of a flat list (x, y, z per vertex, three vertices a triangle) at the vertices that lie on its
 * edges, in the plane of x and z, and returns the new list. The split keeps each triangle's winding. A list with no
 * such vertex comes back as it was. The vertices of `also` (a neighbouring list that is not returned) count as well: both
 * lists then hold the points where they meet. With `only`, just the vertices it accepts (east, minus north) are put in:
 * a list that needs only the points along some lines is split at those and no others.
 */
export function healSeams(
  pos: readonly number[],
  also: readonly number[] = [],
  only?: (x: number, z: number) => boolean,
): number[] {
  const count = Math.floor(pos.length / 9);
  if (count === 0) return pos as number[];
  // Cells are keyed by one number, and each holds its points flat (x, y, z): no string is made per vertex.
  const cells = new Map<number, number[]>();
  const cellId = (cx: number, cz: number) => (cx + CELL_OFFSET) * CELL_SPAN + (cz + CELL_OFFSET);
  const known = (x: number, y: number, z: number) => {
    if (only && !only(x, z)) return;
    const id = cellId(Math.floor(x / CELL_M), Math.floor(z / CELL_M));
    const bucket = cells.get(id);
    if (!bucket) {
      cells.set(id, [x, y, z]);
      return;
    }
    // One point a place (to a hundredth of a millimetre): a bucket holds a few, so a scan is cheap.
    const [rx, rz] = [Math.round(x * 1e5), Math.round(z * 1e5)];
    for (let i = 0; i < bucket.length; i += 3)
      if (Math.round(bucket[i]! * 1e5) === rx && Math.round(bucket[i + 2]! * 1e5) === rz) {
        // Two pieces may hold one place at two heights: the lower wins whatever the order, so a piece heals the same
        // alone with its neighbours as in the whole ground.
        if (y < bucket[i + 1]!) {
          bucket[i] = x;
          bucket[i + 1] = y;
          bucket[i + 2] = z;
        }
        return;
      }
    bucket.push(x, y, z);
  };
  for (const [list, n] of [
    [pos, count * 3],
    [also, Math.floor(also.length / 3)],
  ] as const)
    for (let k = 0; k < n; k++) known(list[k * 3]!, list[k * 3 + 1]!, list[k * 3 + 2]!);
  /** The vertices strictly inside the edge a -> b, nearest a first. */
  const along = (a: readonly number[], b: readonly number[]): [number, number, number][] => {
    const [ex, ez] = [b[0]! - a[0]!, b[2]! - a[2]!];
    const len2 = ex * ex + ez * ez;
    if (len2 < 1e-12) return [];
    const found: { s: number; v: [number, number, number] }[] = [];
    const lo = [Math.min(a[0]!, b[0]!) - ON_EDGE_M, Math.min(a[2]!, b[2]!) - ON_EDGE_M];
    const hi = [Math.max(a[0]!, b[0]!) + ON_EDGE_M, Math.max(a[2]!, b[2]!) + ON_EDGE_M];
    for (let cx = Math.floor(lo[0]! / CELL_M); cx <= Math.floor(hi[0]! / CELL_M); cx++) {
      // Only the cells the edge crosses in this column, not the whole box: a long diagonal is O(length), not O(length squared).
      const x0 = Math.max(cx * CELL_M, lo[0]!) - ON_EDGE_M;
      const x1 = Math.min((cx + 1) * CELL_M, hi[0]!) + ON_EDGE_M;
      const zAt = (x: number) => a[2]! + ((x - a[0]!) / ex) * ez;
      const [zlo, zhi] =
        ex === 0
          ? [lo[1]!, hi[1]!]
          : [
              Math.max(lo[1]!, Math.min(zAt(x0), zAt(x1)) - ON_EDGE_M),
              Math.min(hi[1]!, Math.max(zAt(x0), zAt(x1)) + ON_EDGE_M),
            ];
      for (let cz = Math.floor(zlo / CELL_M); cz <= Math.floor(zhi / CELL_M); cz++) {
        const bucket = cells.get(cellId(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i += 3) {
          const s = ((bucket[i]! - a[0]!) * ex + (bucket[i + 2]! - a[2]!) * ez) / len2;
          if (s <= 0 || s >= 1) continue;
          const v: [number, number, number] = [bucket[i]!, bucket[i + 1]!, bucket[i + 2]!];
          // Too near an end is that end.
          const len = Math.sqrt(len2);
          if (s * len < ON_EDGE_M || (1 - s) * len < ON_EDGE_M) continue;
          if (Math.hypot(a[0]! + ex * s - v[0], a[2]! + ez * s - v[2]) > ON_EDGE_M) continue;
          found.push({ s, v });
        }
      }
    }
    found.sort((p, q) => p.s - q.s);
    return found.filter((f, i) => i === 0 || f.s - found[i - 1]!.s > 1e-9).map((f) => f.v);
  };
  const out: number[] = [];
  let split = false;
  for (let t = 0; t < count; t++) {
    const v = [0, 1, 2].map((i) => [pos[t * 9 + i * 3]!, pos[t * 9 + i * 3 + 1]!, pos[t * 9 + i * 3 + 2]!]);
    // A flat triangle (its corners on one line) draws nothing; splitting it would only add a vertex that is on no surface.
    if (
      Math.abs(
        (v[1]![0]! - v[0]![0]!) * (v[2]![2]! - v[0]![2]!) - (v[1]![2]! - v[0]![2]!) * (v[2]![0]! - v[0]![0]!),
      ) < FLAT_TRIANGLE_M2
    ) {
      split = true;
      continue;
    }
    const edges = [0, 1, 2].map((i) => along(v[i]!, v[(i + 1) % 3]!));
    if (!edges.some((e) => e.length)) {
      for (const p of v) out.push(p[0]!, p[1]!, p[2]!);
      continue;
    }
    split = true;
    // The outline with the extra vertices in it, going round from the first corner; a fan from a corner fills it.
    const ring: number[][] = [];
    const corner: number[] = [];
    for (let i = 0; i < 3; i++) {
      corner.push(ring.length);
      ring.push(v[i]!);
      for (const p of edges[i]!) ring.push(p);
    }
    const area = (a: number[], b: number[], c: number[]) =>
      (b[0]! - a[0]!) * (c[2]! - a[2]!) - (b[2]! - a[2]!) * (c[0]! - a[0]!);
    // Every piece keeps the winding of the triangle it came from (a piece the other way would face down and vanish
    // under a one-sided material).
    const sign = Math.sign(area(v[0]!, v[1]!, v[2]!));
    const kept = (a: number[], b: number[], c: number[]) => area(a, b, c) * sign > 1e-12;
    const push = (a: number[], b: number[], c: number[]) => {
      for (const p of [a, b, c]) out.push(p[0]!, p[1]!, p[2]!);
    };
    // A fan from an original corner that neither edge with extra vertices runs through; with none, one from the middle.
    const apex = corner.find((k, i) => {
      if (edges[i]!.length || edges[(i + 2) % 3]!.length) return false;
      return ring.every((__, j) => {
        const [b, c] = [ring[j]!, ring[(j + 1) % ring.length]!];
        return b === ring[k] || c === ring[k] || kept(ring[k]!, b, c);
      });
    });
    if (apex !== undefined) {
      for (let i = 1; i + 1 < ring.length; i++) {
        const [a, b, c] = [ring[apex]!, ring[(apex + i) % ring.length]!, ring[(apex + i + 1) % ring.length]!];
        push(a, b, c);
      }
    } else {
      const mid = [0, 1, 2].map((d) => ring.reduce((sum, p) => sum + p[d]!, 0) / ring.length);
      for (let i = 0; i < ring.length; i++) {
        const [b, c] = [ring[i]!, ring[(i + 1) % ring.length]!];
        if (kept(mid, b, c)) push(mid, b, c);
      }
    }
  }
  return split ? out : (pos as number[]);
}
