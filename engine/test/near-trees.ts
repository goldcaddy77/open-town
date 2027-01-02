// The trees of the speed check's area, drawn by the tree recipe and counted for each of the speed check's three phone views.
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import { AREA_HALF, rng } from "../../tests/support/backdrop-town";
import { VIEWS } from "../../tests/support/speed-views";
import { tree } from "../src/recipes/tree";
import type { RecipeContext } from "../src/recipes/types";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const HABITS = ["round", "conifer", "columnar", "spreading", "vase"] as const;

/** Trees of every size in the area (east -220 to 220, north -140 to 140), deterministic: yard and street trees at every distance from a camera in it. */
function areaTrees(count: number): ChunkFeature[] {
  const r = rng(3672);
  return Array.from({ length: count }, (_, i) => {
    const e = (r() * 2 - 1) * AREA_HALF[0];
    const n = (r() * 2 - 1) * AREA_HALF[1];
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: P.toLonLat(e, n, 0).slice(0, 2) },
      properties: {
        _id: `t${i}`,
        "tree.habit": HABITS[i % HABITS.length],
        "tree.height_m": 5 + r() * 15,
        "tree.crown_spread_m": 3 + r() * 7,
      },
    } as unknown as ChunkFeature;
  });
}

/** Triangles the area's trees draw in each view, at phone size and with the phone's cheaper settings: the leaves and trunks, not the shadow-only crown. */
export function nearTreeTriangles(count = 400): Record<string, number> {
  const ctx: RecipeContext = {
    frame: P,
    settings: {},
    materials: {},
    hash: (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7),
    lowPower: true,
    groundHeight: () => 0,
  };
  const built = tree.build(areaTrees(count), { recipe: "tree" }, ctx);
  const layer = built.object as THREE.LOD;
  const out: Record<string, number> = {};
  for (const [name, v] of Object.entries(VIEWS)) {
    const camera = new THREE.PerspectiveCamera(60, 390 / 780);
    camera.position.set(v.e, v.u, 0);
    const yaw = (v.yaw_deg * Math.PI) / 180;
    const pitch = (v.pitch_deg * Math.PI) / 180;
    camera.lookAt(
      v.e + Math.sin(yaw) * Math.cos(pitch),
      v.u + Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch),
    );
    camera.updateMatrixWorld(true);
    layer.update(camera);
    let triangles = 0;
    for (const p of built.pickables) {
      const m = p.mesh as THREE.InstancedMesh;
      const material = m.material as THREE.Material;
      if (!m.visible || material.colorWrite === false) continue;
      const g = m.geometry;
      const perInstance = (g.index ? g.index.count : g.getAttribute("position").count) / 3;
      triangles += perInstance * m.count;
    }
    out[name] = triangles;
  }
  return out;
}
