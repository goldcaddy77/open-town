// Water stops the car, except on a road: a street's own surface, and a bridge that carries one across, stays open.
type Point = readonly [number, number];
/** The street centre lines and their widths, as the town's outlines give them. */
export type Roads = readonly { line: readonly Point[]; width: number }[];

/** Squared distance from a point to a segment. */
function segmentDistance2(e: number, n: number, a: Point, b: Point): number {
  const [de, dn] = [b[0] - a[0], b[1] - a[1]];
  const len2 = de * de + dn * dn;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((e - a[0]) * de + (n - a[1]) * dn) / len2));
  return (e - a[0] - t * de) ** 2 + (n - a[1] - t * dn) ** 2;
}

/** Whether a point lies on a road's own surface: within half its width of a centre line. */
export function onRoad(e: number, n: number, roads: Roads): boolean {
  for (const r of roads) {
    const half2 = (r.width / 2) ** 2;
    for (let i = 1; i < r.line.length; i++)
      if (segmentDistance2(e, n, r.line[i - 1]!, r.line[i]!) <= half2) return true;
  }
  return false;
}
