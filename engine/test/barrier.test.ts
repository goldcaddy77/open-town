// The barrier recipe: posts at every bend, instanced parts, and the same build twice.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import {
  type BarrierLevels,
  barrier,
  chooseNear,
  finishColor,
  MOVE_M,
  NEAR_DROP_M,
  NEAR_M,
  PIECE_M,
  planBarrier,
} from "../src/recipes/barrier";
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
/** Builds, then picks the posts and pickets near a camera at the origin of the fence. */
const build = (props: Record<string, unknown>, c: RecipeContext = ctx) => {
  const built = barrier.build([feature(props)], {} as never, c);
  (built.object as BarrierLevels).partition(new THREE.Vector3(5, 0, -3));
  return built;
};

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
  const base = build({ "barrier.kind": "picket" });
  const up = build({ "barrier.kind": "picket" }, raised);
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
  for (const [i, y] of a.entries()) expect(b[i]!).toBeCloseTo(y + 2, 5);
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
  (fence.object as BarrierLevels).partition(new THREE.Vector3(5, 0, -5));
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

test("posts and pickets are drawn only near the camera, held out to a wider distance", () => {
  const far = Array.from({ length: 4 }, (_, i) => (i < 2 ? NEAR_M - 1 : NEAR_M + 1));
  expect(chooseNear(far, null, 10)).toEqual([0, 1]);
  // one already near holds until the drop distance, one new is not picked up there
  expect(chooseNear([NEAR_M + 1, NEAR_M + 1], Uint8Array.of(1, 0), 10)).toEqual([0]);
  expect(chooseNear([NEAR_DROP_M + 1], Uint8Array.of(1), 10)).toEqual([]);
  expect(chooseNear([1, 2, 3, 4], null, 2)).toEqual([0, 1]);

  const built = build({ "barrier.kind": "picket" });
  const levels = built.object as BarrierLevels;
  const counts = () =>
    levels.children
      .filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
      .map((c) => c.count);
  expect(counts().every((n) => n > 0)).toBe(true);
  levels.partition(new THREE.Vector3(500, 0, 500));
  expect(counts()).toEqual([0, 0]);
  const rails = levels.children.filter((c) => !(c instanceof THREE.InstancedMesh));
  expect(rails.length).toBe(1);
  levels.partition(null);
  expect(counts()).toEqual([0, 0]);
});

test("the camera must move 10 m before posts are chosen again", () => {
  const levels = build({ "barrier.kind": "picket" }).object as BarrierLevels;
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(5, 1.6, -3);
  cam.updateMatrixWorld(true);
  levels.update(cam);
  const posts = levels.children.find((c) => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh;
  expect(posts.count).toBeGreaterThan(0);
  // outside NEAR_DROP_M of the fence end at x = 10
  cam.position.set(10 + NEAR_DROP_M + 5, 1.6, -3);
  cam.updateMatrixWorld(true);
  levels.update(cam);
  expect(posts.count).toBe(0);
  // a step under MOVE_M brings the fence inside NEAR_M but picks nothing new
  cam.position.set(10 + NEAR_DROP_M + 5 - (MOVE_M - 1), 1.6, -3);
  cam.updateMatrixWorld(true);
  levels.update(cam);
  expect(posts.count).toBe(0);
  // a step past MOVE_M picks again
  cam.position.set(10 + NEAR_M - 5, 1.6, -3);
  cam.updateMatrixWorld(true);
  levels.update(cam);
  expect(posts.count).toBeGreaterThan(0);
  cam.position.set(5, 1.6, -3);
  cam.updateMatrixWorld(true);
  levels.update(cam);
  expect(posts.count).toBeGreaterThan(0);
});

test("a long fence is cut into pieces of at most 100 m, each owned by its fence", () => {
  const f = (id: number): ChunkFeature =>
    ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [at(0, id * 50), at(450, id * 50)] },
      properties: { _id: `long-${id}`, "barrier.kind": "stone_wall" },
    }) as unknown as ChunkFeature;
  const { object, pickables } = barrier.build([f(0), f(1)], {} as never, ctx);
  // 450 m is five pieces of 90 m, 12 triangles each, for each of the two fences
  const tris = (object.children as THREE.Mesh[]).reduce(
    (n, m) => n + m.geometry.getAttribute("position").count / 3,
    0,
  );
  expect(tris).toBe(2 * 5 * 12);
  const owned = new Set<number>();
  for (const p of pickables) {
    const n = (p.mesh as THREE.Mesh).geometry.getAttribute("position").count / 3;
    for (let k = 0; k < n; k++) owned.add(p.owner(k));
  }
  expect(owned).toEqual(new Set([0, 1]));
  // a wide area is cut into several meshes, so the ones out of view are not drawn
  expect(object.children.length).toBeGreaterThan(1);
  expect(PIECE_M).toBe(100);
});

test("a tap on a panel, a near post or a near picket names its fence", () => {
  const mk = (id: number, e: number): ChunkFeature =>
    ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [at(e, 0), at(e + 10, 0)] },
      properties: { _id: `f-${id}`, "barrier.kind": "picket" },
    }) as unknown as ChunkFeature;
  const built = barrier.build([mk(0, 0), mk(1, 20)], {} as never, ctx);
  (built.object as BarrierLevels).partition(new THREE.Vector3(15, 0, 0));
  const owners = new Set<number>();
  for (const p of built.pickables) {
    const n = p.mesh instanceof THREE.InstancedMesh ? p.mesh.count : 1;
    for (let k = 0; k < n; k++) owners.add(p.owner(k));
  }
  expect(owners).toEqual(new Set([0, 1]));
  // every triangle of each panel mesh maps to a fence, and both fences are named
  const panelOwners = new Set<number>();
  for (const p of built.pickables.filter((q) => !(q.mesh instanceof THREE.InstancedMesh))) {
    const n = (p.mesh as THREE.Mesh).geometry.getAttribute("position").count / 3;
    for (let k = 0; k < n; k++) panelOwners.add(p.owner(k));
  }
  expect(panelOwners).toEqual(new Set([0, 1]));
  const inst = built.pickables.filter((p) => p.mesh instanceof THREE.InstancedMesh);
  for (const p of inst) {
    const m = p.mesh as THREE.InstancedMesh;
    const mat = new THREE.Matrix4();
    for (let k = 0; k < m.count; k++) {
      m.getMatrixAt(k, mat);
      const x = new THREE.Vector3().setFromMatrixPosition(mat).x;
      expect(p.owner(k)).toBe(x < 15 ? 0 : 1);
    }
  }
});

test("a white board fence has a cap rail and a wider post; a natural one does not", () => {
  const tris = (props: Record<string, unknown>) =>
    build(props)
      .object.children.filter((c) => !(c instanceof THREE.InstancedMesh))
      .reduce((n, c) => n + (c as THREE.Mesh).geometry.getAttribute("position").count / 3, 0);
  const postW = (props: Record<string, unknown>) => {
    const im = build(props).object.children.find(
      (c) => c instanceof THREE.InstancedMesh,
    ) as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    im.getMatrixAt(0, m);
    return new THREE.Vector3().setFromMatrixColumn(m, 0).length();
  };
  expect(tris({ "barrier.kind": "board", "barrier.finish": "white" })).toBe(3 * 12 * 2);
  expect(tris({ "barrier.kind": "board", "barrier.finish": "natural" })).toBe(3 * 12);
  expect(postW({ "barrier.kind": "board", "barrier.finish": "white" })).toBeGreaterThan(
    postW({ "barrier.kind": "board", "barrier.finish": "natural" }),
  );
});

test("450 seeded fences over 700 by 700 m stay inside 12 draw calls and 12,000 triangles at eye height", () => {
  let s = 12345;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const kinds = ["picket", "board", "chain_link", "post_rail", "stone_wall"];
  const fences: ChunkFeature[] = Array.from({ length: 450 }, (_, i) => {
    const e = rnd() * 700;
    const n = rnd() * 700;
    const len = 6 + rnd() * 34;
    const a = rnd() * Math.PI * 2;
    return {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [at(e, n), at(e + Math.cos(a) * len, n + Math.sin(a) * len)],
      },
      properties: {
        _id: `s-${i}`,
        "barrier.kind": kinds[i % kinds.length],
        "barrier.finish": i % 2 ? "white" : "natural",
      },
    } as unknown as ChunkFeature;
  });
  const { object } = barrier.build(fences, {} as never, ctx);
  const levels = object as BarrierLevels;
  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  let worstCalls = 0;
  let worstTris = 0;
  for (const aspect of [9 / 19.5, 16 / 9])
    for (const [x, z] of [
      [350, -350],
      [20, -20],
      [680, -100],
      [100, -600],
      [0, -700],
      [700, 0],
      [700, -700],
    ] as const) {
      for (let k = 0; k < 8; k++) {
        const cam = new THREE.PerspectiveCamera(60, aspect, 0.1, 2000);
        cam.position.set(x, 1.6, z);
        cam.rotation.set(0, (k * Math.PI) / 4, 0);
        cam.updateMatrixWorld(true);
        levels.partition(cam.position);
        view.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        frustum.setFromProjectionMatrix(view);
        let calls = 0;
        let tris = 0;
        for (const c of levels.children as THREE.Mesh[]) {
          if (!c.visible || !frustum.intersectsObject(c)) continue;
          calls++;
          tris +=
            c instanceof THREE.InstancedMesh
              ? c.count * ((c.geometry.index?.count ?? c.geometry.getAttribute("position").count) / 3)
              : c.geometry.getAttribute("position").count / 3;
        }
        worstCalls = Math.max(worstCalls, calls);
        worstTris = Math.max(worstTris, tris);
      }
    }
  expect(worstCalls).toBeLessThanOrEqual(12);
  expect(worstTris).toBeLessThanOrEqual(12000);
  expect(levels.children.length).toBeGreaterThan(2);
});

test("panel cells never exceed three across, whatever the span", () => {
  for (const span of [300, 600, 699, 720]) {
    const fences = [0, span].flatMap((e) =>
      [0, span].map(
        (n, i) =>
          ({
            type: "Feature",
            geometry: { type: "LineString", coordinates: [at(e, n), at(e + 6, n)] },
            properties: { _id: `c-${e}-${i}`, "barrier.kind": "stone_wall" },
          }) as unknown as ChunkFeature,
      ),
    );
    const { object } = barrier.build(fences, {} as never, ctx);
    expect(object.children.length).toBeLessThanOrEqual(9);
  }
});
