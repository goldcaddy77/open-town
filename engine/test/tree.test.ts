// The tree recipe: each habit stays under its triangle cap, trees are drawn at their own size,
// and draw calls do not grow with the number of trees.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type ChunkFeature,
  projector,
  type ReleaseManifest,
  TREE_HABITS,
  type TreeHabit,
} from "@opentown/contracts";
import * as THREE from "three";
import { inspectFeature } from "../src/inspect";
import { tree } from "../src/recipes/tree";
import {
  crownGeometry,
  FAR_TRIANGLE_CAP,
  habitFor,
  NEAR_TRIANGLE_CAP,
  treeEstimated,
  treeSize,
  triangleCount,
  VARIANTS,
} from "../src/recipes/tree-habits";
import type { RecipeContext } from "../src/recipes/types";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const ctx: RecipeContext = {
  frame: P,
  settings: { "tree.habit_table": { Maple: "round", Spruce: "conifer" } },
  materials: {},
  hash: (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7),
  lowPower: false,
  groundHeight: () => 0,
};
const feat = (i: number, props: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Point", coordinates: P.toLonLat(i * 7, 3, 0).slice(0, 2) },
    properties: { _id: `t${i}`, ...props },
  }) as unknown as ChunkFeature;

test("each habit and variant builds under its triangle cap, near and far", () => {
  for (const h of TREE_HABITS)
    for (let v = 0; v < VARIANTS; v++) {
      expect(triangleCount(crownGeometry(h, v))).toBeLessThanOrEqual(NEAR_TRIANGLE_CAP);
      expect(triangleCount(crownGeometry(h, v, true))).toBeLessThanOrEqual(FAR_TRIANGLE_CAP);
    }
});

test("variants of one habit differ", () => {
  const a = crownGeometry("round", 0).getAttribute("position").array.join();
  expect(crownGeometry("round", 1).getAttribute("position").array.join()).not.toBe(a);
});

test("a crown is exactly one unit across and one up, so its scale is its size", () => {
  for (const h of TREE_HABITS) {
    const b = crownGeometry(h, 1).boundingBox!;
    expect(b.max.y - b.min.y).toBeCloseTo(1, 5);
    expect(Math.max(b.max.x - b.min.x, b.max.z - b.min.z)).toBeCloseTo(1, 5);
    expect(b.min.y).toBeCloseTo(0, 5);
  }
});

test("a drawn tree has the height and spread it was given", () => {
  const f = feat(0, {
    "tree.height_m": 14,
    "tree.crown_spread_m": 9,
    "tree.crown_base_m": 3,
    "tree.dbh_m": 0.5,
    "tree.habit": "oval",
  });
  const built = tree.build([f], { recipe: "tree" }, ctx);
  const crown = built.pickables[2]!.mesh as THREE.InstancedMesh; // near trunk, far trunk, then the crown
  const m = new THREE.Matrix4();
  crown.getMatrixAt(0, m);
  const g = crown.geometry.clone().applyMatrix4(m);
  g.computeBoundingBox();
  const box = g.boundingBox!;
  expect(box.max.y).toBeCloseTo(14, 4);
  expect(box.max.x - box.min.x).toBeCloseTo(9, 4);
  expect(box.max.z - box.min.z).toBeCloseTo(9, 4);
});

const callsFor = (n: number, camera?: THREE.Vector3) => {
  // Trees spread over several hundred metres, five species mixes, so cells or areas would show.
  const feats = Array.from({ length: n }, (_, i) =>
    feat(i, {
      _id: `t${i}`,
      "tree.species": i % 2 ? "Maple" : "Spruce",
      "tree.habit": TREE_HABITS[i % TREE_HABITS.length],
    }),
  );
  const built = tree.build(feats, { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  if (camera) {
    const cam = new THREE.PerspectiveCamera();
    cam.position.copy(camera);
    cam.updateMatrixWorld(true);
    layer.update(cam);
  }
  const drawn = built.pickables.filter((p) => (p.mesh as THREE.InstancedMesh).visible).length;
  return { built, drawn, meshes: built.pickables.length };
};

test("draw calls do not grow with tree count or spread, and instances map back to features", () => {
  const small = callsFor(60);
  const big = callsFor(2000);
  expect(big.meshes).toBeLessThanOrEqual(1 + TREE_HABITS.length * VARIANTS + 3);
  expect(big.drawn).toBeLessThanOrEqual(1 + TREE_HABITS.length * VARIANTS);
  expect(big.drawn).toBeLessThanOrEqual(small.drawn + TREE_HABITS.length * VARIANTS);
  const mid = callsFor(2000, new THREE.Vector3(7000, 1.6, 0));
  expect(mid.drawn).toBeLessThanOrEqual(2 + TREE_HABITS.length * VARIANTS + 3);
  for (const p of big.built.pickables)
    if ((p.mesh as THREE.InstancedMesh).count > 0) expect(p.owner(0)).toBeGreaterThanOrEqual(0);
});

test("near and far are chosen by distance to each tree, not to the town centre", () => {
  const built = tree.build([feat(40, { "tree.species": "Maple" })], { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  const counts = () =>
    built.pickables.map(
      (p) => (p.mesh as THREE.InstancedMesh).count * ((p.mesh as THREE.InstancedMesh).visible ? 1 : 0),
    );
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(285, 1.6, 0); // beside the tree, 285 m from the origin
  cam.updateMatrixWorld(true);
  layer.update(cam);
  const nearCounts = counts();
  expect(nearCounts.reduce((a, b) => a + b, 0)).toBe(2); // near trunk and near crown
  cam.position.set(0, 1.6, 0);
  cam.updateMatrixWorld(true);
  layer.update(cam);
  expect(counts().reduce((a, b) => a + b, 0)).toBe(2); // far trunk and far cone
  expect(counts()).not.toEqual(nearCounts);
  expect(
    built.pickables.every(
      (p) => (p.mesh as THREE.InstancedMesh).visible === (p.mesh as THREE.InstancedMesh).count > 0,
    ),
  ).toBe(true);
  // the owner of an instance still maps back after the sort
  const shown = built.pickables.filter((p) => (p.mesh as THREE.InstancedMesh).count > 0);
  expect(shown.every((p) => p.owner(0) === 0)).toBe(true);
});

test("species map to habits through the table; a claim on the habit wins", () => {
  const t = { Maple: "round", Spruce: "conifer" };
  expect(habitFor(undefined, "spruce", t)).toBe("conifer");
  expect(habitFor("weeping", "Spruce", t)).toBe("weeping");
  expect(habitFor(undefined, "Unknown", t)).toBe("round");
  expect(habitFor(undefined, undefined, {}, "oval")).toBe("oval");
});

test("a missing size is filled from the habit and named as estimated", () => {
  const { size, estimated } = treeSize("columnar", { height: 10 });
  expect(size.height).toBe(10);
  expect(size.spread).toBeCloseTo(2.5);
  expect(estimated).toEqual(["tree.crown_spread_m", "tree.crown_base_m", "tree.dbh_m"]);
  expect(treeSize("round", { height: 6, spread: 5, crownBase: 1, dbh: 0.3 }).estimated).toEqual([]);
});

test("a tree that is gone is not drawn", () => {
  const built = tree.build([feat(0, { "tree.standing": false })], { recipe: "tree" }, ctx);
  expect(built.pickables).toHaveLength(0);
});

test("a tree's estimated keys are listed for the inspect panel", () => {
  const f = feat(0, { "tree.species": "Maple", "tree.height_m": 9, "tree.crown_spread_m": 6 });
  const est = treeEstimated(f, { recipe: "tree" }, ctx.settings);
  expect(est).toContain("tree.habit");
  expect(est).toContain("tree.crown_base_m");
  expect(est).not.toContain("tree.height_m");
  const full = feat(0, {
    "tree.habit": "oval",
    "tree.height_m": 9,
    "tree.crown_spread_m": 6,
    "tree.crown_base_m": 2,
    "tree.dbh_m": 0.4,
  });
  expect(treeEstimated(full, { recipe: "tree" }, ctx.settings)).toEqual([]);
});

test("inspecting a tree says what is estimated, and says nothing for one that is gone", () => {
  const manifest = {
    attribution: [],
    attributes: { "tree.crown_base_m": { label: "Height of lowest branches" } },
    settings: ctx.settings,
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = {
    key: "trees",
    title: "Trees",
    render: { recipe: "tree" },
    inspect: { title: "Tree", rows: [] },
  };
  const note = (extra: object) =>
    inspectFeature(
      manifest,
      layer as never,
      feat(0, { "tree.species": "Maple", _p: {}, ...extra }),
    ).notes.join(" ");
  expect(note({})).toContain("estimated");
  expect(note({ "tree.standing": false })).not.toContain("estimated");
});

test("spacing, hyphens and case do not stop a species word matching its table key", () => {
  for (const key of ["Honey Locust", "honeylocust", "honey-locust"]) {
    for (const word of ["Honey Locust", "honeylocust", "honey-locust"]) {
      expect(habitFor(undefined, word, { [key]: "spreading" }, "conifer")).toBe("spreading");
    }
  }
});

test("the tree pack's own table gives each listed species its shape", () => {
  const pack = JSON.parse(
    readFileSync(new URL("../../packs/ma-arlington-trees/pack.json", import.meta.url), "utf8"),
  );
  const table = pack.settings["tree.habit_table"] as Record<string, string>;
  const want: Record<string, string> = {
    "Honey Locust": "spreading",
    Ash: "oval",
    Elm: "vase",
    Oak: "round",
    Cherry: "round",
    Linden: "pyramidal",
    "Japanese Lilac": "ornamental",
    "Japanese Tree Lilac": "ornamental",
    Hawthorn: "ornamental",
    "Hedge Maple": "round",
    "Common Hackberry": "oval",
    "Black Tupelo": "pyramidal",
    "Tulip Tree": "oval",
    "Common Chokecherry": "multi_stem",
    "Common Serviceberry": "multi_stem",
    Sweetgum: "pyramidal",
    "Amur Maackia": "round",
    Yellowwood: "spreading",
  };
  // "weeping" is used by no listed word, so a missing row cannot pass by falling to the default.
  for (const [word, habit] of Object.entries(want)) {
    expect(habitFor(undefined, word, table, "weeping")).toBe(habit as TreeHabit);
  }
});

test("a word not in the table keeps the default shape", () => {
  expect(habitFor(undefined, "Mystery Tree", { oak: "round" }, "weeping")).toBe("weeping");
});
