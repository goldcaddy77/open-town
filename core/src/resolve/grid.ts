// A uniform grid over bounding boxes, so "what is near this" does not scan a whole town.
export type Box = [number, number, number, number];

export const boxOf = (pts: readonly (readonly [number, number])[]): Box => {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
};

export class Grid<T> {
  private cells = new Map<string, T[]>();
  constructor(private cell: number) {}
  private span(b: Box, pad: number) {
    const c = this.cell;
    return [
      Math.floor((b[0] - pad) / c),
      Math.floor((b[1] - pad) / c),
      Math.floor((b[2] + pad) / c),
      Math.floor((b[3] + pad) / c),
    ] as const;
  }
  add(item: T, b: Box) {
    if (!b.every(Number.isFinite)) return;
    const [i0, j0, i1, j1] = this.span(b, 0);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const k = `${i},${j}`;
        const cell = this.cells.get(k);
        if (cell) cell.push(item);
        else this.cells.set(k, [item]);
      }
  }
  /** Every item whose box may lie within `pad` of the box; each once. */
  near(b: Box, pad: number): T[] {
    const [i0, j0, i1, j1] = this.span(b, pad);
    const seen = new Set<T>();
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) for (const t of this.cells.get(`${i},${j}`) ?? []) seen.add(t);
    return [...seen];
  }
}
