// What a flyer keeps out of: the roofs of buildings and the crowns of trees, asked by place. The list is split
// into square cells, so a question reads only the few things near the point and never the whole town.
import type { Obstacle } from "./recipes/types";

/** The side of a cell, metres. A house or a crown is smaller than this, so it lies in few cells. */
export const CELL_M = 32;

interface Entry extends Obstacle {
  box: [number, number, number, number];
}

const cellKey = (i: number, j: number) => `${i},${j}`;

/** The distance from a point to the outline of a ring, metres; 0 when the point is inside it. */
export function distanceToRing(e: number, n: number, ring: readonly (readonly [number, number])[]): number {
  let inside = false;
  let best = Infinity;
  for (let k = 0, m = ring.length - 1; k < ring.length; m = k++) {
    const [ae, an] = ring[m]!;
    const [be, bn] = ring[k]!;
    if (an > n !== bn > n && e < ((be - ae) * (n - an)) / (bn - an) + ae) inside = !inside;
    const de = be - ae;
    const dn = bn - an;
    const len2 = de * de + dn * dn;
    const t = len2 ? Math.max(0, Math.min(1, ((e - ae) * de + (n - an) * dn) / len2)) : 0;
    best = Math.min(best, Math.hypot(e - (ae + t * de), n - (an + t * dn)));
  }
  return inside ? 0 : best;
}

export interface ObstacleIndex {
  /**
   * The highest top among things of `kind` (any kind when absent) whose outline is within `radiusM` of the point,
   * metres above the datum; null when none is.
   */
  topWithin(e: number, n: number, radiusM: number, kind?: Obstacle["kind"]): number | null;
}

export function indexObstacles(list: readonly Obstacle[]): ObstacleIndex {
  const cells = new Map<string, Entry[]>();
  for (const o of list) {
    let box: Entry["box"] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [e, n] of o.ring)
      box = [Math.min(box[0], e), Math.min(box[1], n), Math.max(box[2], e), Math.max(box[3], n)];
    if (!Number.isFinite(box[0])) continue;
    const entry: Entry = { ...o, box };
    for (let i = Math.floor(box[0] / CELL_M); i <= Math.floor(box[2] / CELL_M); i++)
      for (let j = Math.floor(box[1] / CELL_M); j <= Math.floor(box[3] / CELL_M); j++) {
        const k = cellKey(i, j);
        const at = cells.get(k);
        if (at) at.push(entry);
        else cells.set(k, [entry]);
      }
  }
  return {
    topWithin(e, n, radiusM, kind) {
      let top: number | null = null;
      const seen = new Set<Entry>();
      for (let i = Math.floor((e - radiusM) / CELL_M); i <= Math.floor((e + radiusM) / CELL_M); i++)
        for (let j = Math.floor((n - radiusM) / CELL_M); j <= Math.floor((n + radiusM) / CELL_M); j++)
          for (const o of cells.get(cellKey(i, j)) ?? []) {
            if ((kind && o.kind !== kind) || seen.has(o)) continue;
            seen.add(o);
            if (top !== null && o.top <= top) continue;
            const [x0, y0, x1, y1] = o.box;
            if (e < x0 - radiusM || e > x1 + radiusM || n < y0 - radiusM || n > y1 + radiusM) continue;
            if (distanceToRing(e, n, o.ring) <= radiusM) top = o.top;
          }
      return top;
    },
  };
}
