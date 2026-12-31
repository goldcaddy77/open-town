// A described house's parts are built after the first frame, a 50 m cell at a time, nearest the walker first, and
// every house ends with the detail a single build would have given it.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { building } from "../src/recipes/building";
import { HouseLevels } from "../src/recipes/house-levels";
import { headless } from "./headless";
import { loadScene } from "./scenes";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const house = loadScene("openings").houses[0]!;

/** The scene's house on an 10 m by 8 m footprint with its west edge `e` metres east of the origin. */
const at = (id: string, e: number): ChunkFeature => {
  const { width_m: w, depth_m: d, height_m: h } = house.box;
  const ring = [
    [e, 0],
    [e + w, 0],
    [e + w, d],
    [e, d],
    [e, 0],
  ].map(([x, n]) => frame.toLonLat(x!, n!).slice(0, 2));
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: {
      _id: id,
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.eave_elevation_m": h,
      "height.top_elevation_m": h,
      "roof.form": "flat",
      "frame.front_bearing_deg": 180,
      "form.frame": {
        [house.house.homes[0]!.home]: { u0_m: 0, width_m: w, first_floor_m: 0, exposed: true },
      },
      house: house.house,
    },
  } as unknown as ChunkFeature;
};

const ctx = {
  frame,
  settings: { "estimate.foundation_m": 0 },
  materials: {},
  hash: () => 0,
  lowPower: false,
  groundHeight: () => 0,
};
const build = (features: ChunkFeature[]) =>
  headless(() => building.build(features, { recipe: "building" }, ctx as never));
const levelsOf = (b: ReturnType<typeof build>) => {
  const out: HouseLevels[] = [];
  b.object.traverse((o) => {
    if (o instanceof HouseLevels) out.push(o);
  });
  return out;
};
/** Triangles in the meshes of each level, over every cell. */
const perLevel = (b: ReturnType<typeof build>): number[] =>
  [0, 1, 2].map((l) =>
    levelsOf(b)
      .flatMap((v) => v.children as THREE.Mesh[])
      .filter((m) => m.name.startsWith(`house-parts-L${l}-`))
      .reduce((n, m) => n + m.geometry.attributes.position!.count / 3, 0),
  );

/** The nearest job that is not a foundation (those only grow a mesh already standing). */
const nextHouse = (b: ReturnType<typeof build>, focus: [number, number]) => {
  for (let j = b.deferred!.next(focus); j; j = b.deferred!.next(focus)) {
    if (!j.touches) return j;
    j.finish();
  }
  return null;
};

const run = (b: ReturnType<typeof build>, focus: [number, number]) =>
  headless(() => {
    const out = [];
    while (b.deferred!.remaining()) out.push(...b.deferred!.step(0, focus));
    return out;
  });

test("no house parts exist when the layer is built, and the shell's plain shapes are already there", () => {
  const b = build([at("a", 0), at("b", 500)]);
  expect(levelsOf(b)).toHaveLength(0);
  expect(b.pickables.some((p) => p.mesh.name.startsWith("house-parts"))).toBe(false);
  // Two houses and the cell meshes of their shells wait; the walls and roofs themselves are drawn at once.
  expect(b.deferred!.remaining()).toBeGreaterThanOrEqual(2);
  expect(b.object.getObjectByName("building-tiles")!.children.length).toBeGreaterThan(0);
});

test("a cell's houses are drawn together once the last of them is made, and the nearest cell is made first", () => {
  const b = build([at("a", 0), at("b", 20), at("c", 500)]);
  headless(() => {
    // The walker stands at the far house: its job comes first, and it is alone in its cell, so its parts appear at once.
    const far = nextHouse(b, [505, -4])!;
    expect(far.finish().length).toBeGreaterThan(0);
    expect(levelsOf(b)).toHaveLength(1);
    // The near cell has two houses: nothing is drawn after the first, both after the second.
    expect(nextHouse(b, [0, 0])!.finish()).toEqual([]);
    expect(levelsOf(b)).toHaveLength(1);
    expect(nextHouse(b, [0, 0])!.finish().length).toBeGreaterThan(0);
    expect(levelsOf(b)).toHaveLength(2);
    expect(nextHouse(b, [0, 0])).toBeNull();
    expect(b.deferred!.remaining()).toBe(0);
  });
});

test("every house ends with the same detail whatever order the jobs run in", () => {
  const features = [at("a", 0), at("b", 20), at("c", 500)];
  const a = build(features);
  const z = build(features);
  run(a, [0, 0]);
  run(z, [500, 0]);
  expect(perLevel(a)).toEqual(perLevel(z));
  const [l0 = 0, l1 = 0, l2 = 0] = perLevel(a);
  expect(l0).toBeGreaterThan(0);
  expect(l1).toBeGreaterThan(0);
  expect(l1).toBeLessThanOrEqual(l0);
  expect(l2).toBe(0);
  // Two cells: the two near houses share one drawing, the far one has its own.
  expect(levelsOf(a)).toHaveLength(2);
});

test("a plan built twice with the same inputs is made once", () => {
  const b = build([at("a", 0), at("b", 0)]);
  run(b, [0, 0]);
  const [levels] = levelsOf(b) as unknown as { houses: { built: unknown }[] }[];
  expect(levels!.houses).toHaveLength(2);
  expect(levels!.houses[0]!.built).toBe(levels!.houses[1]!.built);
});
