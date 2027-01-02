// Counts for the invented town's houses as a phone builds them: triangles in view, triangles of the meshes that cast a
// shadow, and the bytes of every vertex and index buffer. No browser: the recipe is run and the meshes it made are read.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChunkFeature, type House, projector } from "@opentown/contracts";
import * as THREE from "three";
import { SHADOW_BOX_M } from "../src/lighting";
import { building } from "../src/recipes/building";
import type { RecipeContext } from "../src/recipes/types";
import { headless } from "./headless";

const FIXTURE = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data");
/** The town's boundary, metres east or north of the origin; a building beyond it is not part of the town. */
const BOUNDARY_M = 300;
const frame = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });

const house = {
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: [
    {
      part: {
        kind: "window",
        id: "w1",
        side: "front",
        u: 1,
        v: 0.9,
        w: 1,
        h: 1.3,
        type: "double_hung",
        units: 1,
        trim: true,
        sill: true,
        shutters: false,
        finish: "trim",
      },
      p: ["seen", "high", null, "own"],
    },
  ],
  issues: [],
} as unknown as House;

export interface TownCounts {
  /** Buildings inside the town's boundary. */
  houses: number;
  /** Triangles in view, without shadows, and of the meshes that cast a shadow, for an eye on the street (6 m from its middle line, where the houses stand 14 m off). */
  near: { triangles: number; shadowTriangles: number };
  /** The same for an eye 400 m from every house. */
  far: { triangles: number; shadowTriangles: number };
  /** Bytes of every vertex and index buffer the layer holds, both forms of a mesh counted. */
  shapeBytes: number;
  /** The same bytes by mesh name, largest first. */
  bytesByMesh: Record<string, number>;
}

/** Builds each invented building as a described gabled house on a phone, finishes the deferred work, and counts. */
export function townCounts(): TownCounts {
  const data = JSON.parse(readFileSync(join(FIXTURE, "structures.geojson"), "utf8")) as {
    features: { geometry: { coordinates: number[][][] }; properties: Record<string, number | string> }[];
  };
  const inTown = data.features.filter((s) =>
    s.geometry.coordinates[0]!.every((c) => Math.abs(frame.toLocal(c[0]!, c[1]!)[0]!) <= BOUNDARY_M),
  );
  const features = inTown.map((s, i) => {
    const g = Number(s.properties.ground_m);
    const ring = s.geometry.coordinates[0]!;
    const east = ring.map((c) => frame.toLocal(c[0]!, c[1]!)[0]!);
    return {
      type: "Feature",
      geometry: s.geometry,
      properties: {
        _id: `b${i}`,
        _kind: "building",
        _p: {},
        "height.base_elevation_m": 0,
        "height.eave_elevation_m": Number(s.properties.eaves_m) - g,
        "height.top_elevation_m": Number(s.properties.peak_m) - g,
        "roof.form": "gable",
        "roof.ridge_bearing_deg": 90,
        "wall.material": "clapboard",
        "wall.color": "#ffffff",
        "frame.front_bearing_deg": 180,
        "form.frame": {
          a: {
            u0_m: 0,
            width_m: Math.max(...east) - Math.min(...east),
            first_floor_m: 0,
            exposed: ["front", "back", "left", "right"],
          },
        },
        house,
      },
    } as unknown as ChunkFeature;
  });
  const ctx = {
    frame,
    settings: { "estimate.foundation_m": 0 },
    materials: {},
    hash: () => 0,
    lowPower: true,
    groundHeight: () => 0,
  } as unknown as RecipeContext;
  const built = headless(() => building.build(features, { recipe: "building" }, ctx as never));
  while (built.deferred?.remaining()) built.deferred.step(Infinity, [0, 0]);
  let shapeBytes = 0;
  const byName: Record<string, number> = {};
  built.object.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    let bytes = 0;
    for (const a of Object.values(g.attributes)) bytes += (a as THREE.BufferAttribute).array.byteLength;
    if (g.index) bytes += g.index.array.byteLength;
    shapeBytes += bytes;
    const name = String(o.name).replace(/--?\d+,-?\d+$/, "");
    byName[name] = (byName[name] ?? 0) + bytes;
  });
  const inView = (east: number, north: number) => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(east, 1.6, -north);
    camera.updateMatrixWorld(true);
    built.object.updateMatrixWorld(true);
    built.object.traverse((o) => (o as THREE.LOD).isLOD && (o as THREE.LOD).update(camera));
    const sum = { triangles: 0, shadowTriangles: 0 };
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return;
      if (o instanceof THREE.Mesh) {
        const g = o.geometry as THREE.BufferGeometry;
        const n = g.index ? g.index.count : g.getAttribute("position").count;
        // A slice draws only its draw range (HouseLevels shares one index buffer between two levels of a cell).
        const t = Math.max(0, Math.min(n - g.drawRange.start, g.drawRange.count)) / 3;
        sum.triangles += t;
        // The shadow pass draws only what reaches the phone's near shadow box around the eye.
        const box = new THREE.Box3().setFromObject(o);
        const h = SHADOW_BOX_M / 2;
        const reaches =
          box.max.x >= east - h &&
          box.min.x <= east + h &&
          box.max.z >= -north - h &&
          box.min.z <= -north + h;
        if (o.castShadow && reaches) sum.shadowTriangles += t;
      }
      o.children.forEach(walk);
    };
    walk(built.object);
    return sum;
  };
  const bytesByMesh = Object.fromEntries(Object.entries(byName).sort((a, b) => b[1] - a[1]));
  return { houses: inTown.length, near: inView(0, 6), far: inView(400, 6), shapeBytes, bytesByMesh };
}
