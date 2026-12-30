// Minimum-cost 1:1 assignment (the Hungarian method, O(n³)), written here so conflation needs no
// dependency. Rows and columns arrive already in a canonical order, so ties always break the same
// way: by that order, i.e. by (existing id, incoming external id) once the caller has sorted them.

export interface Assignment {
  row: number;
  col: number;
  cost: number;
}

/**
 * `cost[r][c]` is a finite number, or null when the pair is not allowed. Returns the cheapest set of
 * allowed pairs covering as many rows as the allowed pairs permit, in row order. Costs should be
 * integers (the caller scales), so equal totals are exactly equal.
 */
export function minCostAssignment(cost: (number | null)[][]): Assignment[] {
  const nr = cost.length;
  const nc = nr ? cost[0]!.length : 0;
  if (!nr || !nc) return [];
  const n = Math.max(nr, nc);
  let top = 1;
  for (const row of cost) for (const c of row) if (c !== null) top = Math.max(top, Math.abs(c));
  // A forbidden or padded pair costs more than any real assignment could save, so it is only used
  // when nothing else is left, and then it is dropped from the answer.
  const BIG = 2 * top * n + 1;
  const a: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      a[i + 1]![j + 1] = i < nr && j < nc && cost[i]![j] !== null ? cost[i]![j]! : BIG;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = a[i0]![j]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const out: Assignment[] = [];
  for (let j = 1; j <= nc; j++) {
    const i = p[j]!;
    if (i >= 1 && i <= nr && cost[i - 1]![j - 1] !== null)
      out.push({ row: i - 1, col: j - 1, cost: cost[i - 1]![j - 1]! });
  }
  return out.sort((x, y) => x.row - y.row);
}
