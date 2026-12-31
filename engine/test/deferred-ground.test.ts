// Before the first picture only what is near the walker is made of the foundations and the ground; when every job
// is done the triangles are the ones building everything at once makes. Counts jobs, not time.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { building } from "../src/recipes/building";
import { Terrain } from "../src/terrain";
import { headless } from "./headless";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const SLOPE = (e: number) => 0.1 * e;
const square = (e: number): [number, number][] => [
  [e - 4, -4],
  [e + 4, -4],
  [e + 4, 4],
  [e - 4, 4],
  [e - 4, -4],
];
const house = (id: string, e: number) =>
  ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [square(e).map(([x, n]) => frame.toLonLat(x!, n!).slice(0, 2))],
    },
    properties: {
      _id: id,
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.top_elevation_m": 6,
      "roof.form": "flat",
    },
  }) as unknown as ChunkFeature;
const ctx = {
  frame,
  settings: {},
  materials: {},
  hash: () => 0,
  lowPower: false,
  groundHeight: SLOPE,
};
const triangles = (m: THREE.Mesh) => m.geometry.getAttribute("position").count / 3;

test("a foundation far from the walker is made after the near one, and all of them add up to one build", () => {
  const built = headless(() =>
    building.build([house("a", 0), house("b", 500)], { recipe: "building" }, ctx as never),
  );
  // Nothing of the foundations stands when the layer is built.
  expect(built.object.getObjectByName("foundation")).toBeUndefined();
  const jobs = built.deferred!.remaining();
  const picks = [...built.pickables];
  // The walker stands at the second house: one job at a time, nearest first, the foundation near him among the first.
  let steps = 0;
  let near: THREE.Mesh | undefined;
  while (built.deferred!.remaining()) {
    picks.push(...built.deferred!.step(0, [500, 0]));
    steps++;
    near ??= built.object.getObjectByName("foundation") as THREE.Mesh | undefined;
    if (steps === 1) {
      // After one job: only the near house has a foundation, and a tap on it names that house.
      expect(near).toBeDefined();
      const pick = picks.find((p) => p.mesh === near)!;
      expect(new Set(Array.from({ length: triangles(near!) }, (_, f) => pick.owner(f)))).toEqual(
        new Set([1]),
      );
    }
  }
  expect(steps).toBe(jobs);
  expect(near).toBeDefined();
  const all = near!;
  const pick = picks.find((p) => p.mesh === all)!;
  expect(new Set(Array.from({ length: triangles(all) }, (_, f) => pick.owner(f)))).toEqual(new Set([0, 1]));
  // Each house built alone, all at once, makes the triangles the two made together.
  const alone = (id: string, e: number) => {
    const b = headless(() => building.build([house(id, e)], { recipe: "building" }, ctx as never));
    while (b.deferred!.remaining()) b.deferred!.step(Infinity, [0, 0]);
    return triangles(b.object.getObjectByName("foundation") as THREE.Mesh);
  };
  expect(triangles(all)).toBe(alone("a", 0) + alone("b", 500));
  // One draw call: the later job grew the mesh that stood, and handed out no second one.
  expect(picks.filter((p) => p.mesh.name === "foundation").length).toBe(1);
});

test("the ground within the near distance is drawn at once, the rest after, and the whole ends the same as built at once", () => {
  const ground = new Ground({ base: (e, n) => 0.002 * e + 0.001 * n });
  const make = () => {
    const drawn: THREE.Mesh[] = [];
    const mat = new THREE.MeshBasicMaterial();
    const t = new Terrain(new THREE.Scene(), ground, [-1024, -1024], [1024, 1024], mat, mat, [], null, drawn);
    return { t, drawn };
  };
  const count = (drawn: THREE.Mesh[]) => drawn.reduce((n, m) => n + triangles(m), 0);
  const eager = make();
  eager.t.update(0, 0, true);
  expect(eager.t.pending()).toBe(0);
  const lazy = make();
  lazy.t.update(0, 0, true, 120);
  expect(lazy.t.pending()).toBeGreaterThan(0);
  // Near the walker the ground is there already: a vertex within 20 m of him.
  const near = lazy.drawn.flatMap((m) => Array.from(m.geometry.getAttribute("position").array));
  let closest = Infinity;
  for (let k = 0; k < near.length; k += 3) closest = Math.min(closest, Math.hypot(near[k]!, near[k + 2]!));
  expect(closest).toBeLessThan(20);
  expect(count(lazy.drawn)).toBeLessThan(count(eager.drawn));
  // A slice builds some and does not join; the last one joins and says a frame is wanted.
  let joined = false;
  let slices = 0;
  while (lazy.t.pending()) {
    joined = lazy.t.buildWaiting(0, [0, 0]);
    slices++;
  }
  expect(joined).toBe(true);
  expect(slices).toBeGreaterThan(1);
  expect(count(lazy.drawn)).toBe(count(eager.drawn));
});

/** Plan area drawn, square metres. */
const planArea = (drawn: THREE.Mesh[]) => {
  let sum = 0;
  for (const m of drawn) {
    const p = m.geometry.getAttribute("position").array;
    for (let k = 0; k + 8 < p.length; k += 9)
      sum +=
        Math.abs(
          (p[k + 3]! - p[k]!) * (p[k + 8]! - p[k + 2]!) - (p[k + 6]! - p[k]!) * (p[k + 5]! - p[k + 2]!),
        ) / 2;
  }
  return sum;
};
const walkTerrain = () => {
  const ground = new Ground({ base: (e, n) => 3 * Math.sin(e / 40) * Math.cos(n / 55) });
  const drawn: THREE.Mesh[] = [];
  const mat = new THREE.MeshBasicMaterial();
  const t = new Terrain(new THREE.Scene(), ground, [-1024, -1024], [1024, 1024], mat, mat, [], null, drawn);
  return { t, drawn };
};

test("a walk never opens a hole in ground already drawn, as the viewer steps it after the first picture", () => {
  const { t, drawn } = walkTerrain();
  t.update(0, 0, true, 120);
  while (t.pending()) t.buildWaiting(0, [0, 0]);
  const full = planArea(drawn);
  for (let e = 4; e <= 100; e += 4) {
    t.update(e, 0, false);
    expect(t.pending()).toBe(0);
    expect(planArea(drawn)).toBeCloseTo(full, 0);
  }
}, 30_000);

test("a walk never opens a hole in ground already drawn while far pieces wait", () => {
  const { t, drawn } = walkTerrain();
  t.update(0, 0, true, 120);
  while (t.pending()) t.buildWaiting(0, [0, 0]);
  const full = planArea(drawn);
  let waited = 0;
  for (let e = 4; e <= 100; e += 4) {
    t.update(e, 0, false, 120);
    if (t.pending()) waited++;
    expect(planArea(drawn)).toBeCloseTo(full, 0);
    if (t.pending()) t.buildWaiting(0, [e, 0]);
    expect(planArea(drawn)).toBeCloseTo(full, 0);
  }
  expect(waited).toBeGreaterThan(0);
}, 30_000);
