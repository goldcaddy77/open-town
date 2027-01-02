// Water outlines in a release: which layers hold them, and which squares each one lies in. An outline is filed whole in
// every square it touches, so each square opens its own lawn for the whole of it (roads already reach past their square).
import { WATER_LOOK_NAME } from "../../../engine/src/recipes/water";

type Pt = readonly [number, number];

/** Whether a layer's render spec makes its outlines water: a `surface` layer with the water look, or `level: true`. */
export function isWaterLayer(
  render: { recipe?: unknown; look?: unknown; level?: unknown } | null | undefined,
): boolean {
  return render?.recipe === "surface" && (render.look === WATER_LOOK_NAME || render.level === true);
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function segmentsMeet(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const [d1, d2, d3, d4] = [cross(c, d, a), cross(c, d, b), cross(a, b, c), cross(a, b, d)];
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function insideRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/**
 * The grid squares (`i_j`, each `size` metres across) that the outer rings touch, in local metres: a square is touched
 * when an edge crosses it, a vertex is in it, or it lies wholly inside a ring.
 */
export function cellsTouched(rings: readonly (readonly Pt[])[], size: number): string[] {
  const pts = rings.flat();
  if (!pts.length) return [];
  const [i0, i1] = [
    Math.floor(Math.min(...pts.map((p) => p[0])) / size),
    Math.floor(Math.max(...pts.map((p) => p[0])) / size),
  ];
  const [j0, j1] = [
    Math.floor(Math.min(...pts.map((p) => p[1])) / size),
    Math.floor(Math.max(...pts.map((p) => p[1])) / size),
  ];
  const out: string[] = [];
  for (let i = i0; i <= i1; i++)
    for (let j = j0; j <= j1; j++) {
      const [w, s, e, n] = [i * size, j * size, (i + 1) * size, (j + 1) * size];
      const corners: Pt[] = [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
      ];
      const touched = rings.some((ring) => {
        if (ring.some((p) => p[0] >= w && p[0] < e && p[1] >= s && p[1] < n)) return true;
        for (let k = 0; k < ring.length; k++) {
          const [a, b] = [ring[k]!, ring[(k + 1) % ring.length]!];
          for (let c = 0; c < 4; c++) if (segmentsMeet(a, b, corners[c]!, corners[(c + 1) % 4]!)) return true;
        }
        return insideRing(corners[0]!, ring);
      });
      if (touched) out.push(`${i}_${j}`);
    }
  return out;
}
