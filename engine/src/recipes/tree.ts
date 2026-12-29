// The `tree` recipe: each tree is drawn in summer leaf from its habit (a shape from a closed set)
// at its own height, crown spread and trunk size. Crowns are instanced, three seeded variants per
// habit, so draw calls follow the number of habits in use, never the number of trees or how far
// apart they stand. Each tree switches to a far level (trunks and four-sided cones) once the
// camera is past `FAR_DISTANCE_M` of that tree.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import { TREE_HABITS } from "@opentown/contracts";
import * as THREE from "three";
import { crownGeometry, habitFor, treeInputs, treeSize, trunkGeometry, VARIANTS } from "./tree-habits";
import { type Built, defineRecipe, pointOf, type RecipeContext } from "./types";

export const FAR_DISTANCE_M = 150;
/** How far the camera moves before trees are sorted into near and far again. */
export const MOVE_M = 10;

const LEAF = "#4f7a3a";
const CONIFER_LEAF = "#2f5a3a";

type Put = { owner: number; at: [number, number]; size: ReturnType<typeof treeSize>["size"]; kind: string };

type Level = {
  mesh: THREE.InstancedMesh;
  members: number[];
  matrices: THREE.Matrix4[];
  far: boolean;
  chosen: number[];
  owner: (n: number) => number;
};

/**
 * One layer-wide set of near and far instanced meshes. Each tree is placed in near or far by its own
 * distance to the camera, re-sorted when the camera has moved a little.
 */
export class TreeLevels extends THREE.LOD {
  private levelList: Level[] = [];
  private last: THREE.Vector3 | null = null;
  constructor(private spots: [number, number][]) {
    super();
  }
  addMesh(
    mesh: THREE.InstancedMesh,
    members: number[],
    matrices: THREE.Matrix4[],
    far: boolean,
    ownerOf: (tree: number) => number,
  ): Level {
    const level: Level = {
      mesh,
      members,
      matrices,
      far,
      chosen: [],
      owner: (n) => (level.chosen[n] === undefined ? -1 : ownerOf(level.chosen[n]!)),
    };
    this.levelList.push(level);
    this.add(mesh);
    return level;
  }
  /** Sorts every tree into near or far for a camera at `cam` (null puts them all near). */
  partition(cam: THREE.Vector3 | null) {
    const m2 = FAR_DISTANCE_M * FAR_DISTANCE_M;
    for (const l of this.levelList) {
      l.chosen = l.members.filter((i) => {
        if (!cam) return !l.far;
        const [x, z] = this.spots[i]!;
        return (x - cam.x) ** 2 + (z - cam.z) ** 2 >= m2 === l.far;
      });
      l.chosen.forEach((i, n) => {
        l.mesh.setMatrixAt(n, l.matrices[i] as THREE.Matrix4);
      });
      l.mesh.count = l.chosen.length;
      l.mesh.visible = l.chosen.length > 0;
      l.mesh.instanceMatrix.needsUpdate = true;
      l.mesh.boundingSphere = null;
    }
  }
  override update(camera: THREE.Camera) {
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (this.last && this.last.distanceTo(at) < MOVE_M) return;
    this.last = at;
    this.partition(at);
  }
}

export const tree = defineRecipe({
  name: "tree",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const table = (ctx.settings["tree.habit_table"] as Record<string, unknown> | undefined) ?? {};
    const fallback = ctx.settings["tree.default_habit"] ?? "round";
    const defaultHeight = Number(spec.default_height_m ?? 8);
    const all: Put[] = [];
    features.forEach((f, i) => {
      const at = pointOf(f, ctx.frame);
<<<<<<< HEAD
      if (!at || f.properties["tree.standing"] === false) return;
      const habit = habitFor(f.properties["tree.habit"], f.properties["tree.species"], table, fallback);
      const { size } = treeSize(habit, treeInputs(f, spec), defaultHeight);
      const variant = ctx.hash(String(f.properties._id ?? i)) % VARIANTS;
      all.push({ owner: i, at, size, kind: `${habit}:${variant}` });
=======
      if (!at) return;
      const h = Math.max(2, num(f, spec, "height", "tree.height_m") ?? Number(spec.default_height_m ?? 8));
      const dbh = num(f, spec, "trunk", "tree.dbh_m") ?? h * 0.025;
      const r = Math.max(0.06, dbh / 2);
      const gy = ctx.groundHeight(at[0], at[1]);
      const t = new THREE.CylinderGeometry(r * 0.8, r, h * 0.55, 8)
        .translate(at[0], gy + (h * 0.55) / 2, -at[1])
        .toNonIndexed();
      const crown = new THREE.IcosahedronGeometry(Math.max(1, h * 0.3), 1)
        .scale(1, 0.85, 1)
        .translate(at[0], gy + h * 0.62, -at[1])
        .toNonIndexed();
      trunks.push(t);
      crowns.push(crown);
      for (let k = 0; k < t.attributes.position!.count / 3; k++) trunkOwners.push(i);
      for (let k = 0; k < crown.attributes.position!.count / 3; k++) crownOwners.push(i);
>>>>>>> 27277632 (CAD-3302: walker slides stay out of buildings, wall ends block alike, walks follow the ground)
    });

    const q = new THREE.Quaternion();
    const trunkMat = new THREE.MeshLambertMaterial({ color: "#5b4636" });
    const leafMat = (conifer: boolean, side?: THREE.Side) =>
      new THREE.MeshLambertMaterial({
        color: conifer ? CONIFER_LEAF : LEAF,
        flatShading: true,
        ...(side === undefined ? {} : { side }),
      });
    const nearLeaf = leafMat(false, THREE.DoubleSide);
    const nearConifer = leafMat(true, THREE.DoubleSide);

    // Each tree's trunk and crown matrix is worked out once, in the layer's own frame.
    const trunkM = all.map((p) => {
      // The trunk runs to the top of the crown's first third so it shows through the leaves,
      // and never above the tree's own height.
      const h = Math.min(
        p.size.height,
        Math.max(0.5, p.size.crownBase + (p.size.height - p.size.crownBase) * 0.4),
      );
      return new THREE.Matrix4().compose(
        new THREE.Vector3(p.at[0], 0, -p.at[1]),
        q,
        new THREE.Vector3(p.size.trunkRadius, h, p.size.trunkRadius),
      );
    });
    const crownM = all.map((p) =>
      new THREE.Matrix4().compose(
        new THREE.Vector3(p.at[0], p.size.crownBase, -p.at[1]),
        q,
        new THREE.Vector3(p.size.spread, p.size.height - p.size.crownBase, p.size.spread),
      ),
    );

    const layer = new TreeLevels(all.map((p) => [p.at[0], -p.at[1]] as [number, number]));
    layer.name = "tree";
    const pickables: Built["pickables"] = [];
    const add = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      members: number[],
      matrices: THREE.Matrix4[],
      far: boolean,
    ) => {
      if (!members.length) return;
      const mesh = new THREE.InstancedMesh(geometry, material, members.length);
      mesh.castShadow = !ctx.lowPower;
      const level = layer.addMesh(mesh, members, matrices, far, (i) => all[i]!.owner);
      pickables.push({ mesh, owner: level.owner });
    };

    const every = all.map((_, i) => i);
    add(trunkGeometry(), trunkMat, every, trunkM, false);
    add(trunkGeometry(true), trunkMat, every, trunkM, true);
    const farPuts: Record<"leaf" | "conifer", number[]> = { leaf: [], conifer: [] };
    for (const habit of TREE_HABITS) {
      const conifer = habit === "conifer";
      for (let v = 0; v < VARIANTS; v++) {
        const members = every.filter((i) => all[i]!.kind === `${habit}:${v}`);
        if (!members.length) continue;
        add(crownGeometry(habit, v), conifer ? nearConifer : nearLeaf, members, crownM, false);
        farPuts[conifer ? "conifer" : "leaf"].push(...members);
      }
    }
    add(crownGeometry("round", 0, true), leafMat(false), farPuts.leaf, crownM, true);
    add(crownGeometry("round", 0, true), leafMat(true), farPuts.conifer, crownM, true);
    layer.partition(null);
    return { object: layer, pickables, features };
  },
});
