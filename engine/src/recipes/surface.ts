// The `surface` recipe: flat paving over a polygon, for driveways. A `cut` driveway draws no paving
// here: the ground draws its floor and walls (see `Ground`). Same ring, same triangles.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { planDriveway, triangulate } from "../driveway";
import { type Built, defineRecipe, type RecipeContext, ringsOf } from "./types";

/** Paving sits this far above the ground so it never fights it, metres. */
export const SURFACE_LIFT_M = 0.02;

/** Flat triangle list [e, h, -n] for one outline. */
export function surfaceTriangles(
  ring: readonly [number, number][],
  ground: (e: number, n: number) => number,
) {
  const pos: number[] = [];
  const q = planDriveway(ring, {}).ring;
  for (const t of triangulate(q))
    for (const k of t) {
      const v = q[k]!;
      pos.push(v[0], ground(v[0], v[1]) + SURFACE_LIFT_M, -v[1]);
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
        const tri = surfaceTriangles(ring, ctx.groundHeight);
        pos.push(...tri);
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
