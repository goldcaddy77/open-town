// A lake that lies in several squares is one body on the page: one mesh and one draw with one, two or four of its squares
// loaded, none once they go; every square opens its lawn at the one level the release carries.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import { surface, watersOf } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { WaterBodies } from "../src/streaming/waters";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const land = (e: number, n: number) => 0.02 * e + 0.2 * Math.sin(n / 9);
const ctx = (extra: Partial<RecipeContext> = {}): RecipeContext => ({
  frame,
  settings: {},
  materials: {},
  hash: () => 0,
  lowPower: true,
  groundHeight: land,
  baseHeight: land,
  ...extra,
});
/** A lake with an island, across the corner where four 200 m squares meet. */
const lake = (level?: number): ChunkFeature => {
  const round = (cx: number, cy: number, r: number) =>
    Array.from({ length: 25 }, (_, k) => {
      const a = (2 * Math.PI * (k % 24)) / 24;
      return at(cx + r * Math.cos(a), cy + r * Math.sin(a));
    });
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [round(200, 200, 80), round(200, 200, 15)] },
    properties: { _id: "lake", ...(level === undefined ? {} : { "water.level_m": level }) },
  } as never;
};
const spec = { recipe: "surface", level: true, look: "water" } as never;
const meshesOf = (roots: THREE.Object3D[]) => {
  const out: THREE.Mesh[] = [];
  for (const o of roots) o.traverse((c) => c instanceof THREE.Mesh && out.push(c));
  return out;
};

/** Loads `n` squares of the lake, each with its own group, as four streets would. */
function load(n: number) {
  const bodies = new WaterBodies();
  const groups = Array.from({ length: n }, () => new THREE.Group());
  const holders = groups.map((g) => bodies.holder(g));
  const built = holders.map((h, i) => {
    const b = surface.build([lake(3)], spec, ctx({ waters: h }));
    groups[i]!.add(b.object);
    return b;
  });
  return { bodies, groups, holders, built };
}

for (const n of [1, 2, 4])
  test(`the lake is one body and one mesh with ${n} of its squares loaded, and none after they go`, () => {
    const { bodies, groups, holders, built } = load(n);
    expect(bodies.count).toBe(1);
    expect(meshesOf([bodies.root])).toHaveLength(1);
    // Every square can still tap the lake.
    for (const b of built) expect(b.pickables.map((p) => p.mesh)).toEqual([meshesOf([bodies.root])[0]!]);
    for (const h of holders) h.release();
    expect(bodies.count).toBe(0);
    expect(meshesOf([bodies.root])).toHaveLength(0);
    // A second release changes nothing.
    for (const h of holders) h.release();
    expect(bodies.count).toBe(0);
  });

/** Whether a group is in the scene and visible, as the viewer asks it of a tile's group. */
const shownIn = (scene: THREE.Object3D) => (o: THREE.Object3D) => {
  let top = o;
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    if (!n.visible) return false;
    top = n;
  }
  return top === scene;
};

test("the lake stays while any square holds it, whichever square built it", () => {
  const { bodies, groups, holders } = load(3);
  holders[0]!.release();
  expect(bodies.count).toBe(1);
  expect(meshesOf([bodies.root])).toHaveLength(1);
  holders[1]!.release();
  holders[2]!.release();
  expect(bodies.count).toBe(0);
  expect(meshesOf([bodies.root, ...groups])).toHaveLength(0);
});

test("the lake stays drawn when the square that built it leaves the scene while another is shown", () => {
  const { bodies, groups } = load(2);
  const scene = new THREE.Scene();
  scene.add(bodies.root, groups[0]!, groups[1]!);
  scene.updateMatrixWorld(true);
  const shown = shownIn(scene);
  const [mesh] = meshesOf([bodies.root]) as [THREE.Mesh];
  expect(bodies.sync(shown)).toBe(true);
  expect(mesh.visible).toBe(true);
  // The first holder's tile is out of view: its group is taken out of the scene.
  groups[0]!.removeFromParent();
  expect(bodies.sync(shown)).toBe(false);
  expect(mesh.visible).toBe(true);
  // The past view hides the second one's street too: nothing shows the lake.
  groups[1]!.visible = false;
  expect(bodies.sync(shown)).toBe(true);
  expect(mesh.visible).toBe(false);
  // A square is shown again: the lake returns, placed where that square's group is.
  groups[0]!.position.set(0, 7, 0);
  groups[0]!.updateMatrixWorld(true);
  scene.add(groups[0]!);
  scene.updateMatrixWorld(true);
  expect(bodies.sync(shown)).toBe(true);
  expect(mesh.visible).toBe(true);
  expect(mesh.matrix.elements[13]).toBe(7);
});

test("the water answers its height at a point from the one body, and not over the island or off the lake", () => {
  const { bodies } = load(2);
  expect(bodies.heightAt(200 + 50, 200)).toBeCloseTo(3.02, 1);
  expect(bodies.heightAt(200, 200)).toBeNull();
  expect(bodies.heightAt(900, 900)).toBeNull();
});

test("a body is drawn again by a square that comes after all the others went", () => {
  const { bodies, holders } = load(2);
  for (const h of holders) h.release();
  const group = new THREE.Group();
  surface.build([lake(3)], spec, ctx({ waters: bodies.holder(group) }));
  expect(bodies.count).toBe(1);
  expect(meshesOf([bodies.root])).toHaveLength(1);
});

test("without a body registry each square draws its own water, as a small area does", () => {
  const b = surface.build([lake(3)], spec, ctx());
  expect(meshesOf([b.object])).toHaveLength(1);
  expect(b.waterHeightAt?.(250, 200)).not.toBeNull();
});

test("two squares open their lawn at the one level the release carries, whatever ground each sees", () => {
  const [a, b] = [
    watersOf([lake(2.5)], spec, frame, land),
    watersOf([lake(2.5)], spec, frame, (e, n) => land(e, n) + 0.7),
  ];
  expect(a[0]!.level).toBe(2.5);
  expect(b[0]!.level).toBe(2.5);
  // An older release carries none: each square works its own level out from the ground it sees.
  const [old, older] = [
    watersOf([lake()], spec, frame, land),
    watersOf([lake()], spec, frame, (e, n) => land(e, n) + 0.7),
  ];
  expect(older[0]!.level).not.toBe(old[0]!.level);
});

test("a shared lake keeps its outline for the shore mask, and settling gives it their material", async () => {
  const { bodies, groups } = load(2);
  const scene = new THREE.Scene();
  scene.add(bodies.root, ...groups);
  scene.updateMatrixWorld(true);
  const [mesh] = meshesOf([bodies.root]) as [THREE.Mesh];
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(200, 60, -200);
  camera.lookAt(200, 0, -200);
  camera.updateMatrixWorld(true);
  await bodies.settle(camera, shownIn(scene));
  expect(mesh.visible).toBe(true);
  expect((mesh.material as THREE.Material).type).toBe("ShaderMaterial");
  expect((mesh.userData.waterSurvey as { water: unknown[] }).water.length).toBeGreaterThan(0);
});
