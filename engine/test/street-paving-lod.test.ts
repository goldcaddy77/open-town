// The same driveway and front walk on the ground a walker draws (`Terrain`'s pieces: fine near, coarse far), seen from
// where the walker stands at the yard, 25 m and 60 m off, and 150 m off: the paving is the top surface from the house to the
// sidewalk's back edge, and no paving lies over the sidewalk, on flat land and on sloping, noisy land.
// Takes about 4 s: it meshes the block from four standing places on two lands.
import { describe, expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { Ground, type Pt } from "../src/ground";
import { roadWays } from "../src/recipes/ribbon";
import { healSeams } from "../src/seams";
import { flatWithin, isFlat, selectLeaves, sharedNodes } from "../src/terrain-lod";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const street = {
  type: "Feature",
  geometry: { type: "LineString", coordinates: [at(-60, 0), at(60, 0)] },
  properties: { _id: "s", "road.surface_width_m": 7, "road.sidewalk_left_m": 2, "road.sidewalk_right_m": 2 },
} as unknown as ChunkFeature;
/** The sidewalk north of the street reaches n 5.65. */
const BACK_EDGE_N = 3.5 + 0.15 + 2;
const rect = (e: number, n: number, w: number, d: number): Pt[] => [
  [e, n],
  [e + w, n],
  [e + w, n + d],
  [e, n + d],
];
const drive = rect(2, 3, 3, 17);
const walk = rect(8, 3, 1.2, 14);

const lands: Record<string, (e: number, n: number) => number> = {
  flat: () => 0,
  sloping: (e, n) =>
    0.05 * e + 0.08 * n + 0.35 * Math.sin(e / 6) + 0.3 * Math.cos(n / 5) + 0.04 * Math.sin(e * 3.1 + n * 2.3),
};
/** Where the walker stands: in the yard, and 25 m, 60 m and 150 m away from it. */
const walkers: Pt[] = [
  [5, 12],
  [5, 37],
  [5, 72],
  [5, 160],
];

/** The top of the drawn triangles over a point: its height and whether the paving is it. */
function topOver(
  lists: readonly [number[], boolean][],
  e: number,
  n: number,
): { y: number; paving: boolean } | null {
  let top: { y: number; paving: boolean } | null = null;
  for (const [a, paving] of lists)
    for (let i = 0; i + 8 < a.length; i += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = a.slice(i, i + 9) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      if (e < Math.min(ax, bx, cx) || e > Math.max(ax, bx, cx)) continue;
      const [an, bn, cn] = [-az, -bz, -cz];
      const den = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
      if (Math.abs(den) < 1e-12) continue;
      const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / den;
      const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / den;
      const w = 1 - u - v;
      if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
      const y = u * ay + v * by + w * cy;
      if (!top || y > top.y + 1e-9) top = { y, paving };
    }
  return top;
}

describe("paving on the ground a walker draws", () => {
  for (const [name, land] of Object.entries(lands)) {
    test(`on ${name} land it is the top surface to the sidewalk's back edge from every standing place, and none lies on the sidewalk`, () => {
      const ways = [...roadWays([street], { recipe: "ribbon" } as never, frame, land, 0.06).values()];
      const g = new Ground({
        base: land,
        ways,
        pavings: [
          { polygon: drive, rank: 0, group: 0, tag: 0 },
          { polygon: walk, rank: 1, group: 0, tag: 1 },
        ],
      });
      for (const walker of walkers) {
        const leaves = selectLeaves(
          [-64, -64],
          [64, 192],
          walker,
          (m, s, d) =>
            !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
          (m, s, tol) => g.simplifiable(m, [m[0] + s, m[1] + s], tol),
          (m, s) => g.touches(m, [m[0] + s, m[1] + s]),
        );
        const shared = sharedNodes(leaves);
        const grass: number[] = [];
        const paving: number[] = [];
        leaves.forEach((l, i) => {
          const m = g.mesh(
            l.min,
            [l.min[0] + l.size, l.min[1] + l.size],
            l.size / l.cells,
            shared[i]!,
            l.simplify ?? 0,
          );
          for (const v of m.ground) grass.push(v);
          for (const v of m.paving[0] ?? []) paving.push(v);
        });
        const lists: [number[], boolean][] = [
          [healSeams(grass, paving), false],
          [healSeams(paving, grass), true],
        ];
        let sampled = 0;
        const wrong: string[] = [];
        for (const ring of [drive, walk])
          for (let e = ring[0]![0] + 0.05; e < ring[1]![0]; e += 0.1)
            for (let n = BACK_EDGE_N + 0.05; n < ring[2]![1] - 0.02; n += 0.1) {
              sampled++;
              if (!topOver(lists, e, n)?.paving) wrong.push(`${walker} ${e.toFixed(2)},${n.toFixed(2)}`);
            }
        expect(sampled).toBeGreaterThan(500);
        expect(wrong).toEqual([]);
        // Nothing of the paving is laid over the sidewalk: the ground is open there.
        const lowest = Math.min(
          ...Array.from({ length: (paving.length / 9) * 3 }, (_, k) => -paving[k * 3 + 2]!),
        );
        expect(lowest).toBeGreaterThanOrEqual(BACK_EDGE_N - 0.02);
      }
    });
  }
});
