// A bucket grid over boxes: the things whose box holds a point, found without walking the rest. Pure geometry.
import type { Pt } from "./ground";

/** Side of a bucket, metres: about a block's width, so a point's bucket holds only the few things near it. */
export const BUCKET_M = 16;

/** Most buckets one box may fill; a bigger box goes to the list kept for every point. */
const MAX_BUCKETS = 400;

export class Buckets<T> {
  private readonly cells = new Map<string, T[]>();
  private readonly wide: T[] = [];
  private readonly order = new Map<T, number>();

  private key(i: number, j: number): string {
    return `${i},${j}`;
  }

  add(item: T, lo: Pt, hi: Pt): void {
    this.order.set(item, this.order.size);
    const [i0, i1] = [Math.floor(lo[0] / BUCKET_M), Math.floor(hi[0] / BUCKET_M)];
    const [j0, j1] = [Math.floor(lo[1] / BUCKET_M), Math.floor(hi[1] / BUCKET_M)];
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_BUCKETS) {
      this.wide.push(item);
      return;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const k = this.key(i, j);
        const cell = this.cells.get(k);
        if (cell) cell.push(item);
        else this.cells.set(k, [item]);
      }
  }

  /** The things whose box may hold the point (each bucket's list; its boxes still need testing). */
  at(e: number, n: number): readonly T[] {
    const cell = this.cells.get(this.key(Math.floor(e / BUCKET_M), Math.floor(n / BUCKET_M)));
    if (!this.wide.length) return cell ?? [];
    return cell ? [...this.wide, ...cell] : this.wide;
  }

  /** The things whose box may meet a box, each once, in the order they were added. */
  within(lo: Pt, hi: Pt): T[] {
    const [i0, i1] = [Math.floor(lo[0] / BUCKET_M), Math.floor(hi[0] / BUCKET_M)];
    const [j0, j1] = [Math.floor(lo[1] / BUCKET_M), Math.floor(hi[1] / BUCKET_M)];
    const seen = new Set<T>(this.wide);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_BUCKETS) {
      for (const cell of this.cells.values()) for (const x of cell) seen.add(x);
      return this.inOrder(seen);
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) for (const x of this.cells.get(this.key(i, j)) ?? []) seen.add(x);
    return this.inOrder(seen);
  }

  private inOrder(seen: Set<T>): T[] {
    return [...seen].sort((a, b) => this.order.get(a)! - this.order.get(b)!);
  }
}
