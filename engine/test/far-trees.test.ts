// A far tree is a card the shader turns to the walker, so a tap is tested against its crown, from any side.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { CROWN_FORMS } from "../src/recipes/crown-sheet";
import { type FarTree, farTreeMeshes, farTreeRoot } from "../src/render/far-trees";

const tree = (seed: number, leafy = true): FarTree => ({
  at: [0, 0, -60],
  crownBaseM: 4,
  heightM: 14,
  spreadM: 8,
  seed,
  form: CROWN_FORMS.indexOf("Quercus"),
  leafy,
});

const tap = (mesh: THREE.InstancedMesh, x: number): number => {
  mesh.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 9, 0), new THREE.Vector3(0, 0, -1));
  return ray.intersectObject(mesh, false).length;
};

test("a tap 1 m beside the middle of a far crown hits it whatever way its card is turned", () => {
  // A seed whose turn is about a quarter turn leaves the raw card edge-on to a ray along the scene's z axis.
  for (const seed of [0, 1571, 3141, 4712]) {
    const [mesh] = farTreeMeshes([tree(seed)]);
    expect(tap(mesh!, 1)).toBe(1);
    // Past the crown's 4 m radius, and over its top, the tap goes through.
    expect(tap(mesh!, 4.5)).toBe(0);
    expect(tap(mesh!, 0)).toBe(1);
  }
});

test("a far tree's trunk strip ends at the ground and a bare tree is drawn as the strip alone", () => {
  const leafy = tree(5);
  expect(farTreeRoot(leafy)).toBeCloseTo(-(4 + 5) / 5, 9);
  const meshes = farTreeMeshes([leafy, tree(6, false)]);
  expect(meshes.map((m) => m.geometry.index!.count / 3)).toEqual([4, 2]);
});
