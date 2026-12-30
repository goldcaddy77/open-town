// The geometry snapshot of a scene: triangle count, bounds, parts per kind and a hash of the positions
// (already rounded to a millimetre). Two builds of the same files give the same snapshot.
import type { House } from "@opentown/contracts";
import { type HouseBox, type Placed, sceneMesh, type Vec3 } from "./geometry";

export interface SceneHouse {
  id: string;
  house: House;
  box: HouseBox;
  placed: Placed;
}
export interface Snapshot {
  triangles: number;
  bounds: { min: Vec3; max: Vec3 };
  parts: Record<string, number>;
  /** Parts with an estimated or derived method, in total: they say so when tapped. */
  estimated: number;
  issues: number;
  /** Part kinds the house builder has no builder for yet: named here, never drawn as a box. */
  not_drawn: string[];
  hash: string;
}

/** A 53-bit string hash (cyrb53) of the integer millimetre positions. */
export function hashPositions(tris: readonly Vec3[]): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const v of tris)
    for (const x of v) {
      const n = Math.round(x * 1000);
      h1 = Math.imul(h1 ^ n, 2654435761);
      h2 = Math.imul(h2 ^ n, 1597334677);
    }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export function snapshotScene(houses: readonly SceneHouse[]): Snapshot {
  const meshes = houses.map((h) => sceneMesh(h.house, h.box, h.placed));
  const tris = meshes.flatMap((m) => m.groups.flatMap((g) => g.tris));
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of tris)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, v[i]!);
      max[i] = Math.max(max[i]!, v[i]!);
    }
  const parts: Record<string, number> = {};
  let estimated = 0;
  let issues = 0;
  for (const [i, { house }] of houses.entries()) {
    issues += meshes[i]!.issues;
    for (const { part, p } of house.parts) {
      parts[part.kind] = (parts[part.kind] ?? 0) + 1;
      const weak = (m: unknown) => m === "estimated" || m === "derived";
      if (weak(p[0]) || weak(p[4])) estimated++;
    }
  }
  return {
    triangles: tris.length / 3,
    bounds: { min: tris.length ? min : [0, 0, 0], max: tris.length ? max : [0, 0, 0] },
    parts: Object.fromEntries(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1))),
    estimated,
    issues,
    not_drawn: [...new Set(meshes.flatMap((m) => m.notDrawn))].sort(),
    hash: hashPositions(tris),
  };
}
