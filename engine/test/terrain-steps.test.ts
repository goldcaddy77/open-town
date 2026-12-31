// Takes about 5 s: it builds the hillside's ground pieces as the terrain does, in the walk and once.
// A walk heals only what a step changed: the pieces new to the set and those whose square touches one. The ground after
// the walk is the ground healed all at once. An invented hillside of 60 outlines in two materials, walked 340 m.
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
for (let k = 0; k < 7; k++) {
  pavings.push({ polygon: rect(k * 13 + 1.3, 4, 3.1, 11), rank: 1, group: 0, tag: 2 * k });
  pavings.push({ polygon: rect(k * 13 + 3.7, 12.5, 4.2, 2.9), rank: 0, group: 1, tag: 2 * k + 1 });
}

/** Where the walk ends, on the same 8 m lattice it steps by. */
const END = 88;
const mat = () => new THREE.MeshBasicMaterial();
const setup = () => {
  const drawn: THREE.Mesh[] = [];
  const terrain = new Terrain(
    new THREE.Scene(),
    new Ground({ base: land, pavings }),
    [-128, -128],
    [128, 128],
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
const sizeOf = (terrain: Terrain) => (terrain as unknown as { pieces: Map<string, unknown> }).pieces.size;

test("a walking step heals only new pieces and those touching them, and never the whole ground", () => {
  const { terrain, drawn } = setup();
  terrain.update(-40, 10, true);
  const first = terrain.work.healedTriangles;
  expect(first).toBeGreaterThan(0);
  let steps = 0;
  let cheaper = 0;
  for (let e = -32; e <= END; e += 8) {
    terrain.work.healedTriangles = 0;
    if (!terrain.update(e, 10)) continue;
    steps++;
    const all = drawn.reduce((n, m) => n + positions(m).length / 9, 0);
    // The healed share of the whole drawn ground stays a part of it.
    if (terrain.work.healedTriangles < all) cheaper++;
    expect(terrain.work.healedTriangles).toBeLessThan(all);
  }
  expect(steps).toBeGreaterThan(5);
  expect(cheaper).toBe(steps);
  // Standing still heals nothing.
  terrain.work.healedTriangles = 0;
  terrain.update(END, 10, true);
  expect(terrain.work.healedTriangles).toBe(0);
  expect(sizeOf(terrain)).toBeGreaterThan(20);
});

test("the ground after a walk is the ground built at once in the same place", () => {
  const walked = setup();
  walked.terrain.update(-40, 10, true);
  for (let e = -32; e <= END; e += 8) walked.terrain.update(e, 10);
  const once = setup();
  once.terrain.update(END, 10, true);
  const sets = (d: THREE.Mesh[]) =>
    d.map((m) => triangleSet(positions(m))).sort((a, b) => b.length - a.length);
  const a = sets(walked.drawn);
  const b = sets(once.drawn);
  expect(a.length).toBe(b.length);
  expect(a.length).toBeGreaterThan(2);
  for (let i = 0; i < a.length; i++) expect(a[i]).toEqual(b[i]);
  // The old way: every piece's raw grass joined and healed in one list, with all the paving as witness.
  const pieces = (
    once.terrain as unknown as { pieces: Map<string, { grass: number[]; paving: Record<number, number[]> }> }
  ).pieces;
  const grass: number[] = [];
  const witness: number[] = [];
  for (const p of pieces.values()) {
    grass.push(...p.grass);
    for (const l of Object.values(p.paving)) witness.push(...l);
  }
  expect(triangleSet(healSeams(grass, witness).map(Math.fround))).toEqual(
    b[0]!.length > 0 ? triangleSet(positions(once.drawn[0]!)) : [],
  );
});
