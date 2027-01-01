// A walk heals only what a step changed: the pieces new to the set or beside one that came or went. The ground after
// the walk is the ground built at once. An invented hillside of 60 outlines in two materials on the widest ground
// (a 2 km square), walked 336 m. Measured: about 8 s for the file, over the usual 5 s, because each test builds a 2 km ground piece by piece as the terrain does.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { Ground, type Paving, type Pt } from "../src/ground";
import { healSeams } from "../src/seams";
import { Terrain } from "../src/terrain";

const land = (e: number, n: number) => 0.06 * e + 0.04 * n + 0.4 * Math.sin(e / 7) + 0.3 * Math.cos(n / 5);
const rect = (e: number, n: number, w: number, d: number): Pt[] => [
  [e, n],
  [e + w, n],
  [e + w, n + d],
  [e, n + d],
];
const pavings: Paving[] = [];
for (let k = 0; k < 30; k++) {
  pavings.push({ polygon: rect(k * 11.5 + 1.3 - 200, 4, 3.1, 11), rank: 1, group: 0, tag: 2 * k });
  pavings.push({ polygon: rect(k * 11.5 + 3.7 - 200, 12.5, 4.2, 2.9), rank: 0, group: 1, tag: 2 * k + 1 });
}

const START = -200;
/** Where the walk ends, on the same 8 m lattice it steps by. */
const END = 136;
const mat = () => new THREE.MeshBasicMaterial();
const setup = (uv: ((e: number, n: number) => [number, number]) | null = null) => {
  const drawn: THREE.Mesh[] = [];
  const terrain = new Terrain(
    new THREE.Scene(),
    new Ground({ base: land, pavings }),
    [-1024, -1024],
    [1024, 1024],
    mat(),
    mat(),
    [mat(), mat()],
    uv,
    drawn,
  );
  return { terrain, drawn };
};
const positions = (m: THREE.Mesh) =>
  Array.from((m.geometry.getAttribute("position") as THREE.BufferAttribute).array);
/** Triangles as a sorted list of rounded coordinates, so two lists compare as sets. */
const triangleSet = (pos: number[]): string[] => {
  const out: string[] = [];
  for (let t = 0; t + 8 < pos.length; t += 9)
    out.push(Array.from({ length: 9 }, (_, i) => Math.round(pos[t + i]! * 1e4)).join(","));
  return out.sort();
};
interface Inside {
  pieces: Map<string, { min: Pt; size: number; grass: number[]; paving: Record<number, number[]> }>;
  shown: Set<string>;
}
const inside = (t: Terrain) => t as unknown as Inside;
const touch = (a: { min: Pt; size: number }, b: { min: Pt; size: number }) =>
  a.min[0] <= b.min[0] + b.size + 1e-3 &&
  b.min[0] <= a.min[0] + a.size + 1e-3 &&
  a.min[1] <= b.min[1] + b.size + 1e-3 &&
  b.min[1] <= a.min[1] + a.size + 1e-3;
const raw = (p: { grass: number[]; paving: Record<number, number[]> }) =>
  (p.grass.length + Object.values(p.paving).reduce((n, l) => n + l.length, 0)) / 9;

test("a walking step heals only the pieces that came or went and those touching them, never the whole ground", () => {
  const { terrain } = setup();
  const t = inside(terrain);
  terrain.update(START, 10, true);
  let steps = 0;
  for (let e = START + 8; e <= END; e += 8) {
    const before = new Set(t.shown);
    const wasDrawn = new Map([...before].map((k) => [k, t.pieces.get(k)!]));
    terrain.work.healedTriangles = 0;
    if (!terrain.update(e, 10)) continue;
    steps++;
    const after = t.shown;
    const changed = [...after].filter((k) => !before.has(k)).map((k) => t.pieces.get(k)!);
    // A piece that left leaves its neighbours healed against fewer points.
    const gone = [...before].filter((k) => !after.has(k)).map((k) => wasDrawn.get(k)!);
    const healed = [...after].filter((k) => {
      const p = t.pieces.get(k)!;
      return [...changed, ...gone].some((c) => touch(p, c));
    });
    const expected = healed.reduce((n, k) => n + raw(t.pieces.get(k)!), 0);
    const everything = [...after].reduce((n, k) => n + raw(t.pieces.get(k)!), 0);
    expect(terrain.work.healedTriangles).toBe(expected);
    expect(terrain.work.healedTriangles).toBeLessThan(everything);
  }
  expect(steps).toBeGreaterThan(30);
  // Standing still, but forced to choose again: the same set is not joined and healed again.
  terrain.work.healedTriangles = 0;
  terrain.update(END, 10, true);
  expect(terrain.work.healedTriangles).toBe(0);
  expect(t.pieces.size).toBeGreaterThan(100);
});

test("the ground after a walk is the ground built at once in the same place", () => {
  const walked = setup();
  walked.terrain.update(START, 10, true);
  for (let e = START + 8; e <= END; e += 8) walked.terrain.update(e, 10);
  const once = setup();
  once.terrain.update(END, 10, true);
  const sets = (d: THREE.Mesh[]) =>
    d.map((m) => triangleSet(positions(m))).sort((a, b) => b.length - a.length);
  const a = sets(walked.drawn);
  const b = sets(once.drawn);
  expect(a.length).toBe(b.length);
  expect(a.length).toBeGreaterThan(2);
  for (let i = 0; i < a.length; i++) expect(a[i]).toEqual(b[i]);
  // The old way: every drawn piece's raw vertices joined and healed in one list, all the paving as witness, for the
  // grass and for each paving material.
  const t = inside(once.terrain);
  const grass: number[] = [];
  const byMaterial = new Map<number, number[]>();
  const witness: number[] = [];
  for (const k of t.shown) {
    const p = t.pieces.get(k)!;
    grass.push(...p.grass);
    for (const [g, l] of Object.entries(p.paving)) {
      witness.push(...l);
      byMaterial.set(Number(g), [...(byMaterial.get(Number(g)) ?? []), ...l]);
    }
  }
  const whole = [grass, ...byMaterial.values()].map((l) =>
    triangleSet(healSeams(l, l === grass ? witness : [...grass, ...witness]).map(Math.fround)),
  );
  const fromOnce = once.drawn.map((m) => triangleSet(positions(m)));
  for (const w of whole) expect(fromOnce).toContainEqual(w);
});

/** The most triangles one slice may make or heal (one piece's worth) or join. Measured on this hillside: under 300 made or healed, under 5000 joined. */
const SLICE_LIMITS = { made: 500, healed: 500, joined: 5000 };
const stepsTo = (t: Terrain, e: number) => t.steps(e, 10);
const total = (m: THREE.Mesh[]) => m.map((x) => positions(x).length).join(",");

test("a walking step is cut into slices that each make, heal or join a bounded number of triangles", () => {
  const { terrain } = setup();
  terrain.update(START, 10, true);
  const w = terrain.work;
  const most = { made: 0, healed: 0, joined: 0 };
  let slices = 0;
  for (let e = START + 8; e <= END; e += 8) {
    const run = stepsTo(terrain, e);
    if (!run) continue;
    for (;;) {
      const before = { ...w };
      const r = run.next();
      most.made = Math.max(most.made, w.madeTriangles - before.madeTriangles);
      most.healed = Math.max(most.healed, w.healedTriangles - before.healedTriangles);
      most.joined = Math.max(most.joined, w.joinedTriangles - before.joinedTriangles);
      slices++;
      if (r.done) break;
    }
  }
  expect(slices).toBeGreaterThan(200);
  expect(most.made).toBeGreaterThan(0);
  expect(most.healed).toBeGreaterThan(0);
  expect(most.joined).toBeGreaterThan(0);
  for (const k of Object.keys(SLICE_LIMITS) as (keyof typeof SLICE_LIMITS)[])
    expect(most[k]).toBeLessThanOrEqual(SLICE_LIMITS[k]);
});

test("the drawn ground does not change until the new one is complete, then equals the ground built at once", () => {
  const walked = setup();
  walked.terrain.update(START, 10, true);
  const first = total(walked.drawn);
  const run = stepsTo(walked.terrain, START + 64)!;
  const meshes = [...walked.drawn];
  const before = meshes.map((m) => m.geometry);
  let r = run.next();
  let slices = 0;
  while (!r.done) {
    slices++;
    // Every slice before the last leaves the same geometry objects in the same meshes.
    expect(walked.drawn.map((m) => m.geometry)).toEqual(before);
    r = run.next();
  }
  expect(slices).toBeGreaterThan(5);
  expect(r.value).toBe(true);
  expect(total(walked.drawn)).not.toBe(first);
  const once = setup();
  once.terrain.update(START + 64, 10, true);
  const sets = (d: THREE.Mesh[]) =>
    d.map((m) => triangleSet(positions(m))).sort((a, b) => b.length - a.length);
  expect(sets(walked.drawn)).toEqual(sets(once.drawn));
  // The normals are those a mesh computes for itself.
  for (const m of walked.drawn) {
    const g = m.geometry.clone();
    g.deleteAttribute("normal");
    g.computeVertexNormals();
    const a = Array.from(m.geometry.getAttribute("normal").array);
    const b = Array.from(g.getAttribute("normal").array);
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(1e-5);
  }
});

/** A step gets this many slices before the walker has moved on: fewer than a whole step needs. */
const SLICES_BEFORE_REPLACED = 100;

test("a walker who never stops still gets the new ground, because each newer step keeps the work already done", () => {
  const { terrain, drawn } = setup();
  terrain.update(START, 10, true);
  const start = total(drawn);
  let swaps = 0;
  let stopped = 0;
  // A step is stopped after a few slices, before it can finish, and the next begins 4 m further on, the nearest the walker's place changes the choice.
  for (let e = START + 8; e <= END; e += 4) {
    const run = stepsTo(terrain, e);
    if (!run) continue;
    for (let i = 0; i < SLICES_BEFORE_REPLACED; i++) {
      const r = run.next();
      if (r.done) {
        if (r.value) swaps++;
        break;
      }
      if (i === SLICES_BEFORE_REPLACED - 1) {
        run.return(false);
        stopped++;
      }
    }
  }
  expect(stopped).toBeGreaterThan(10);
  expect(swaps).toBeGreaterThan(0);
  expect(total(drawn)).not.toBe(start);
});

test("the texture coordinates of a walked ground equal those of the ground built at once", () => {
  const uv = (e: number, n: number): [number, number] => [e / 10, n / 10];
  const walked = setup(uv);
  walked.terrain.update(START, 10, true);
  for (let e = START + 8; e <= END; e += 8) walked.terrain.update(e, 10);
  const once = setup(uv);
  once.terrain.update(END, 10, true);
  const grass = (d: THREE.Mesh[]) => d.find((m) => m.geometry.getAttribute("uv"))!;
  const a = grass(walked.drawn);
  const b = grass(once.drawn);
  const pairs = (m: THREE.Mesh) => {
    const p = positions(m);
    const u = Array.from(m.geometry.getAttribute("uv").array);
    expect(u.length).toBe((p.length / 3) * 2);
    return Array.from({ length: p.length / 3 }, (_, i) =>
      [p[i * 3], p[i * 3 + 1], p[i * 3 + 2], u[i * 2], u[i * 2 + 1]]
        .map((x) => Math.round(x! * 1e4))
        .join(","),
    ).sort();
  };
  expect(pairs(a)).toEqual(pairs(b));
});

test("far ground still waited for stays waited for until a step has joined it, and a step stopped inside the join changes nothing", () => {
  const { terrain, drawn } = setup();
  terrain.update(START, 10, true, 120);
  const waiting = terrain.pending();
  expect(waiting).toBeGreaterThan(0);
  const before = drawn.map((m) => m.geometry);
  // A step with no near limit makes the far pieces itself: stopped on every slice before its last, nothing moves.
  const healedBefore = terrain.work.healedTriangles;
  const run = terrain.steps(START + 64, 10)!;
  let r = run.next();
  while (!r.done) {
    expect(terrain.pending()).toBe(waiting);
    expect(drawn.map((m) => m.geometry)).toEqual(before);
    // Stop once the step has begun healing: the pieces are all made, and only the join is left.
    if (terrain.work.healedTriangles > healedBefore) break;
    r = run.next();
  }
  run.return(false);
  expect(r.done).toBe(false);
  expect(terrain.pending()).toBe(waiting);
  // Run to the end instead: the far ground is drawn and nothing is waited for.
  const second = terrain.steps(START + 128, 10)!;
  let d = second.next();
  while (!d.done) d = second.next();
  expect(terrain.pending()).toBe(0);
});

test("a paving added after the first draw is drawn once the terrain is reset, never the stale uncut grass", () => {
  const drawn: THREE.Mesh[] = [];
  const ground = new Ground({ base: (e, n) => 0.05 * e + 0.03 * n });
  const terrain = new Terrain(
    new THREE.Scene(),
    ground,
    [-64, -64],
    [64, 64],
    mat(),
    mat(),
    [mat()],
    null,
    drawn,
  );
  terrain.update(0, 0, true);
  const grassBefore = triangleSet(positions(drawn[0]!)).length;
  ground.addPavings([{ polygon: rect(-10, -4, 20, 8), rank: 4, group: 0, tag: -1, keep: true }]);
  terrain.reset();
  terrain.update(0, 0, true);
  const paving = drawn.find((m) => terrain.isPaving(m));
  expect(paving).toBeDefined();
  expect(positions(paving!).length).toBeGreaterThan(0);
  expect(triangleSet(positions(drawn[0]!)).length).not.toBe(grassBefore);
});
