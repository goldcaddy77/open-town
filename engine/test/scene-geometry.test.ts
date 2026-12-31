// A scene house is drawn by the live town's own builders: the shell and roof of the `building` recipe, and each
// part by `buildHouse`. These tests hold that to the recipe itself and to the snapshot.
import { afterEach, expect, test } from "bun:test";
import { type ChunkFeature, type House, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { BUILDERS } from "../src/house/parts";
import { building } from "../src/recipes/building";
import { partLow, sceneMesh, snapshotScene, undrawnKinds } from "../src/scene";
import { drained } from "./drain";
import { loadScene, sceneNames } from "./scenes";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });

/** The part triangles the `building` recipe draws for a house on this footprint, from its level-0 mesh. */
function recipeParts(house: House, box: { width_m: number; depth_m: number; height_m: number }): number[] {
  const rise = house.parts.some(({ part }) => part.kind === "roof" && part.form !== "flat")
    ? Math.min(box.width_m, box.depth_m) / 4
    : 0;
  const ring = [
    [0, 0],
    [box.width_m, 0],
    [box.width_m, box.depth_m],
    [0, box.depth_m],
    [0, 0],
  ].map(([e, n]) => frame.toLonLat(e!, n!).slice(0, 2));
  const n = house.homes.length;
  const f = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: {
      _id: "b1",
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.eave_elevation_m": box.height_m,
      "height.top_elevation_m": box.height_m + rise,
      "roof.form": "flat",
      "frame.front_bearing_deg": 180,
      "form.frame": Object.fromEntries(
        house.homes.map((h, i) => [
          h.home,
          { u0_m: (i * box.width_m) / n, width_m: box.width_m / n, first_floor_m: 0, exposed: h.exposed },
        ]),
      ),
      house,
    },
  } as unknown as ChunkFeature;
  const ctx = {
    frame,
    settings: { "estimate.foundation_m": 0 },
    materials: {},
    hash: () => 0,
    lowPower: false,
    groundHeight: () => 0,
  };
  // The facade patterns draw on a canvas, which this test has none of.
  const canvas = globalThis.document;
  const blank = new Proxy(
    {},
    {
      get: (_t, k) =>
        typeof k === "string" && k.endsWith("Gradient")
          ? () => ({ addColorStop() {} })
          : k === "createImageData" || k === "getImageData"
            ? (...a: number[]) => ({
                data: new Uint8ClampedArray((a.length > 2 ? a[2]! * a[3]! : a[0]! * a[1]!) * 4),
              })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = { createElement: () => ({ getContext: () => blank }) } as unknown as Document;
  try {
    const built = drained(building.build([f], { recipe: "building" }, ctx as never));
    const levels = built.object.children.find((c) => c.name === "house-parts");
    // Each pattern of the nearest level is its own mesh: together they hold every part triangle.
    const near = built.pickables.filter((p) => p.mesh.name.startsWith("house-parts-L0-")).map((p) => p.mesh);
    expect(levels).toBeDefined();
    expect(near.length).toBeGreaterThan(0);
    return near.flatMap((m) => [...(m.geometry.getAttribute("position") as THREE.BufferAttribute).array]);
  } finally {
    globalThis.document = canvas;
  }
}

const sceneParts = (h: ReturnType<typeof loadScene>["houses"][number]): number[] =>
  sceneMesh(h.house, h.box)
    .groups.filter((g) => g.col)
    .flatMap((g) => g.tris.flat());

for (const name of sceneNames().filter((n) => !n.startsWith("."))) {
  test(`${name}: a scene house and the same house built by the building recipe have the same part triangles`, () => {
    for (const h of loadScene(name).houses) {
      const live = recipeParts(h.house, h.box);
      const scene = sceneParts(h);
      expect(live.length).toBeGreaterThan(0);
      expect(scene.length).toBe(live.length);
      // The scene rounds to a millimetre and the recipe's footprint went through longitude and latitude.
      // The live parts are split by pattern, so the order differs: each live triangle finds its own in the scene.
      const left: number[][] = [];
      for (let i = 0; i < scene.length; i += 9) left.push(scene.slice(i, i + 9));
      let unmatched = 0;
      for (let i = 0; i < live.length; i += 9) {
        const at = left.findIndex((t) => t.every((v, k) => Math.abs(v - live[i + k]!) < 0.005));
        if (at < 0) unmatched++;
        else left.splice(at, 1);
      }
      expect(unmatched).toBe(0);
    }
  });
}

test("a changed part builder changes the snapshot of a scene that uses it", () => {
  const { houses } = loadScene("openings");
  const before = snapshotScene(houses);
  const real = BUILDERS.window!;
  try {
    // The same window drawn 5 cm higher.
    BUILDERS.window = (part, ctx) => real({ ...part, v: part.v + 0.05 }, ctx);
    const after = snapshotScene(houses);
    expect(after.hash).not.toBe(before.hash);
    expect(after.triangles).toBe(before.triangles);
  } finally {
    BUILDERS.window = real;
  }
  expect(snapshotScene(houses)).toEqual(before);
});

test("a part kind with no builder is named by the snapshot and is not drawn as a box", () => {
  const { houses } = loadScene("roof");
  const before = snapshotScene(houses);
  expect(before.not_drawn).toEqual([]);
  const real = BUILDERS.chimney!;
  try {
    delete BUILDERS.chimney;
    const after = snapshotScene(houses);
    expect(after.not_drawn).toEqual(["chimney"]);
    expect(undrawnKinds(houses[0]!.house)).toEqual(["chimney"]);
    expect(after.triangles).toBeLessThan(before.triangles);
    expect(sceneMesh(houses[0]!.house, houses[0]!.box).groups.map((g) => g.kind)).not.toContain("chimney");
    // It is still counted among the parts the house describes.
    expect(after.parts.chimney).toBe(1);
  } finally {
    BUILDERS.chimney = real;
  }
  expect(snapshotScene(houses).not_drawn).toEqual([]);
});

afterEach(() => {
  expect(BUILDERS.window).toBeDefined();
  expect(BUILDERS.chimney).toBeDefined();
});

test("every scene's snapshot is the same twice in a row", () => {
  for (const name of sceneNames().filter((n) => !n.startsWith("."))) {
    const { houses } = loadScene(name);
    expect(snapshotScene(houses)).toEqual(snapshotScene(loadScene(name).houses));
  }
});

test("the roof scene draws its cross gable with the live builder, rising above the eave and held under the top", () => {
  const { houses } = loadScene("roof");
  const h = houses[0]!;
  const g = sceneMesh(h.house, h.box).groups.find((x) => x.kind === "cross_gable")!;
  // A wing with a gable end and two roof planes, not the twelve triangles of a box.
  expect(g.tris.length / 3).not.toBe(12);
  const ys = g.tris.map((v) => v[1]);
  expect(Math.max(...ys)).toBeGreaterThan(h.box.height_m);
  expect(Math.max(...ys)).toBeLessThanOrEqual(h.box.height_m + h.box.depth_m / 4 + 1e-6);
  expect(sceneMesh(h.house, h.box).issues).toBe(0);
});

test("stairs and floors reach below the first floor", () => {
  const steps = { kind: "steps", id: "s", side: "front", u: 1, v: 0.8, w: 1, h: 1, rise_m: 0.8 };
  expect(partLow(steps as never)).toBeCloseTo(0, 6);
  const deck = { kind: "deck", id: "d", side: "front", u: 1, v: 1, w: 3, h: 1, depth_m: 2 };
  expect(partLow(deck as never)).toBeCloseTo(0.85, 6);
  expect(partLow({ kind: "window", id: "w", side: "front", u: 1, v: 0.9, w: 1, h: 1 } as never)).toBe(0.9);
});
