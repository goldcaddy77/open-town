// The ground's base height from the published chunk files: bilinear on each chunk's lattice. Two chunks hold
// the same nodes along their shared edge, so there is no step there. See docs/ground.md.
import { type GroundNodes, sampleNodes } from "@opentown/contracts";
import type { Base } from "./ground";

/**
 * `chunks` are the loaded chunk files and `size` the release's chunk size in metres. A point in a chunk
 * that has no file takes the height of the nearest chunk's edge, so the land carries on past the data.
 */
export function heightfield(chunks: readonly GroundNodes[], size: number): Base {
  const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  const by = new Map<number, GroundNodes>();
  for (const c of chunks) by.set(key(Math.round(c.e0 / size), Math.round(c.n0 / size)), c);
  const spill = new Map<number, GroundNodes>();
  const nearest = (i: number, j: number): GroundNodes | undefined => {
    const k = key(i, j);
    let c = spill.get(k);
    if (c) return c;
    let best = Number.POSITIVE_INFINITY;
    for (const o of chunks) {
      const d = Math.hypot(
        Math.max(Math.round(o.e0 / size) - i, 0, i - Math.round(o.e0 / size)),
        Math.max(Math.round(o.n0 / size) - j, 0, j - Math.round(o.n0 / size)),
      );
      if (d < best) {
        best = d;
        c = o;
      }
    }
    if (c) spill.set(k, c);
    return c;
  };
  return (e, n) => {
    const i = Math.floor(e / size);
    const j = Math.floor(n / size);
    const c = by.get(key(i, j)) ?? nearest(i, j);
    return c ? sampleNodes(c, e, n) : 0;
  };
}
