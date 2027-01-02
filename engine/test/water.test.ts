// The `water` look: one mesh and one draw call for a pond, nothing when there is none, a level surface at its shore
// height, ripples that follow the sun's height, and the height of the water at a point for rowing.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector, RECIPES, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { recipes } from "../src/recipes";
import { pavingsOf, surface, surfaceTriangles, watersOf } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { RIPPLE_HEIGHT_M, rippleHeight, skyLook, windFor } from "../src/recipes/water";
import { BUDGET, countScene } from "../src/scene";
import { loadScene } from "./scenes";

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
const pond = (r = 40, id = "pond", cx = 100): ChunkFeature => {
  const ring = Array.from({ length: 25 }, (_, k) => {
    const a = (2 * Math.PI * (k % 24)) / 24;
    return at(cx + r * Math.cos(a), 100 + r * Math.sin(a));
  });
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: { _id: id },
  } as never;
};
const spec = { recipe: "surface", level: true, look: "water" } as never;
const meshesOf = (o: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => c instanceof THREE.Mesh && out.push(c));
  return out;
};

test("a pack names the look, and an unknown look is refused", () => {
  expect(RenderSpec.parse({ recipe: "surface", look: "water" }).look).toBe("water");
  expect(() => RenderSpec.parse({ recipe: "surface", look: "lava" })).toThrow();
  expect(RECIPES).toContain("surface");
});

test("a layer with no look draws as before: lambert paving, nothing animated", () => {
  const built = surface.build([pond()], { recipe: "surface", level: true } as never, ctx());
  const [m] = meshesOf(built.object);
  expect(m!.material).toBeInstanceOf(THREE.MeshLambertMaterial);
  expect(built.animate).toBeUndefined();
  expect(built.waterHeightAt).toBeUndefined();
});

test("two ponds are one mesh, one draw call, and no second drawing of the town", () => {
  const built = recipes.surface!.build([pond(40, "a"), pond(30, "b")], spec, ctx());
  const meshes = meshesOf(built.object);
  expect(meshes).toHaveLength(1);
  expect(meshes[0]!.material).toBeInstanceOf(THREE.ShaderMaterial);
  // No render target, mirror or second camera hangs off the water.
  let extras = 0;
  built.object.traverse((c) => {
    if (!(c instanceof THREE.Mesh) && !(c instanceof THREE.Group)) extras++;
  });
  expect(extras).toBe(0);
});

test("with a pond in view the street scene stays inside the phone draw calls by one; with none it adds nothing", () => {
  const { houses } = loadScene("street");
  const base = countScene(houses, () => 1).drawCalls;
  const none = recipes.surface!.build([], spec, ctx());
  expect(meshesOf(none.object)).toHaveLength(0);
  const withPond = meshesOf(recipes.surface!.build([pond()], spec, ctx()).object).length;
  expect(base + withPond).toBeLessThanOrEqual(BUDGET.draw_calls.phone);
  expect(withPond).toBe(1);
});

test("out of view the water does nothing; in view it asks for a frame and moves its clock", () => {
  const built = recipes.surface!.build([pond()], spec, ctx());
  const cam = (x: number, z: number, lookX: number, lookZ: number) => {
    const c = new THREE.PerspectiveCamera(60, 1, 0.5, 2000);
    c.position.set(x, 3, z);
    c.lookAt(lookX, 0, lookZ);
    c.updateMatrixWorld(true);
    return c;
  };
  expect(built.animate!(5, cam(100, -400, 100, -800))).toBe(false);
  const mesh = meshesOf(built.object)[0]! as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  expect(mesh.material.uniforms.uTime!.value).toBe(0);
  expect(built.animate!(5, cam(100, -20, 100, -100))).toBe(true);
  expect(mesh.material.uniforms.uTime!.value).toBe(5);
});

test("the surface is level at the shore height with a skirt, so no gap shows at the shore", () => {
  const built = recipes.surface!.build(
    [pond()],
    spec,
    ctx({ scanHeight: land, groundHeight: (e, n) => land(e, n) - 0.4 }),
  );
  const g = meshesOf(built.object)[0]!.geometry;
  const p = g.getAttribute("position");
  const nor = g.getAttribute("normal");
  const tops = new Set<string>();
  let skirt = 0;
  for (let i = 0; i < p.count; i++)
    if (nor.getY(i) > 0.5) tops.add(p.getY(i).toFixed(5));
    else skirt++;
  expect(tops.size).toBe(1);
  expect(skirt).toBeGreaterThan(0);
});

test("the same time of day gives the same picture, and the sun's height sets the calm", () => {
  const a = recipes.surface!.build(
    [pond()],
    spec,
    ctx({ daylight: { sunDir: [0, 0.5, 0.8], elevationDeg: 35 } }),
  );
  const b = recipes.surface!.build(
    [pond()],
    spec,
    ctx({ daylight: { sunDir: [0, 0.5, 0.8], elevationDeg: 35 } }),
  );
  const u = (x: Built) => (meshesOf(x.object)[0]!.material as THREE.ShaderMaterial).uniforms;
  type Built = ReturnType<typeof surface.build>;
  expect(JSON.stringify(u(a))).toBe(JSON.stringify(u(b)));
  expect(windFor(60)).toBe(1);
  expect(windFor(0)).toBeCloseTo(0.3, 6);
  expect(windFor(-10)).toBeCloseTo(0.3, 6);
  const noon = skyLook(60);
  const dusk = skyLook(0);
  expect(dusk.zenith[2]).toBeLessThan(noon.zenith[2]);
  const evening = recipes.surface!.build(
    [pond()],
    spec,
    ctx({ daylight: { sunDir: [0, 0, 1], elevationDeg: 2 } }),
  );
  expect(u(evening).uWind!.value).toBeLessThan(u(a).uWind!.value as number);
});

test("rowing can ask the height of the water at a point: level plus a ripple, nothing off the water", () => {
  const built = recipes.surface!.build([pond()], spec, ctx());
  const level = built.waterHeightAt!(100, 100)!;
  expect(level).not.toBeNull();
  expect(Math.abs(level - built.waterHeightAt!(110, 95)!)).toBeLessThanOrEqual(2 * RIPPLE_HEIGHT_M);
  expect(built.waterHeightAt!(100 + 80, 100)).toBeNull();
  expect(built.waterHeightAt!(-500, -500)).toBeNull();
  // The same point twice, with no time passing, is the same height.
  expect(built.waterHeightAt!(100, 100)).toBe(level);
});

test("the ripples are small, calmer with less wind, and flat at no wind", () => {
  let tall = 0;
  for (let x = 0; x < 20; x += 0.37) tall = Math.max(tall, Math.abs(rippleHeight(x, x / 2, 3)));
  expect(tall).toBeLessThanOrEqual(RIPPLE_HEIGHT_M);
  expect(tall).toBeGreaterThan(0);
  expect(rippleHeight(4.2, 1.1, 3, 0)).toBe(0);
  expect(Math.abs(rippleHeight(4.2, 1.1, 3, 0.3))).toBeLessThan(
    Math.abs(rippleHeight(4.2, 1.1, 3, 1)) + 1e-12,
  );
});

test("a pack that names the look without `level` still gets water, not paving, for a small pond", () => {
  const named = { recipe: "surface", look: "water" } as never;
  expect(watersOf([pond()], named, frame, land)).toHaveLength(1);
  expect(pavingsOf([pond()], named, frame)).toEqual([]);
  const built = surface.build([pond()], named, ctx({ groundPaves: true }));
  expect(meshesOf(built.object)).toHaveLength(1);
  expect(meshesOf(built.object)[0]!.material).toBeInstanceOf(THREE.ShaderMaterial);
});

test("each pond of one layer answers with its own level", () => {
  const built = surface.build([pond(40, "a"), pond(40, "b", 400)], spec, ctx());
  const [a, b] = [built.waterHeightAt!(100, 100)!, built.waterHeightAt!(400, 100)!];
  expect(Math.abs(a - (land(100, 100) + 0.02))).toBeLessThan(2.5);
  expect(b - a).toBeGreaterThan(4);
});

test("at night the water has a night sky and no sun, and the shader holds fog, ripple fade and safe calls", () => {
  const u = (x: ReturnType<typeof surface.build>) =>
    (meshesOf(x.object)[0]!.material as THREE.ShaderMaterial).uniforms;
  const day = u(recipes.surface!.build([pond()], spec, ctx({ lowPower: false })));
  const night = recipes.surface!.build([pond()], spec, ctx({ lowPower: false, dark: true }));
  expect((day.uHorizon!.value as THREE.Vector3).x).toBeGreaterThan(
    (u(night).uHorizon!.value as THREE.Vector3).x * 5,
  );
  expect((u(night).uSunDir!.value as THREE.Vector3).y).toBeLessThan(0);
  const m = meshesOf(night.object)[0]!.material as THREE.ShaderMaterial;
  expect(m.fog).toBe(true);
  expect(m.uniforms.fogNear).toBeDefined();
  expect(m.fragmentShader).toContain("#include <fog_fragment>");
  expect(m.fragmentShader).toContain("dFdx(vWorld.xz)");
  // No reversed-edge smoothstep, and the fresnel base is clamped.
  expect(m.fragmentShader).not.toMatch(/smoothstep\(0\.14, 0\.0/);
  expect(m.fragmentShader).toContain("clamp(dot(n, view), 0.0, 1.0)");
});

test("an island in a pond is no water: the boat finds none there, and the ground keeps the scan under it", () => {
  const ring = (r: number, cx: number, cy: number) =>
    Array.from({ length: 13 }, (_, k) => {
      const a = (2 * Math.PI * (k % 12)) / 12;
      return at(cx + r * Math.cos(a), cy + r * Math.sin(a));
    });
  const island: ChunkFeature = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring(40, 100, 100), ring(10, 100, 100)] },
    properties: { _id: "island-pond" },
  } as never;
  const built = surface.build([island], spec, ctx());
  expect(built.waterHeightAt!(100, 100)).toBeNull();
  expect(built.waterHeightAt!(100 + 5, 100 - 5)).toBeNull();
  expect(built.waterHeightAt!(100 + 25, 100)).not.toBeNull();
  expect(built.waterHeightAt!(100, 100 - 35)).not.toBeNull();
  // The ground is opened for the water around the island only.
  const [w] = watersOf([island], spec, frame, land);
  expect(w!.holes).toHaveLength(1);
  const g = new Ground({ base: land, waters: [w!] });
  expect(g.height(100, 100)).toBe(land(100, 100));
  expect(g.height(100 + 25, 100)).toBeLessThan(land(100 + 25, 100));
  // The same waters added after the ground is made (`addWaters`) keep the island's ground.
  const late = new Ground({ base: land });
  late.addWaters([w!]);
  expect(late.height(100, 100)).toBe(land(100, 100));
  expect(late.height(100 + 25, 100)).toBeLessThan(land(100 + 25, 100));
});

test("every side of an island meets the water at one height, and its shore has a skirt", () => {
  const ring: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const hole: [number, number][] = [
    [40, 40],
    [60, 40],
    [60, 60],
    [40, 60],
  ];
  const g = new Ground({ base: (e) => 10 + 0.02 * e, waters: [{ polygon: ring, level: 10, holes: [hole] }] });
  for (const [e, n] of [
    [40, 50],
    [50, 40],
    [60, 50],
    [50, 60],
  ] as const)
    expect(g.height(e, n)).toBeCloseTo(9.95, 5);
  // Inland it blends back up to the scan.
  expect(g.height(50, 50)).toBeCloseTo(11, 5);
  const skirt = (h: [number, number][][]) =>
    surfaceTriangles(
      ring,
      (e) => 10 + 0.02 * e,
      true,
      (e) => 10 + 0.02 * e,
      false,
      h,
    ).length;
  // Four island edges, six vertices of three numbers each, beyond what the island's cut-out triangles add.
  expect(skirt([hole])).toBeGreaterThan(skirt([]) + 4 * 18);
  // A ring of fewer than three points is no island: it adds no sheet.
  expect(
    skirt([
      [
        [50, 50],
        [55, 50],
      ],
    ]),
  ).toBe(skirt([]));
});
