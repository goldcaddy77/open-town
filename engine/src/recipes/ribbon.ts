// The `ribbon` recipe: a road surface along a centreline, with sidewalks and curbs either side,
// from recorded widths. A layer marked `walkable` also gives the walk its street graph.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { MIN_SEGMENT_M, splitCurb, vertexNormals } from "../driveway";
import { type Built, defineRecipe, linesOf, num, type RecipeContext, type Walkway } from "./types";

/** Height of a curb where a driveway crosses it, metres. */
export const DROPPED_CURB_M = 0.02;

interface Strip {
  pos: number[];
  uv: number[];
  owners: number[];
}

/** Longest step of a strip on sloping ground, metres. */
const STEP_M = 3;

/**
 * A strip between two offsets from a polyline (left positive), at height y, metres. `only` limits
 * it to stretches of segments (fractions t0..t1), cut from the same mitered quads as the whole strip,
 * so a piece stays flush with its neighbours.
 */
function strip(
  out: Strip,
  owner: number,
  line: [number, number][],
  from: number,
  to: number,
  y: number,
  tile: number,
  ground: (e: number, n: number) => number,
  only?: readonly { segment: number; t0: number; t1: number }[],
) {
  if (line.length < 2) return;
  const normals = vertexNormals(line);
  let along = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < MIN_SEGMENT_M) continue;
    const np = normals[i]!;
    const nq = normals[i + 1]!;
    const ranges = only ? only.filter((r) => r.segment === i) : [{ segment: i, t0: 0, t1: 1 }];
    const at = (t: number, off: number): [number, number] => {
      const ax = p[0] + np[0] * off;
      const ay = p[1] + np[1] * off;
      return [ax + (q[0] + nq[0] * off - ax) * t, ay + (q[1] + nq[1] * off - ay) * t];
    };
    // Always wind from the lower offset to the higher, so every strip faces up whichever side it is on.
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    for (const range of ranges) {
      // On sloping ground a long quad is cut into steps of a few metres, each meeting the ground at its corners.
      const probe = [0, 0.5, 1].flatMap((t) =>
        [lo, hi].map((off) => ground(...at(range.t0 + (range.t1 - range.t0) * t, off))),
      );
      const steps = probe.every((h) => Math.abs(h - probe[0]!) < 0.001)
        ? 1
        : Math.max(1, Math.ceil((seg * (range.t1 - range.t0)) / STEP_M));
      for (let k = 0; k < steps; k++) {
        const t0 = range.t0 + ((range.t1 - range.t0) * k) / steps;
        const t1 = range.t0 + ((range.t1 - range.t0) * (k + 1)) / steps;
        const pts = [
          [...at(t0, lo), along + seg * t0, lo],
          [...at(t1, lo), along + seg * t1, lo],
          [...at(t1, hi), along + seg * t1, hi],
          [...at(t0, hi), along + seg * t0, hi],
        ] as const;
        for (const j of [0, 1, 2, 0, 2, 3]) {
          const v = pts[j]!;
          // Three.js: x east, y up, z south.
          out.pos.push(v[0], y + ground(v[0], v[1]), -v[1]);
          out.uv.push(v[2] / tile, v[3] / tile);
        }
        out.owners.push(owner, owner);
      }
    }
    along += seg;
  }
}

function meshOf(
  s: Strip,
  material: THREE.Material,
  pickables: Built["pickables"],
  group: THREE.Group,
  surface: string,
) {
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
  pickables.push({ mesh, owner: (f) => own[f] ?? -1, surface });
}

export const ribbon = defineRecipe({
  name: "ribbon",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const road: Strip = { pos: [], uv: [], owners: [] };
    const walk: Strip = { pos: [], uv: [], owners: [] };
    const curb: Strip = { pos: [], uv: [], owners: [] };
    const walkways: Walkway[] = [];
    // Street, curb and walk follow the base ground: a driveway cut's floor is not the street.
    const base = ctx.baseHeight ?? ctx.groundHeight;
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
        strip(road, i, line, -half, half, lift, 6, base);
        for (const [side, w] of [
          [1, left],
          [-1, right],
        ] as const) {
          if (!w) continue;
          // The curb drops (to a 2 cm lip) only where a driveway outline crosses it.
          const pieces = splitCurb(line, side * (half + 0.075), ctx.driveways ?? []);
          for (const dropped of [false, true])
            strip(
              curb,
              i,
              line,
              side * half,
              side * (half + 0.15),
              (dropped ? DROPPED_CURB_M : curbHeight) + lift,
              1,
              base,
              pieces.filter((pc) => pc.dropped === dropped),
            );
          strip(walk, i, line, side * (half + 0.15), side * (half + 0.15 + w), curbHeight + lift, 1.5, base);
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
    meshOf(road, scaled("pave", "#5d5f61", 6), pickables, group, "road");
    meshOf(walk, scaled("walk", "#c2bbae", 1.5), pickables, group, "sidewalk");
    meshOf(
      curb,
      new THREE.MeshLambertMaterial({ color: "#b9b3a8", vertexColors: true }),
      pickables,
      group,
      "curb",
    );
    return { object: group, pickables, features, walkways };
  },
});
