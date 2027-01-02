// The `water` look: one mesh and one draw call for a pond, nothing when there is none, a level surface at its shore
// height, ripples that follow the sun's height, and the height of the water at a point for rowing.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type ChunkFeature, projector, RECIPES, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { recipes } from "../src/recipes";
import { pavingsOf, surface, surfaceTriangles, watersOf } from "../src/recipes/surface";
import { type RecipeContext, standingTreePoints } from "../src/recipes/types";
import { RIPPLE_HEIGHT_M, rippleHeight, skyLook, windFor } from "../src/recipes/water";
import {
  loadTheirWater,
  surveyOf,
  THEIR_UNITS_PER_METRE,
  theirWaterIfLoaded,
} from "../src/render/water-material";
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

const cam = (x: number, z: number, lookX: number, lookZ: number) => {
  const c = new THREE.PerspectiveCamera(60, 1, 0.5, 2000);
  c.position.set(x, 3, z);
  c.lookAt(lookX, 0, lookZ);
  c.updateMatrixWorld(true);
  return c;
};
const nearPond = () => cam(100, -20, 100, -100);
const farAway = () => cam(100, -400, 100, -800);
/** Draw a frame of the built water in view, once their module has come: the flat colour is swapped for their material. */
const inView = async (b: ReturnType<typeof surface.build>) => {
  b.animate!(1, nearPond());
  await loadTheirWater();
  b.animate!(2, nearPond());
  return meshesOf(b.object)[0]! as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
};

test("nothing of their water loads until a water is in view: out of view it stays unloaded, in view it loads once", async () => {
  // Another test file may have loaded their module in this process: out of view, nothing of it is asked for or used.
  const built = recipes.surface!.build([pond()], spec, ctx());
  expect(meshesOf(built.object)[0]!.material).toBeInstanceOf(THREE.MeshBasicMaterial);
  expect(built.animate!(1, farAway())).toBe(false);
  expect(meshesOf(built.object)[0]!.material).toBeInstanceOf(THREE.MeshBasicMaterial);
  expect(built.animate!(2, nearPond())).toBe(true);
  await loadTheirWater();
  expect(built.animate!(3, nearPond())).toBe(true);
  expect(meshesOf(built.object)[0]!.material).toBeInstanceOf(THREE.ShaderMaterial);
});

test("their file carries none of Cambridge's data: it imports no json and no river files", () => {
  const source = readFileSync(new URL("../../viewer/memorial-water.mjs", import.meta.url), "utf8");
  expect(source).not.toMatch(/^import .*\.json/m);
  expect(source).not.toMatch(/^import .*river\/conditions/m);
});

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

test("two ponds are one mesh, one draw call, and no second drawing of the town", async () => {
  const built = recipes.surface!.build([pond(40, "a"), pond(30, "b")], spec, ctx());
  const mesh = await inView(built);
  expect(meshesOf(built.object)).toHaveLength(1);
  expect(mesh.material).toBeInstanceOf(THREE.ShaderMaterial);
  // No render target, mirror or second camera hangs off the water, and their mirror stays off.
  let extras = 0;
  built.object.traverse((c) => {
    if (!(c instanceof THREE.Mesh) && !(c instanceof THREE.Group)) extras++;
  });
  expect(extras).toBe(0);
  expect(mesh.material.uniforms.reflection!.value).toBe(0);
  expect(mesh.material.uniforms.mirrored!.value).toBeNull();
});

test("two layers of water share one material and one wave picture, made once", async () => {
  const a = await inView(recipes.surface!.build([pond(40, "a")], spec, ctx()));
  const b = await inView(recipes.surface!.build([pond(20, "b", 100)], spec, ctx()));
  expect(a).not.toBe(b);
  expect(b.material).toBe(a.material);
  expect(a.material.uniforms.slopes!.value).toBe(b.material.uniforms.slopes!.value);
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

test("out of view the water does nothing; in view it asks for a frame and moves its clock", async () => {
  const built = recipes.surface!.build([pond()], spec, ctx());
  expect(built.animate!(5, farAway())).toBe(false);
  const mesh = await inView(built);
  built.animate!(7, farAway());
  expect(mesh.material.uniforms.time!.value).toBe(2);
  expect(built.animate!(9, nearPond())).toBe(true);
  expect(mesh.material.uniforms.time!.value).toBe(9);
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

test("the sun's height sets the calm and the sky's colours", () => {
  expect(windFor(60)).toBe(1);
  expect(windFor(0)).toBeCloseTo(0.3, 6);
  expect(windFor(-10)).toBeCloseTo(0.3, 6);
  expect(skyLook(0).zenith[2]).toBeLessThan(skyLook(60).zenith[2]);
});

test("one wind setting, with a plain default, and no current", async () => {
  const wind = async (settings: Record<string, unknown>) => {
    const m = await inView(recipes.surface!.build([pond()], spec, ctx({ settings })));
    return m.material.uniforms;
  };
  expect((await wind({})).breeze!.value.z).toBe(4);
  const set = await wind({ "water.wind_mps": 9 });
  expect(set.breeze!.value.z).toBe(9);
  expect(set.current!.value).toBe(0);
  // A setting that is not a wind the town can have falls back to the default.
  expect((await wind({ "water.wind_mps": -3 })).breeze!.value.z).toBe(4);
  expect((await wind({ "water.wind_mps": "gale" })).breeze!.value.z).toBe(4);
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

test("a pack that names the look without `level` still gets water, not paving, for a small pond", async () => {
  const named = { recipe: "surface", look: "water" } as never;
  expect(watersOf([pond()], named, frame, land)).toHaveLength(1);
  expect(pavingsOf([pond()], named, frame)).toEqual([]);
  const built = surface.build([pond()], named, ctx({ groundPaves: true }));
  expect(meshesOf(built.object)).toHaveLength(1);
  expect((await inView(built)).material).toBeInstanceOf(THREE.ShaderMaterial);
});

test("each pond of one layer answers with its own level", () => {
  const built = surface.build([pond(40, "a"), pond(40, "b", 400)], spec, ctx());
  const [a, b] = [built.waterHeightAt!(100, 100)!, built.waterHeightAt!(400, 100)!];
  expect(Math.abs(a - (land(100, 100) + 0.02))).toBeLessThan(2.5);
  expect(b - a).toBeGreaterThan(4);
});

test("by day and by night the water is lit by its own light: the moon at night, the sun by day, fog kept", async () => {
  const day = (await inView(recipes.surface!.build([pond()], spec, ctx({ lowPower: false })))).material;
  expect(day.uniforms.moonlit!.value).toBe(false);
  const night = (await inView(recipes.surface!.build([pond()], spec, ctx({ lowPower: false, dark: true }))))
    .material;
  expect(night.uniforms.moonlit!.value).toBe(true);
  expect(night.fog).toBe(true);
  expect(night.lights).toBe(true);
  expect(night.uniforms.fogNear).toBeDefined();
  expect(night.fragmentShader).toContain("mix(gl_FragColor.rgb,fogColor");
  // A day after the night puts the sun back, with the wind as set.
  const again = (await inView(recipes.surface!.build([pond()], spec, ctx()))).material;
  expect(again.uniforms.moonlit!.value).toBe(false);
  // Their scene is not in metres: the shader scales a position, and the camera, by the same factor.
  expect(night.vertexShader).toContain(`* 3.28084`);
  expect(night.fragmentShader).toContain(`cameraPosition * 3.28084`);
});

test("a proof render has no frame loop: `settle` brings their material in, at clock 0, and does nothing out of view", async () => {
  const built = recipes.surface!.build([pond()], spec, ctx());
  await built.settle!(farAway());
  expect(meshesOf(built.object)[0]!.material).toBeInstanceOf(THREE.MeshBasicMaterial);
  await built.settle!(nearPond());
  const m = meshesOf(built.object)[0]!.material as THREE.ShaderMaterial;
  expect(m).toBeInstanceOf(THREE.ShaderMaterial);
  expect(m.uniforms.time!.value).toBe(0);
});

test("standing trees only: a felled tree and a layer that is not trees are left out", () => {
  const tree = (id: string, standing: boolean) =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: at(10, 20) },
      properties: { _id: id, "tree.standing": standing },
    }) as never;
  const layers = [
    { key: "a", render: { recipe: "tree" } },
    { key: "b", render: { recipe: "surface" } },
  ];
  const all = { a: [tree("1", true), tree("2", false)], b: [tree("3", true)] } as Record<string, never[]>;
  const points = standingTreePoints(layers, (k) => all[k] ?? [], frame);
  expect(points).toHaveLength(1);
  expect(points[0]![0]).toBeCloseTo(10, 3);
  expect(points[0]![1]).toBeCloseTo(20, 3);
});

test("an island's outline reaches the shore mask as a ring of its own", () => {
  const ring = (r: number) =>
    Array.from({ length: 8 }, (_, k) => [r * Math.cos(k), r * Math.sin(k)] as [number, number]);
  const s = surveyOf([{ ring: ring(40), holes: [ring(10)] }]);
  expect(s.water).toHaveLength(1);
  expect(s.water[0]).toHaveLength(2);
});

test("the shore mask's box is worked out from the water, and it holds the outline and the trees", async () => {
  const trees: [number, number][] = [[100 + 48, 100]];
  const m = (await inView(recipes.surface!.build([pond(40, "lake", 100)], spec, ctx({ trees })))).material;
  const { image, userData } = m.uniforms.shore!.value as THREE.DataTexture & {
    userData: { box: THREE.Vector4 };
  };
  const box = userData.box;
  expect(m.uniforms.shoreBox!.value).toBe(box);
  // An 80 m pond is about 262 of their units: the box is a few hundred feet wide, not a town.
  expect(box.z).toBeLessThan(4000);
  expect(box.z).toBe(image.width * 16);
  const cell = (e: number, n: number, channel: number) => {
    const u = Math.floor((e * THEIR_UNITS_PER_METRE - box.x) / 16);
    const v = Math.floor((-n * THEIR_UNITS_PER_METRE - box.y) / 16);
    expect(u).toBeGreaterThanOrEqual(0);
    expect(u).toBeLessThan(image.width);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(image.height);
    return (image.data as Uint8Array)[(u + v * image.width) * 2 + channel]!;
  };
  expect(cell(140, 100, 0)).toBeGreaterThan(0); // the shore line
  expect(cell(100, 100, 0)).toBe(0); // the middle of the water
  expect(cell(148, 100, 1)).toBeGreaterThan(0); // a tree
  expect(cell(100, 100, 1)).toBe(0);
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
