// The `surface` recipe: flat paving over a polygon, for driveways. A `cut` driveway draws no paving
// here: the ground draws its floor and walls (see `Ground`). Same ring, same triangles.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { planDriveway, triangulate } from "../driveway";
import { polygonArea } from "../ground";
import { type Built, defineRecipe, type RecipeContext, ringsOf } from "./types";

/** Paving sits this far above the ground so it never fights it, metres. */
export const SURFACE_LIFT_M = 0.02;

/** Longest triangle side kept on ground that is not a plane, metres. */
const MAX_SIDE_M = 2.5;
/** Ground within this of a plane over a triangle's corners counts as flat, metres. */
const FLAT_M = 0.01;

type P = readonly [number, number];

/** Whether the ground over a triangle is a plane, tested on a lattice of 15 points. */
function planar(t: readonly [P, P, P], ground: (e: number, n: number) => number): boolean {
  const h = t.map((v) => ground(v[0], v[1])) as [number, number, number];
  for (let i = 0; i <= 4; i++)
    for (let j = 0; i + j <= 4; j++) {
      const [u, v] = [i / 4, j / 4];
      const w = 1 - u - v;
      const e = t[0][0] * w + t[1][0] * u + t[2][0] * v;
      const n = t[0][1] * w + t[1][1] * u + t[2][1] * v;
      if (Math.abs(ground(e, n) - (h[0] * w + h[1] * u + h[2] * v)) > FLAT_M) return false;
    }
  return true;
}

/** A triangle, split in four while it is long and the ground under it is not a plane. */
function split(t: readonly [P, P, P], ground: (e: number, n: number) => number): (readonly [P, P, P])[] {
  const side = Math.max(
    Math.hypot(t[1][0] - t[0][0], t[1][1] - t[0][1]),
    Math.hypot(t[2][0] - t[1][0], t[2][1] - t[1][1]),
    Math.hypot(t[0][0] - t[2][0], t[0][1] - t[2][1]),
  );
  if (side <= MAX_SIDE_M || planar(t, ground)) return [t];
  const m = (a: P, b: P): P => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [ab, bc, ca] = [m(t[0], t[1]), m(t[1], t[2]), m(t[2], t[0])];
  return [
    [t[0], ab, ca],
    [ab, t[1], bc],
    [ca, bc, t[2]],
    [ab, bc, ca],
  ].flatMap((x) => split(x as [P, P, P], ground));
}

/** An outline bigger than this is a body of water, not paving, whatever the layer says, square metres. */
export const LEVEL_AREA_M2 = 2000;

/** The height of a level body: a low quantile of the ground along its shore, so one stray low vertex does not sink it. */
function shoreLevel(ring: readonly P[], ground: (e: number, n: number) => number): number {
  const h = ring.map((v) => ground(v[0], v[1])).sort((a, b) => a - b);
  return h[Math.floor((h.length - 1) * 0.1)] ?? 0;
}

/**
 * Flat triangle list [e, h, -n] for one outline; on sloping ground the triangles are cut to follow it.
 * A `level` outline (water) is not cut: its triangles are the outline's own, all at the one height of its low
 * shore, so a pond of any size is a few triangles and lies level.
 */
export function surfaceTriangles(
  ring: readonly [number, number][],
  ground: (e: number, n: number) => number,
  level = false,
) {
  const pos: number[] = [];
  const q = planDriveway(ring, {}).ring;
  const flatAt = level ? shoreLevel(q, ground) : 0;
  for (const t of triangulate(q)) {
    const tri = [q[t[0]]!, q[t[1]]!, q[t[2]]!] as const;
    if (level) {
      for (const v of tri) pos.push(v[0], flatAt + SURFACE_LIFT_M, -v[1]);
      continue;
    }
    for (const piece of split(tri, ground))
      for (const v of piece) pos.push(v[0], ground(v[0], v[1]) + SURFACE_LIFT_M, -v[1]);
  }
  return pos;
}

export const surface = defineRecipe({
  name: "surface",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const pos: number[] = [];
    const owners: number[] = [];
    features.forEach((f, i) => {
      for (const ring of ringsOf(f, ctx.frame)) {
        // A cut that Ground takes is drawn by Ground; a cut with no usable drop or outline is flat paving.
        const plan = planDriveway(ring, {
          kind: f.properties["driveway.kind"],
          garage_drop_m: f.properties["driveway.garage_drop_m"],
        });
        if (plan.cut) continue;
        const level = spec.level === true || (spec.level !== false && polygonArea(ring) > LEVEL_AREA_M2);
        const tri = surfaceTriangles(ring, ctx.groundHeight, level);
        // A loop, not `push(...tri)`: a spread of a long list overflows the call stack.
        for (const v of tri) pos.push(v);
        for (let k = 0; k < tri.length / 9; k++) owners.push(i);
      }
    });
    const group = new THREE.Group();
    group.name = "surface";
    const pickables: Built["pickables"] = [];
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      const color = typeof spec.color === "string" ? spec.color : "#8d8b86";
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }));
      mesh.receiveShadow = true;
      group.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }
    return { object: group, pickables, features };
  },
});
