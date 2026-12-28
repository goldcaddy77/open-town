// The `tree` recipe: a trunk and a crown per point, sized from height and trunk diameter when the
// layer has them. Detailed species models are a later recipe.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { mergeNonIndexed } from "./prop";
import { type Built, defineRecipe, num, pointOf, type RecipeContext } from "./types";

export const tree = defineRecipe({
  name: "tree",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const trunks: THREE.BufferGeometry[] = [];
    const crowns: THREE.BufferGeometry[] = [];
    const trunkOwners: number[] = [];
    const crownOwners: number[] = [];
    features.forEach((f, i) => {
      const at = pointOf(f, ctx.frame);
      if (!at) return;
      const h = Math.max(2, num(f, spec, "height", "tree.height_m") ?? Number(spec.default_height_m ?? 8));
      const dbh = num(f, spec, "trunk", "tree.dbh_m") ?? h * 0.025;
      const r = Math.max(0.06, dbh / 2);
      const t = new THREE.CylinderGeometry(r * 0.8, r, h * 0.55, 8)
        .translate(at[0], (h * 0.55) / 2, -at[1])
        .toNonIndexed();
      const crown = new THREE.IcosahedronGeometry(Math.max(1, h * 0.3), 1)
        .scale(1, 0.85, 1)
        .translate(at[0], h * 0.62, -at[1])
        .toNonIndexed();
      trunks.push(t);
      crowns.push(crown);
      for (let k = 0; k < t.attributes.position!.count / 3; k++) trunkOwners.push(i);
      for (let k = 0; k < crown.attributes.position!.count / 3; k++) crownOwners.push(i);
    });
    const group = new THREE.Group();
    group.name = "tree";
    const pickables: Built["pickables"] = [];
    if (trunks.length) {
      const tm = new THREE.Mesh(mergeNonIndexed(trunks), new THREE.MeshLambertMaterial({ color: "#5b4636" }));
      const cm = new THREE.Mesh(
        mergeNonIndexed(crowns),
        new THREE.MeshLambertMaterial({ color: "#4f7a3a", flatShading: true }),
      );
      for (const m of [tm, cm]) {
        m.castShadow = !ctx.lowPower;
        group.add(m);
      }
      pickables.push({ mesh: tm, owner: (face) => trunkOwners[face] ?? -1 });
      pickables.push({ mesh: cm, owner: (face) => crownOwners[face] ?? -1 });
    }
    return { object: group, pickables, features };
  },
});
