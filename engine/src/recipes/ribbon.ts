// The `ribbon` recipe: a road surface along a centreline, with sidewalks and curbs either side,
// from recorded widths. A layer marked `walkable` also gives the walk its street graph.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { type Built, defineRecipe, linesOf, num, type RecipeContext, type Walkway } from "./types";

interface Strip {
  pos: number[];
  uv: number[];
  owners: number[];
}

/** A strip between two offsets from a polyline (left positive), at height y, metres. */
function strip(
  out: Strip,
  owner: number,
  line: [number, number][],
  from: number,
  to: number,
  y: number,
  tile: number,
  ground: (e: number, n: number) => number,
) {
  if (line.length < 2) return;
  const normals: [number, number][] = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)]!;
    const b = line[Math.min(line.length - 1, i + 1)]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    normals.push([-dy / len, dx / len]);
  }
  let along = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < 0.01) continue;
    const np = normals[i]!;
    const nq = normals[i + 1]!;
    const pts = [
      [p[0] + np[0] * from, p[1] + np[1] * from, along, from],
      [q[0] + nq[0] * from, q[1] + nq[1] * from, along + seg, from],
      [q[0] + nq[0] * to, q[1] + nq[1] * to, along + seg, to],
      [p[0] + np[0] * to, p[1] + np[1] * to, along, to],
    ] as const;
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const v = pts[k]!;
      // Three.js: x east, y up, z south.
      out.pos.push(v[0], y + ground(v[0], v[1]), -v[1]);
      out.uv.push(v[2] / tile, v[3] / tile);
    }
    out.owners.push(owner, owner);
    along += seg;
  }
}

function meshOf(s: Strip, material: THREE.Material, pickables: Built["pickables"], group: THREE.Group) {
  if (!s.pos.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(s.pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(s.uv, 2));
  const colors = new Float32Array(s.pos.length).fill(1);
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  group.add(mesh);
  const own = s.owners;
  pickables.push({ mesh, owner: (f) => own[f] ?? -1 });
}

export const ribbon = defineRecipe({
  name: "ribbon",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const road: Strip = { pos: [], uv: [], owners: [] };
    const walk: Strip = { pos: [], uv: [], owners: [] };
    const curb: Strip = { pos: [], uv: [], owners: [] };
    const walkways: Walkway[] = [];
    const defaultWidth = Number(spec.default_width_m ?? 7);
    const curbHeight = Number(spec.curb_height_m ?? 0.12);
    features.forEach((f, i) => {
      const width = num(f, spec, "width", "road.surface_width_m") ?? defaultWidth;
      const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
      const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
      const half = width / 2;
      // Overlapping strips at junctions: a per-road lift keeps them from fighting for the same pixels.
      const lift = 0.01 + (i % 4) * 0.003;
      for (const line of linesOf(f, ctx.frame)) {
        strip(road, i, line, -half, half, lift, 6, ctx.groundHeight);
        for (const [side, w] of [
          [1, left],
          [-1, right],
        ] as const) {
          if (!w) continue;
          strip(curb, i, line, side * half, side * (half + 0.15), curbHeight + lift, 1, ctx.groundHeight);
          strip(
            walk,
            i,
            line,
            side * (half + 0.15),
            side * (half + 0.15 + w),
            curbHeight + lift,
            1.5,
            ctx.groundHeight,
          );
        }
        if (spec.walkable)
          walkways.push({ id: f.properties._id, name: String(f.properties["road.name"] ?? ""), line });
      }
    });
    const group = new THREE.Group();
    group.name = "ribbon";
    const pickables: Built["pickables"] = [];
    const m = ctx.materials;
    const scaled = (name: string, fallback: string, tile: number) => {
      const base = m[name];
      if (!base) return new THREE.MeshLambertMaterial({ color: fallback });
      // The carried textures repeat every `w` engine units; the strip UVs above are in metres per tile.
      const mat = base.mat.clone() as THREE.MeshLambertMaterial;
      if (mat.map) {
        mat.map = mat.map.clone();
        mat.map.repeat.set(tile / (base.w * FOOT_M), tile / (base.h * FOOT_M));
        mat.map.needsUpdate = true;
      }
      return mat;
    };
    meshOf(road, scaled("pave", "#5d5f61", 6), pickables, group);
    meshOf(walk, scaled("walk", "#c2bbae", 1.5), pickables, group);
    meshOf(curb, new THREE.MeshLambertMaterial({ color: "#b9b3a8", vertexColors: true }), pickables, group);
    return { object: group, pickables, features, walkways };
  },
});
