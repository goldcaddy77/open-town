// The barrier recipe: posts at every bend, instanced parts, and the same build twice.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import { barrier, finishColor, planBarrier } from "../src/recipes/barrier";
import type { RecipeContext } from "../src/recipes/types";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const bent: [number, number][] = [
  [0, 0],
  [10, 0],
  [10, 6],
  [4, 9],
];
const feature = (props: Record<string, unknown>): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: bent.map(([e, n]) => at(e, n)) },
    properties: { _id: "fence-1", ...props },
  }) as unknown as ChunkFeature;
const ctx = {
  frame: P,
  settings: {},
  materials: {},
  hash: () => 0,
  lowPower: false,
  groundHeight: () => 0,
} as RecipeContext;
const build = (props: Record<string, unknown>) => barrier.build([feature(props)], {} as never, ctx);

const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9;

test("a picket fence along a bent line has a post at every bend", () => {
  const plan = planBarrier(bent, "picket");
  for (const v of bent) expect(plan.posts.some((p) => near(p, v))).toBe(true);
  expect(plan.pickets.length).toBeGreaterThan(40);
});

test("posts and pickets are instanced, with sizes and positions as planned", () => {
  const { object } = build({ "barrier.kind": "picket", "barrier.height_m": 1.1 });
  const inst = object.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
  expect(inst).toHaveLength(2);
  const plan = planBarrier(bent, "picket", 1.1);
  const [posts, pickets] = inst as [THREE.InstancedMesh, THREE.InstancedMesh];
  expect(posts.count).toBe(plan.posts.length);
  expect(pickets.count).toBe(plan.pickets.length);
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  posts.getMatrixAt(plan.posts.length - 1, m);
  m.decompose(pos, new THREE.Quaternion(), scale);
  expect(pos.x).toBeCloseTo(4, 5);
  expect(pos.z).toBeCloseTo(-9, 5);
  expect(scale.y).toBeCloseTo(1.15, 5);
  // the two rails: 2 per run, 3 runs, 12 triangles per box
  const rails = object.children.find(
    (c): c is THREE.Mesh => c instanceof THREE.Mesh && !(c instanceof THREE.InstancedMesh),
  )!;
  expect(rails.geometry.getAttribute("position").count / 3).toBe(2 * 3 * 12);
});

test("a stone wall is solid with a block at each bend and no instances", () => {
  const { object, pickables } = build({ "barrier.kind": "stone_wall" });
  expect(object.children.some((c) => c instanceof THREE.InstancedMesh)).toBe(false);
  const mesh = pickables[0]!.mesh;
  expect(mesh.geometry.getAttribute("position").count / 3).toBe((3 + 2) * 12);
  expect(pickables[0]!.owner(0)).toBe(0);
});

test("barriers stand on the ground height", () => {
  const raised = { ...ctx, groundHeight: () => 2 } as RecipeContext;
  const base = barrier.build([feature({ "barrier.kind": "picket" })], {} as never, ctx);
  const up = barrier.build([feature({ "barrier.kind": "picket" })], {} as never, raised);
  const ys = (o: THREE.Object3D) => {
    const out: number[] = [];
    for (const c of o.children) {
      if (c instanceof THREE.InstancedMesh) {
        const m = new THREE.Matrix4();
        c.getMatrixAt(0, m);
        out.push(new THREE.Vector3().setFromMatrixPosition(m).y);
      } else {
        const pos = (c as THREE.Mesh).geometry.getAttribute("position");
        out.push(pos.getY(0));
      }
    }
    return out;
  };
  const a = ys(base.object);
  const b = ys(up.object);
  expect(b.length).toBe(a.length);
  a.forEach((y, i) => expect(b[i]!).toBeCloseTo(y + 2, 5));
  const wall = barrier.build([feature({ "barrier.kind": "stone_wall" })], {} as never, raised);
  const box = new THREE.Box3().setFromObject(wall.object);
  expect(box.min.y).toBeCloseTo(2, 5);
});

test("building twice gives the same triangles and matrices", () => {
  const a = build({ "barrier.kind": "picket", "barrier.finish": "white" });
  const b = build({ "barrier.kind": "picket", "barrier.finish": "white" });
  const dump = (o: THREE.Object3D) =>
    o.children.map((c) =>
      c instanceof THREE.InstancedMesh
        ? Array.from(c.instanceMatrix.array)
        : Array.from((c as THREE.Mesh).geometry.getAttribute("position").array),
    );
  expect(dump(a.object)).toEqual(dump(b.object));
});

test("an unknown kind falls back to a picket fence", () => {
  expect(build({ "barrier.kind": "moat" }).object.children.length).toBe(build({}).object.children.length);
});

test("runs and pickets follow the line on a diagonal, ends meeting the posts", () => {
  const diag: [number, number][] = [
    [0, 0],
    [10, 10],
  ];
  const plan = planBarrier(diag, "picket");
  for (const p of plan.pickets) expect(p.yaw).toBeCloseTo(Math.PI / 4, 9);
  const f = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: diag.map(([e, n]) => at(e, n)) },
    properties: { "barrier.kind": "stone_wall" },
  } as unknown as ChunkFeature;
  const { object } = barrier.build([f], {} as never, ctx);
  const pos = (object.children[0] as THREE.Mesh).geometry.getAttribute("position");
  const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
  // the wall spans east 0..10 and south 0..10 (z = -north), reaching both end vertices
  expect(box.min.x).toBeLessThan(0.2);
  expect(box.max.x).toBeGreaterThan(9.8);
  expect(box.min.z).toBeLessThan(-9.8);
  expect(box.max.z).toBeGreaterThan(-0.2);
  const mid = new THREE.Vector3();
  new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute).getCenter(mid);
  expect(mid.z).toBeCloseTo(-5, 1);
  // the wall lies along z = -x, so a mirrored (negated-yaw) build would fail here
  for (let k = 0; k < pos.count; k++) expect(Math.abs(pos.getX(k) + pos.getZ(k))).toBeLessThan(0.5);
  // a picket's local +x points along the line: (+sqrt2/2, 0, -sqrt2/2)
  const fence = barrier.build(
    [{ ...f, properties: { "barrier.kind": "picket" } } as unknown as ChunkFeature],
    {} as never,
    ctx,
  );
  const im = fence.object.children
    .filter((c) => c instanceof THREE.InstancedMesh)
    .pop() as THREE.InstancedMesh;
  const m = new THREE.Matrix4();
  im.getMatrixAt(0, m);
  const axis = new THREE.Vector3(1, 0, 0).transformDirection(m);
  expect(axis.x).toBeCloseTo(Math.SQRT1_2, 5);
  expect(axis.z).toBeCloseTo(-Math.SQRT1_2, 5);
});

test("no picket touches a post", () => {
  const plan = planBarrier(bent, "picket");
  const half = 0.05 + 0.035;
  for (const p of plan.pickets)
    for (const q of plan.posts) expect(Math.hypot(p.at[0] - q[0], p.at[1] - q[1])).toBeGreaterThan(half);
});

test("a closed line has one post and one corner at the closing vertex", () => {
  const sq: [number, number][] = [
    [0, 0],
    [5, 0],
    [5, 5],
    [0, 5],
    [0, 0],
  ];
  const plan = planBarrier(sq, "picket");
  expect(plan.closed).toBe(true);
  expect(plan.posts.filter((p) => near(p, [0, 0]))).toHaveLength(1);
});

test("an inherited object key is not a finish", () => {
  expect(finishColor("toString", "picket")).toBe("#f2f0ea");
});

test("over a crest a run is cut into bays that stay on the ground; on a straight slope it is one box", () => {
  const crest = { ...ctx, groundHeight: (e: number) => 1.2 - 0.02 * (e - 5) ** 2 } as RecipeContext;
  const slope = { ...ctx, groundHeight: (e: number) => 0.1 * e } as RecipeContext;
  const rails = (c: RecipeContext) => {
    const o = barrier.build([feature({ "barrier.kind": "stone_wall" })], {} as never, c).object;
    const mesh = o.children.find((x): x is THREE.Mesh => x instanceof THREE.Mesh)!;
    return mesh.geometry.getAttribute("position").count / 3;
  };
  // Three runs and two bend blocks: 12 triangles a box.
  expect(rails(slope)).toBe((3 + 2) * 12);
  expect(rails(crest)).toBeGreaterThan((3 + 2) * 12);
});
