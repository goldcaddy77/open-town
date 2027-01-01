// A skirt along a straight road follows the ground beside it where a steeper side road dips away mid-span: the road's
// own height has no bend there, but the skirt is cut where its depth does, so no gap shows to the sky under its edge.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { Ground, type Pt } from "../src/ground";
import { ribbon, roadWays } from "../src/recipes/ribbon";
import type { RecipeContext } from "../src/recipes/types";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const road = (id: string, pts: Pt[]): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => at(e, n)) },
    properties: { _id: id, "road.surface_width_m": 7, "road.sidewalk_left_m": 2, "road.sidewalk_right_m": 2 },
  }) as unknown as ChunkFeature;
const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
/** Flat north of n = -6; south of n = -9 it drops 3 m in a trench around e = 0. */
const base = (e: number, n: number) => -3 * smooth((-n - 6) / 3) * Math.exp(-((e / 12) ** 2));

test("a skirt beside a straight, level road reaches down into a trench that falls away mid-span", () => {
  const roads = [
    road("main", [
      [-40, 0],
      [40, 0],
    ]),
    road("side", [
      [0, -40],
      // Ends short of the main road's sidewalk: a road that reaches it opens the sidewalk (street-junction.test.ts).
      [0, -8],
    ]),
  ];
  const spec = { recipe: "ribbon" } as never;
  const ways = roadWays(roads, spec, frame, base, 0.06);
  const g = new Ground({ base, ways: [...ways.values()] });
  const ctx: RecipeContext = {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: base,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways: [],
  };
  const mesh = ribbon.build(roads, spec, ctx).object;
  let lowest = Number.POSITIVE_INFINITY;
  mesh.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const p = m.geometry.getAttribute("position");
    for (let k = 0; k < p.count; k++)
      // Three.js z is south: the main road's south skirt, across the trench.
      if (Math.abs(p.getX(k)) < 1 && Math.abs(p.getZ(k) - 5.65) < 0.2) lowest = Math.min(lowest, p.getY(k));
  });
  // The land beside the trench's road edge is about 1 m down: the skirt must hang below it, not stop at 0.5 m.
  expect(lowest).toBeLessThan(-1.0);
});
