// A uniform-grid bounding-box index, so matching looks only at neighbours instead of every pair.
import type { Pt } from "./geom";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const boxOf = (pts: Pt[]): Box => ({
  x0: Math.min(...pts.map((p) => p.x)),
  y0: Math.min(...pts.map((p) => p.y)),
  x1: Math.max(...pts.map((p) => p.x)),
  y1: Math.max(...pts.map((p) => p.y)),
});

const CELL = 2000; // 20 m, in centimetres

export class GridIndex {
  private cells = new Map<string, string[]>();
  private boxes = new Map<string, Box>();

  insert(id: string, b: Box): void {
    this.boxes.set(id, b);
    for (let cx = Math.floor(b.x0 / CELL); cx <= Math.floor(b.x1 / CELL); cx++)
      for (let cy = Math.floor(b.y0 / CELL); cy <= Math.floor(b.y1 / CELL); cy++) {
        const k = `${cx},${cy}`;
        const l = this.cells.get(k);
        if (l) l.push(id);
        else this.cells.set(k, [id]);
      }
  }

  /** Ids whose box touches `b` grown by `pad` centimetres, sorted so callers never see index order. */
  query(b: Box, pad = 0): string[] {
    const hit = new Set<string>();
    for (let cx = Math.floor((b.x0 - pad) / CELL); cx <= Math.floor((b.x1 + pad) / CELL); cx++)
      for (let cy = Math.floor((b.y0 - pad) / CELL); cy <= Math.floor((b.y1 + pad) / CELL); cy++)
        for (const id of this.cells.get(`${cx},${cy}`) ?? []) {
          const o = this.boxes.get(id)!;
          if (o.x0 <= b.x1 + pad && o.x1 >= b.x0 - pad && o.y0 <= b.y1 + pad && o.y1 >= b.y0 - pad)
            hit.add(id);
        }
    return [...hit].sort();
  }
}

/** Split row/column pairs into independent groups that share no row or column. */
export function components(pairs: { r: number; c: number }[]): { rows: number[]; cols: number[] }[] {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let p = parent.get(a) ?? a;
    if (p !== a) {
      p = find(p);
      parent.set(a, p);
    }
    return p;
  };
  for (const { r, c } of pairs) {
    const a = find(`r${r}`);
    const b = find(`c${c}`);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, { rows: Set<number>; cols: Set<number> }>();
  for (const { r, c } of pairs) {
    const k = find(`r${r}`);
    const g = groups.get(k) ?? { rows: new Set(), cols: new Set() };
    g.rows.add(r);
    g.cols.add(c);
    groups.set(k, g);
  }
  return [...groups.values()]
    .map((g) => ({ rows: [...g.rows].sort((a, b) => a - b), cols: [...g.cols].sort((a, b) => a - b) }))
    .sort((a, b) => a.rows[0]! - b.rows[0]!);
}
