// The live renderer's level switch: houses are sorted by distance with hysteresis, and picking follows the level drawn.
import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import * as THREE from "three";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { HouseLevels, type LevelledHouse } from "../src/recipes/house-levels";

const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const house = {
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: [
    {
      part: {
        kind: "window",
        id: "w1",
        side: "front",
        u: 2,
        v: 0.9,
        w: 1,
        h: 1.3,
        type: "double_hung",
        units: 1,
        trim: true,
        sill: true,
        shutters: false,
        finish: "trim",
      },
      p,
    },
  ],
  issues: [],
} as unknown as House;
const frames = { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } };
const at = (level: 0 | 1 | 2) =>
  buildHouse({
    ring: RING,
    bearing_deg: 0,
    house,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } },
    wall_height_m: 5,
    level,
  })!;

function levels() {
  const b: [ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>] = [at(0), at(1), at(2)];
  const parts = b.map((x) => x.drawn.map(() => ({ id: "w1", title: "window", how: "", estimated: false })));
  return new HouseLevels(
    [{ owner: 7, built: b, parts: parts as never }],
    new THREE.MeshBasicMaterial(),
    false,
  );
}
const drawn = (l: HouseLevels) => l.pickables().map((x) => x.mesh.geometry.drawRange.count / 3);

test("a house is drawn at one level, by distance, with hysteresis", () => {
  const l = levels();
  l.partition(null);
  expect(l.drawnLevels()).toEqual([0]);
  // Level 2 draws no parts, so it has no mesh at all: the meshes are levels 0 and 1.
  expect(l.pickables().map((p) => p.mesh.name.slice(0, 14))).toEqual(["house-parts-L0", "house-parts-L1"]);
  expect(drawn(l)[0]).toBeGreaterThan(0);
  expect(drawn(l)[1]).toBe(0);
  const centre = (l as unknown as { centres: [number, number][] }).centres[0]!;
  const eye = (d: number): [number, number] => [centre[0] + d, centre[1]];
  l.partition(eye(64));
  expect(l.drawnLevels()).toEqual([0]);
  l.partition(eye(66));
  expect(l.drawnLevels()).toEqual([1]);
  expect(drawn(l)[1]).toBe(2);
  l.partition(eye(58));
  expect(l.drawnLevels()).toEqual([1]);
  l.partition(eye(200));
  expect(l.drawnLevels()).toEqual([2]);
  expect(drawn(l)).toEqual([0, 0]);
});

test("beyond 60 m the part meshes are bytes and 16-bit indices; within 60 m they keep their floats", () => {
  const [l0, l1] = levels()
    .pickables()
    .map((p) => p.mesh.geometry);
  expect(l0!.getAttribute("color").array).toBeInstanceOf(Float32Array);
  expect(l0!.getAttribute("normal").array).toBeInstanceOf(Float32Array);
  expect(l1!.getAttribute("color").array).toBeInstanceOf(Uint8Array);
  expect(l1!.getAttribute("normal").array).toBeInstanceOf(Int8Array);
  for (const g of [l0!, l1!]) {
    expect(g.index!.array).toBeInstanceOf(Uint16Array);
    expect(g.getAttribute("position").array).toBeInstanceOf(Float32Array);
  }
});

test("picking answers for the house at the level drawn", () => {
  const l = levels();
  const centre = (l as unknown as { centres: [number, number][] }).centres[0]!;
  l.partition([centre[0] + 100, centre[1]]);
  const [, one] = l.pickables();
  expect(one!.owner(0)).toBe(7);
  expect(one!.part!(0)?.id).toBe("w1");
  expect(one!.owner(99)).toBe(-1);
});

/** The triangles of every shadow-casting mesh that a shadow camera's frustum reaches (the others are skipped by the renderer). */
function shadowTriangles(root: THREE.Object3D, cam: THREE.OrthographicCamera): number {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
  );
  let n = 0;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible || !m.castShadow) return;
    if (m.frustumCulled && !frustum.intersectsObject(m)) return;
    n += m.geometry.drawRange.count / 3;
  });
  return n;
}

test("a house 500 m outside the near shadow box is not drawn into its map, and both are drawn in the picture", () => {
  const shifted = (dx: number): LevelledHouse => {
    const ring = RING.map(([x, z]) => [x + dx, z] as V2);
    const b = [0, 1, 2].map(
      (l) => buildHouse({ ring, bearing_deg: 0, house, frames, wall_height_m: 5, level: l as 0 | 1 | 2 })!,
    ) as LevelledHouse["built"];
    return {
      owner: dx,
      built: b,
      parts: b.map((x) =>
        x.drawn.map(() => ({ id: "w1", title: "window", how: "", estimated: false })),
      ) as never,
    };
  };
  // The inside house is second in the list: the far one must not take its place in any buffer.
  const l = new HouseLevels([shifted(500), shifted(0)], new THREE.MeshBasicMaterial(), false);
  l.partition(null);
  const alone = new HouseLevels([shifted(0)], new THREE.MeshBasicMaterial(), false);
  alone.partition(null);
  const mine = shadowTriangles(alone, nearBox(6));
  expect(mine).toBeGreaterThan(0);
  // The picture: both houses are drawn.
  expect(drawn(l).reduce((a, b) => a + b, 0)).toBe(2 * mine);
  // The shadow pass: only the house inside the 24 m box.
  expect(shadowTriangles(l, nearBox(6))).toBe(mine);
  // And the one 500 m east gets its own box, the other house then being outside.
  expect(shadowTriangles(l, nearBox(506))).toBe(mine);
});

/** A 24 m box looking straight down, centred 6 m east of the house's own corner. */
function nearBox(x: number) {
  const cam = new THREE.OrthographicCamera(-12, 12, 12, -12, 1, 100);
  cam.position.set(x, 50, 4);
  cam.lookAt(x, 0, 4);
  cam.updateMatrixWorld();
  return cam;
}
