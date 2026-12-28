// The door, step and walk meshes: batched per layer, one owner per triangle, no overlapping steps.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { entranceMeshes } from "../src/recipes/entrances";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const house = (e: number, n: number, doors = 1): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Point", coordinates: at(e, n) },
    properties: {
      "door.positions": Array.from({ length: doors }, (_, i) => ({
        position: at(e + i * 3, n),
        bearing_deg: 180,
        steps: 4,
        rise_m: 0.6,
      })),
      "front_walk.paths": [
        { path: [at(e, n), at(e, n - 2), at(e + 1, n - 5)], width_m: 1, color: "#c9c9c4" },
      ],
      "door.style": { color: "#7a5a3c", width_m: 1, height_m: 2.1 },
    },
  }) as unknown as ChunkFeature;

test("every house of a layer shares two meshes, with one owner for each triangle", () => {
  const feats = Array.from({ length: 20 }, (_, i) => ({ f: house(i * 20, 0, i % 2 ? 2 : 1), owner: i }));
  const meshes = entranceMeshes(feats, P, false);
  expect(meshes).toHaveLength(2);
  for (const { mesh, owners } of meshes) {
    expect(owners.length).toBe(mesh.geometry.getAttribute("position").count / 3);
    expect(new Set(owners).size).toBe(20);
  }
});

test("steps are separate slices of the stair, and cast no shadow on a low-power device", () => {
  const [, solids] = entranceMeshes([{ f: house(0, 0), owner: 0 }], P, false);
  expect(solids!.mesh.castShadow).toBe(true);
  expect(entranceMeshes([{ f: house(0, 0), owner: 0 }], P, true)[1]!.mesh.castShadow).toBe(false);
  // Four steps and a door, five faces of two triangles each; no step spans from the wall to its own tread.
  expect(solids!.owners.length).toBe((4 + 1) * 5 * 2);
});

test("a walk is a flat strip that faces up", () => {
  const [walks] = entranceMeshes([{ f: house(0, 0), owner: 0 }], P, false);
  const g = walks!.mesh.geometry;
  const n = g.getAttribute("normal");
  for (let i = 0; i < n.count; i++) expect(n.getY(i)).toBeGreaterThan(0.99);
});
