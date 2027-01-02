// The tree recipe: each crown form stays under its triangle cap, trees are drawn at their own size, every level
// is the same tree (grown by Open Cambridge's code, pictured by its bake), and draw calls do not grow with the
// number of trees.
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
import {
  BAKE_REACH,
  BAKE_SIZE,
  CROWN_FORMS,
  crownSeed,
  crownTint,
  formOf,
  nearTint,
  TINT_MEAN,
} from "../src/recipes/crown-sheet";
import {
  chooseTiers,
  FAR_MIN_M,
  MID_MAX,
  NEAR_DROP_M,
  NEAR_M,
  NEAR_MAX,
  NEAR_MAX_LOW_POWER,
  TreeLevels,
  TURN_EVERY_MS,
  tree,
  VIEW_HALF_DEG,
} from "../src/recipes/tree";
import { habitFor, treeEstimated, treeSize, triangleCount } from "../src/recipes/tree-habits";
import {
  bakeTree,
  NEAR_TRIANGLES,
  NEAR_VARIANTS,
  nearModel,
  nearModelOfForm,
  nearTriangles,
} from "../src/recipes/tree-near";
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

test("a drawn tree has the height and spread it was given, at every level", () => {
  const f = feat(0, {
    "tree.height_m": 14,
    "tree.crown_spread_m": 9,
    "tree.crown_base_m": 3,
    "tree.dbh_m": 0.5,
    "tree.habit": "oval",
  });
  const built = tree.build([f], { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  const place = (x: number) => {
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(x, 1.6, 0);
    cam.updateMatrixWorld(true);
    (layer as THREE.LOD & { partition(c: THREE.Vector3): void }).partition(cam.position);
    return built.pickables.map((p) => p.mesh as THREE.InstancedMesh).filter((m) => m.visible);
  };
  // Middle (60 m away) and far (200 m): one card, centred on the middle of the crown, half the crown tall, and as
  // wide as the sheet's unit makes the crown's reach the spread.
  for (const x of [60, 200]) {
    const [card] = place(x).filter((m) => m.geometry.getAttribute("crownType"));
    const m = new THREE.Matrix4();
    card!.getMatrixAt(0, m);
    const at = new THREE.Vector3();
    const scale = new THREE.Vector3();
    m.decompose(at, new THREE.Quaternion(), scale);
    expect(at.y + scale.y).toBeCloseTo(14, 4);
    expect(at.y - scale.y).toBeCloseTo(3, 4);
    expect(scale.x * (BAKE_REACH / 16)).toBeCloseTo(9 / 2, 4);
  }
  // Near: the leaves stay inside the crown box (and a little wide, as leaves hang past their twigs).
  const box = new THREE.Box3();
  for (const mesh of place(5).filter((m) => m.geometry.getAttribute("color"))) {
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(0, m);
    const g = mesh.geometry.clone().applyMatrix4(m);
    g.computeBoundingBox();
    box.union(g.boundingBox!);
  }
  expect(box.max.y).toBeLessThanOrEqual(14 * 1.01);
  expect(box.max.y).toBeGreaterThan(14 - 2);
  expect(box.min.y).toBeGreaterThanOrEqual(3 - 1.5);
  expect(box.max.x - box.min.x).toBeLessThanOrEqual(9 * 1.1);
  expect(box.max.x - box.min.x).toBeGreaterThan(9 * 0.85);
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
  const drawn = layer.children.filter((m) => (m as THREE.InstancedMesh).isInstancedMesh && m.visible).length;
  return { built, drawn, meshes: built.pickables.length };
};

test("draw calls do not grow with tree count or spread, and instances map back to features", () => {
  const habitsUsed = TREE_HABITS.length * NEAR_VARIANTS;
  // Plus the two shared shadow crowns.
  const small = callsFor(60, new THREE.Vector3(0, 1.6, 0));
  const big = callsFor(2000, new THREE.Vector3(0, 1.6, 0));
  expect(big.drawn).toBeLessThanOrEqual(1 + 1 + 2 * habitsUsed + TREE_HABITS.length + 2 + 2);
  expect(big.drawn).toBeLessThanOrEqual(small.drawn + 2 * habitsUsed + TREE_HABITS.length);
  for (const p of big.built.pickables)
    if ((p.mesh as THREE.InstancedMesh).count > 0) expect(p.owner(0)).toBeGreaterThanOrEqual(0);
});

test("near, middle and far are chosen by distance to each tree, not to the town centre", () => {
  const built = tree.build([feat(40, { "tree.species": "Maple" })], { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  const shown = () => built.pickables.filter((p) => (p.mesh as THREE.InstancedMesh).visible);
  const at = (x: number) => {
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(x, 1.6, 0);
    cam.updateMatrixWorld(true);
    layer.update(cam);
    const meshes = shown();
    expect(meshes.every((p) => p.owner(0) === 0)).toBe(true);
    return meshes.map((p) => p.mesh);
  };
  const near = at(285); // 5 m away: bole, branches, leaves
  const far = at(80); // 200 m: the tree's picture
  const middle = at(200); // 80 m: the tree's picture
  expect([near.length, far.length, middle.length]).toEqual([3, 1, 1]);
  expect([...near, ...far, ...middle].length).toBe(new Set([...near, ...far, ...middle]).size);
  expect(
    built.pickables.every(
      (p) => (p.mesh as THREE.InstancedMesh).visible === (p.mesh as THREE.InstancedMesh).count > 0,
    ),
  ).toBe(true);
  // the owner of an instance still maps back after the sort
  expect(shown().every((p) => p.owner(0) === 0)).toBe(true);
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

test("level choice: the near edges, their hysteresis, the cap and low power", () => {
  const at = (...d: number[]) => [...chooseTiers(d, null)];
  expect(at(0, NEAR_M, NEAR_M + 0.1, 119, 121, FAR_MIN_M + 100)).toEqual([0, 0, 1, 1, 2, 2]);
  // A near tree holds until 45 m; a middle tree is not picked up until 35 m.
  const prev = chooseTiers([30, 40], null);
  expect([...prev]).toEqual([0, 1]);
  expect([...chooseTiers([NEAR_DROP_M - 1, 40], prev)]).toEqual([0, 1]);
  expect([...chooseTiers([NEAR_DROP_M + 1, 36], prev)]).toEqual([1, 1]);
  // Middle holds to 130 m once there.
  const mid = chooseTiers([100], null);
  expect([...chooseTiers([125], mid)]).toEqual([1]);
  expect([...chooseTiers([131], mid)]).toEqual([2]);
  // At most 12 near, the closest; the rest of those in range go to the middle.
  const crowd = Array.from({ length: 30 }, (_, i) => 1 + i);
  const t = chooseTiers(crowd, null);
  expect(t.filter((x) => x === 0).length).toBe(NEAR_MAX);
  expect([...t.slice(0, NEAR_MAX)].every((x) => x === 0)).toBe(true);
  expect(t[NEAR_MAX]).toBe(1);
  expect(chooseTiers(crowd, null, true).filter((x) => x === 0).length).toBe(NEAR_MAX_LOW_POWER);
  // The middle level is capped too.
  const wood = Array.from({ length: 600 }, (_, i) => 40 + i * 0.1);
  expect(chooseTiers(wood, null).filter((x) => x === 1).length).toBe(MID_MAX);
});

test("leaves go to the nearest trees in view, and a small turn changes nothing", () => {
  // 20 trees on a ring-ish spread around the walker at the origin, every 18 degrees, distances 10 to 29 m.
  const n = 20;
  const dist = Array.from({ length: n }, (_, i) => 10 + i);
  const angle = (i: number) => i * 18; // bearing of tree i, degrees
  const offFor = (heading: number) =>
    dist.map((_, i) => {
      const d = Math.abs(((((angle(i) - heading) % 360) + 540) % 360) - 180);
      return d;
    });
  const near = (t: Uint8Array) => [...t].flatMap((x, i) => (x === 0 ? [i] : []));
  const first = chooseTiers(dist, null, false, offFor(0));
  const inView = (h: number) => offFor(h).flatMap((o, i) => (o <= VIEW_HALF_DEG ? [i] : []));
  const want = inView(0)
    .sort((a, b) => dist[a]! - dist[b]!)
    .slice(0, NEAR_MAX);
  expect(near(first).filter((i) => want.includes(i)).length).toBe(want.length);
  expect(near(first).length).toBeLessThanOrEqual(NEAR_MAX);
  // After a half turn, the trees now in view hold the leaves.
  const back = chooseTiers(dist, first, false, offFor(180));
  const wantBack = inView(180);
  expect(wantBack.every((i) => back[i] === 0)).toBe(true);
  expect(near(back).length).toBeLessThanOrEqual(NEAR_MAX);
  // Turning 5 degrees back and forth changes nothing.
  let prev = first;
  for (const h of [5, 0, 5, 0, -5, 0, -5, 5, -5, 5]) {
    const t = chooseTiers(dist, prev, false, offFor(h));
    expect([...t]).toEqual([...first]);
    prev = t;
  }
  // However many trees, the leafy ones never pass the cap.
  expect(near(chooseTiers(dist, back, false, offFor(90))).length).toBeLessThanOrEqual(NEAR_MAX);
  expect(near(chooseTiers(dist, back, true, offFor(90))).length).toBeLessThanOrEqual(NEAR_MAX_LOW_POWER);
});

test("with more than 12 trees in view, the nearest 12 in view are leafy, not nearer ones behind", () => {
  // 30 trees, 2 degrees apart from straight ahead; 21 are in view. Four nearer trees stand right behind.
  const ahead = Array.from({ length: 30 }, (_, i) => ({ d: 20 + i * 0.5, a: i * 2 }));
  const behind = Array.from({ length: 4 }, (_, i) => ({ d: 5 + i, a: 180 }));
  const all = [...behind, ...ahead];
  const t = chooseTiers(
    all.map((x) => x.d),
    null,
    false,
    all.map((x) => x.a),
  );
  const leafy = [...t].flatMap((x, i) => (x === 0 ? [i] : []));
  expect(leafy).toEqual(Array.from({ length: NEAR_MAX }, (_, i) => 4 + i));
});

test("TreeLevels re-ranks on a turn, at most every pause, and finishes a held-back turn", () => {
  // Ten trees ahead (towards -z) and ten nearer behind, the walker at the origin looking at -z.
  const spots: [number, number][] = [
    ...Array.from({ length: 10 }, (_, i): [number, number] => [(i % 3) - 1, -(15 + i)]),
    ...Array.from({ length: 10 }, (_, i): [number, number] => [(i % 3) - 1, 5 + i]),
  ];
  const layer = new TreeLevels(spots);
  let clock = 0;
  layer.now = () => clock;
  const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 500);
  cam.position.set(0, 1.6, 0);
  const leafy = () => spots.flatMap((_, i) => (layer.tierOf(i) === 0 ? [i] : []));
  expect(layer.refresh(cam)).toBe(true);
  expect(leafy().length).toBe(NEAR_MAX);
  expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].every((i) => layer.tierOf(i) === 0)).toBe(true);
  // A small turn changes nothing.
  cam.rotation.y = (3 * Math.PI) / 180;
  clock += TURN_EVERY_MS * 2;
  expect(layer.refresh(cam)).toBe(false);
  // A real turn after the pause is sorted at once; it changes nothing here, the same trees stay in view.
  cam.rotation.y = (10 * Math.PI) / 180;
  clock += TURN_EVERY_MS * 2;
  expect(layer.refresh(cam)).toBe(false);
  // A half turn inside the pause is held back, then done once the pause is over, with no further move.
  cam.rotation.y = Math.PI;
  clock += 10;
  expect(layer.refresh(cam)).toBe(false);
  expect(layer.tierOf(0)).toBe(0);
  clock += TURN_EVERY_MS;
  expect(layer.refresh(cam)).toBe(true);
  expect([10, 11, 12, 13, 14, 15, 16, 17, 18, 19].every((i) => layer.tierOf(i) === 0)).toBe(true);
  expect(leafy().length).toBeLessThanOrEqual(NEAR_MAX);
});

test("a tree's colour is its own, stable, varies between trees, and is the same tree's at every level", () => {
  const a = crownTint(1234, false);
  expect(crownTint(1234, false).getHex()).toBe(a.getHex());
  const seeds = Array.from({ length: 40 }, (_, i) => i * 7919 + 3);
  expect(new Set(seeds.map((x) => crownTint(x, false).getHex())).size).toBeGreaterThan(20);
  expect(crownTint(5, true).getHex()).not.toBe(crownTint(5, false).getHex());
  // Near leaves are painted at the middling tint, so the near colour times it is the far colour, whatever the tree.
  for (const seed of [3, 1234, 7919, 99999]) {
    for (const evergreen of [false, true]) {
      const far = crownTint(seed, evergreen);
      const near = nearTint(seed, evergreen);
      expect(near.r * TINT_MEAN[0]).toBeCloseTo(far.r, 6);
      expect(near.g * TINT_MEAN[1]).toBeCloseTo(far.g, 6);
      expect(near.b * TINT_MEAN[2]).toBeCloseTo(far.b, 6);
    }
  }
  // The same tree gets its own colour on every mesh that draws leaves.
  const built = tree.build([feat(1)], { recipe: "tree" }, ctx);
  const layer = built.object as unknown as { partition(c: THREE.Vector3 | null): void };
  const seed = ctx.hash("t1");
  const c = new THREE.Color();
  for (const [at, want] of [
    [null, crownTint(seed, false)],
    [new THREE.Vector3(60, 1.6, 0), crownTint(seed, false)],
    [new THREE.Vector3(5, 1.6, 0), nearTint(seed, false)],
  ] as const) {
    layer.partition(at);
    const tinted = built.pickables
      .map((p) => p.mesh as THREE.InstancedMesh)
      .filter((m) => m.visible && m.instanceColor);
    expect(tinted.length).toBeGreaterThan(0);
    for (const m of tinted) {
      m.getColorAt(0, c);
      expect(c.getHex()).toBe(want.getHex());
    }
  }
});

test("every habit has a near model grown by Open Cambridge's code, within the triangle budget", () => {
  for (const h of TREE_HABITS) {
    for (let v = 0; v < NEAR_VARIANTS; v++) {
      const n = nearTriangles(h, v);
      expect(n).toBeGreaterThan(1500);
      expect(n).toBeLessThanOrEqual(NEAR_TRIANGLES + 100);
      const m = nearModel(h, v);
      expect(nearModel(h, v)).toBe(m); // made once
      m.leaves.computeBoundingBox();
      const b = m.leaves.boundingBox!;
      expect(b.max.y).toBeLessThanOrEqual(1.1);
      expect(b.max.x - b.min.x).toBeLessThanOrEqual(1.2);
    }
  }
  // Habits that share a crown form share its model, and the forms differ from each other.
  expect(nearModel("round")).toBe(nearModel("oval"));
  expect(nearModel("conifer")).toBe(nearModel("pyramidal"));
  expect(nearModel("round")).not.toBe(nearModel("vase"));
  // A conifer is narrower at the top than the bottom up close.
  const width = (h: TreeHabit, lo: number, hi: number) => {
    const p = nearModel(h, 0).leaves.getAttribute("position");
    let w = 0;
    for (let i = 0; i < p.count; i++)
      if (p.getY(i) >= lo && p.getY(i) < hi) w = Math.max(w, Math.hypot(p.getX(i), p.getZ(i)));
    return w;
  };
  expect(width("conifer", 0.7, 1.1)).toBeLessThan(width("conifer", 0, 0.3) * 0.7);
});

test("the near tree is the tree the crown sheet pictures: the bake's forms, seeds and size", () => {
  const bake = readFileSync(new URL("../../viewer/bake-crowns.mjs", import.meta.url), "utf8");
  // The script names its forms in one list and its seed and size in fixed forms, so the lines are read as text.
  const forms = /const forms = \[([^\]]*)\]/
    .exec(bake)![1]!
    .match(/"[A-Za-z]+"/g)!
    .map((w) => w.slice(1, -1));
  expect(forms).toEqual([...CROWN_FORMS]);
  expect(bake).toContain("tree(habit,3277+kind*873)");
  expect(crownSeed(1)).toBe(3277 + 873);
  expect(bake).toContain(`height:${BAKE_SIZE.height}, base:${BAKE_SIZE.base}`);
  expect(bake).toContain(`14+3*randomValue()`);
  expect(bake).toContain(`dbh:${BAKE_SIZE.dbh}`);
  // Every form of the sheet is grown by their code from the bake's size, and has the near model of it.
  for (const form of CROWN_FORMS) {
    const { g } = bakeTree(form);
    expect(g.tips.length).toBeGreaterThan(20);
    expect(g.x.length).toBeGreaterThan(100);
    expect(nearModelOfForm(form)).toBe(nearModelOfForm(form));
  }
  // Each habit of the closed list has a form.
  for (const h of TREE_HABITS) expect(CROWN_FORMS).toContain(formOf(h));
});

test("no smooth, cone or six-sided crown is built at any distance", () => {
  const feats = TREE_HABITS.flatMap((habit, i) => [
    feat(i, { "tree.habit": habit, "tree.height_m": 12 }),
    feat(i + 20, { "tree.habit": habit, "tree.height_m": 12, "tree.in_leaf": false }),
  ]);
  const built = tree.build(feats, { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  const models = new Set<THREE.BufferGeometry>();
  for (const h of TREE_HABITS)
    for (const g of [nearModel(h).branches, nearModel(h).leaves, nearModel(h).veil]) models.add(g);
  for (const mesh of layer.children as THREE.InstancedMesh[]) {
    const g = mesh.geometry;
    if (g.getAttribute("crownType")) {
      // The picture of the tree: one card and a trunk strip, or the strip alone for a bare tree.
      expect(triangleCount(g)).toBeLessThanOrEqual(4);
    } else if (models.has(g)) {
      // A grown model, or the body that casts its shadow: 80 faces of a ball, never a six-sided double cone.
      if (g.getAttribute("position").count === 240) expect(g.index).toBeNull();
    } else {
      // The bole is the one other shape: an eight-sided tube.
      expect(triangleCount(g)).toBe(8 * 3 * 2);
    }
  }
  // The far and middle levels are both the picture, from one mesh each for leafy and bare trees.
  const cards = (layer.children as THREE.InstancedMesh[]).filter((m) => m.geometry.getAttribute("crownType"));
  expect(cards.length).toBe(4);
  expect(cards.map((m) => triangleCount(m.geometry)).sort()).toEqual([2, 2, 4, 4]);
});

test("a tree not in leaf is bare at every distance: no leaf card, no crown picture", () => {
  const built = tree.build([feat(0, { "tree.in_leaf": false })], { recipe: "tree" }, ctx);
  const layer = built.object as unknown as THREE.LOD & { partition(c: THREE.Vector3 | null): void };
  for (const at of [new THREE.Vector3(5, 1.6, 0), new THREE.Vector3(60, 1.6, 0), null]) {
    layer.partition(at);
    const drawn = (layer.children as THREE.InstancedMesh[]).filter((m) => m.visible);
    expect(drawn.length).toBeGreaterThan(0);
    for (const m of drawn) {
      // Only the trunk strip's two triangles of a far card; never the crown's.
      if (m.geometry.getAttribute("crownType")) expect(triangleCount(m.geometry)).toBe(2);
      expect((m.material as THREE.MeshLambertMaterial).alphaTest ?? 0).toBeLessThanOrEqual(0.5);
    }
    expect(drawn.some((m) => m.geometry.getAttribute("color") && !m.geometry.getAttribute("crownType"))).toBe(
      false,
    );
  }
});

test("4,000 seeded trees stay inside the triangle and draw-call budgets in any view", () => {
  const n = 4000;
  const rand = (() => {
    let s = 99;
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  })();
  const spread = (side: number) =>
    Array.from({ length: n }, (_, i) =>
      feat(0, {
        _id: `w${i}`,
        "tree.habit": TREE_HABITS[i % TREE_HABITS.length],
        "tree.height_m": 6 + rand() * 14,
      }),
    ).map((f) => {
      const x = (rand() - 0.5) * side;
      const y = (rand() - 0.5) * side;
      f.geometry = { type: "Point", coordinates: P.toLonLat(x, y, 0).slice(0, 2) } as never;
      return f;
    });
  const measure = (feats: ChunkFeature[], cam: THREE.Vector3, shadows: boolean) => {
    const built = tree.build(feats, { recipe: "tree" }, ctx);
    const layer = built.object as THREE.LOD;
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(cam);
    camera.updateMatrixWorld(true);
    layer.update(camera);
    let tris = 0;
    let calls = 0;
    // Every drawn mesh counts, the invisible shadow crowns too: they are not pickable but they cost a call.
    for (const child of layer.children) {
      const mesh = child as THREE.InstancedMesh;
      if (!mesh.isInstancedMesh || !mesh.visible) continue;
      calls += shadows && mesh.castShadow ? 2 : 1;
      tris += triangleCount(mesh.geometry) * mesh.count * (shadows && mesh.castShadow ? 2 : 1);
    }
    return { tris, calls };
  };
  const budget = { tris: 116_000, calls: 60 };
  // A town-wide scatter, viewed from its middle (the densest place) and from its edge.
  const town = spread(1400);
  for (const cam of [new THREE.Vector3(0, 1.6, 0), new THREE.Vector3(650, 1.6, 650)]) {
    const r = measure(town, cam, true);
    expect(r.tris).toBeLessThanOrEqual(budget.tris);
    expect(r.calls).toBeLessThanOrEqual(budget.calls);
  }
  // Every tree within 300 m of the camera: the worst case for the middle and far levels.
  const dense = spread(300);
  const r = measure(dense, new THREE.Vector3(0, 1.6, 0), true);
  expect(r.tris).toBeLessThanOrEqual(budget.tris);
  expect(r.calls).toBeLessThanOrEqual(budget.calls);
});

test("a tree in leaf casts a crown shadow that covers its crown, a bare one casts none, and it adds at most 10%", () => {
  const near = new THREE.Vector3(0, 1.6, 0);
  const build = (props: Record<string, unknown>[], lowPower = false) => {
    const feats = props.map((p, i) =>
      feat(i, { "tree.habit": "round", "tree.height_m": 12, "tree.crown_spread_m": 8, ...p }),
    );
    const built = tree.build(feats, { recipe: "tree" }, { ...ctx, lowPower });
    const layer = built.object as THREE.LOD;
    const cam = new THREE.PerspectiveCamera();
    cam.position.copy(near);
    cam.updateMatrixWorld(true);
    layer.update(cam);
    const drawn = layer.children.filter(
      (m): m is THREE.InstancedMesh => (m as THREE.InstancedMesh).isInstancedMesh && m.visible,
    );
    const casters = drawn.filter((m) => m.castShadow);
    const shadowTris = casters.reduce((a, m) => a + triangleCount(m.geometry) * m.count, 0);
    const veils = casters.filter((m) => !built.pickables.some((p) => p.mesh === m));
    return { built, drawn, casters, veils, shadowTris };
  };
  const leafy = build([{}]);
  const bare = build([{ "tree.in_leaf": false }]);
  const boxes = (ms: THREE.InstancedMesh[]) =>
    ms.flatMap((m) =>
      Array.from({ length: m.count }, (_, k) => {
        const mat = new THREE.Matrix4();
        m.getMatrixAt(k, mat);
        return new THREE.Box3()
          .setFromBufferAttribute(m.geometry.getAttribute("position") as THREE.BufferAttribute)
          .applyMatrix4(mat);
      }),
    );
  // The shadow crown is the one caster that is not pickable: one mesh, as wide as the spread both ways.
  expect(leafy.veils.length).toBe(1);
  const [crown] = boxes(leafy.veils);
  expect(crown!.max.x - crown!.min.x).toBeGreaterThanOrEqual(8 * 0.75);
  expect(crown!.max.z - crown!.min.z).toBeGreaterThanOrEqual(8 * 0.7);
  expect(crown!.max.y).toBeGreaterThanOrEqual(12 * 0.9);
  expect(crown!.min.y).toBeGreaterThan(1);
  expect(crown!.min.y).toBeLessThanOrEqual(6);
  // It writes neither colour nor depth, is not pickable, and a ray passes through it.
  const veil = leafy.veils[0]!.material as THREE.MeshBasicMaterial;
  expect(veil.colorWrite).toBe(false);
  expect(veil.depthWrite).toBe(false);
  expect(leafy.built.pickables.some((p) => p.mesh === leafy.veils[0])).toBe(false);
  const hits: THREE.Intersection[] = [];
  leafy.veils[0]!.raycast(
    new THREE.Raycaster(new THREE.Vector3(0, 5, -20), new THREE.Vector3(0, 0, 1)),
    hits,
  );
  expect(hits.length).toBe(0);
  // A bare tree has no crown caster and no leaf cards, and still casts its branches.
  expect(bare.veils.length).toBe(0);
  expect(bare.shadowTris).toBeGreaterThan(0);
  const leafCards = (d: THREE.InstancedMesh[]) =>
    d.filter((m) => (m.material as THREE.MeshLambertMaterial).alphaTest > 0 && m.geometry.getAttribute("uv"));
  expect(leafCards(leafy.drawn).length).toBeGreaterThan(0);
  expect(leafCards(bare.drawn).length).toBe(0);
  expect(leafy.shadowTris).toBeLessThanOrEqual(bare.shadowTris * 1.1);
  // Low power casts nothing, so builds no crown.
  expect(build([{}], true).veils.length).toBe(0);
  // Mixed: one shared mesh per crown form, only for the leafy trees.
  const mixed = build([{}, { "tree.in_leaf": false }, { "tree.habit": "conifer" }, { "tree.habit": "vase" }]);
  expect(mixed.veils.length).toBe(3);
  expect(mixed.veils.map((m) => m.count)).toEqual([1, 1, 1]);
});
