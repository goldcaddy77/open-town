// A walk heals only what a step changed: the pieces new to the set or beside one that came or went. The ground after
// the walk is the ground built at once. An invented hillside of 60 outlines in two materials on the widest ground
// (a 2 km square), walked 336 m. The file's time is printed by the runner; it builds each piece as the terrain does.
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
const setup = () => {
  const drawn: THREE.Mesh[] = [];
  const terrain = new Terrain(
    new THREE.Scene(),
    new Ground({ base: land, pavings }),
    [-1024, -1024],
    [1024, 1024],
    mat(),
    mat(),
    [mat(), mat()],
    null,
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
