// The `ribbon` recipe: a road surface along a centreline, with sidewalks and curbs either side,
// from recorded widths. A layer marked `walkable` also gives the walk its street graph.
import type { ChunkFeature, Projector, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { MIN_SEGMENT_M, splitCurb, vertexNormals } from "../driveway";
import { WAY_NODE_M, Way } from "../way";
import { type Built, defineRecipe, linesOf, num, type RecipeContext, type Walkway } from "./types";

/** Height of a curb where a driveway crosses it, metres. */
export const DROPPED_CURB_M = 0.02;

interface Strip {
  pos: number[];
  uv: number[];
  owners: number[];
}

/** A road's default crown on ground that has heights, metres: the middle is this much above the edges. */
export const CROWN_M = 0.06;
/** Pieces across a crowned road surface, so its curve is followed to a few millimetres. */
const CROWN_COLUMNS = 6;
/** The curb's width, metres. */
const CURB_W_M = 0.15;

/** The way a road feature's line makes: its strip, the ground's give, and a straight line for a bridge. */
export function wayOf(
  f: ChunkFeature,
  spec: RenderSpec,
  line: [number, number][],
  base: (e: number, n: number) => number,
  crown: number,
): Way {
  const width = num(f, spec, "width", "road.surface_width_m") ?? Number(spec.default_width_m ?? 7);
  const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
  const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
  const half = width / 2;
  const own = f.properties["road.crown_m"];
  const layer = f.properties["road.layer"];
  return new Way(
    {
      line,
      half,
      left: left ? half + CURB_W_M + left : half,
      right: right ? half + CURB_W_M + right : half,
      crown_m: typeof own === "number" && Number.isFinite(own) ? own : Number(spec.crown_m ?? crown),
      straight: f.properties["road.bridge"] === true || (typeof layer === "number" && layer > 0),
    },
    base,
  );
}

/** The ways of a layer's roads, by feature and line, so the ground and the strips draw from the same ones. */
export function roadWays(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  frame: Projector,
  base: (e: number, n: number) => number,
  crown: number,
): Map<string, Way> {
  const out = new Map<string, Way>();
  for (const f of features)
    linesOf(f, frame).forEach((line, k) => {
      out.set(`${f.properties._id}#${k}`, wayOf(f, spec, line, base, crown));
    });
  return out;
}

/**
 * A strip between two offsets from a polyline (left positive), at height y above the way's surface, metres.
 * `only` limits it to stretches of segments (fractions t0..t1), cut from the same mitered quads as the whole
 * strip, so a piece stays flush with its neighbours. A crowned road is cut into columns across it.
 */
function strip(
  out: Strip,
  owner: number,
  way: Way,
  from: number,
  to: number,
  y: number,
  tile: number,
  only?: readonly { segment: number; t0: number; t1: number }[],
) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = vertexNormals(line as [number, number][]);
  const columns = way.crown_m !== 0 && from < 0 !== to < 0 ? CROWN_COLUMNS : 1;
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
      // Where the land is not level a long quad is cut into steps, each meeting the way's surface at its corners.
      const steps =
        way.level || way.straight ? 1 : Math.max(1, Math.ceil((seg * (range.t1 - range.t0)) / WAY_NODE_M));
      for (let k = 0; k < steps; k++) {
        const t0 = range.t0 + ((range.t1 - range.t0) * k) / steps;
        const t1 = range.t0 + ((range.t1 - range.t0) * (k + 1)) / steps;
        for (let c = 0; c < columns; c++) {
          const o0 = lo + ((hi - lo) * c) / columns;
          const o1 = lo + ((hi - lo) * (c + 1)) / columns;
          const pts = [
            [...at(t0, o0), t0, o0],
            [...at(t1, o0), t1, o0],
            [...at(t1, o1), t1, o1],
            [...at(t0, o1), t0, o1],
          ] as const;
          for (const j of [0, 1, 2, 0, 2, 3]) {
            const v = pts[j]!;
            // Three.js: x east, y up, z south.
            out.pos.push(v[0], y + way.surface(way.along(i, v[2]), v[3]), -v[1]);
            out.uv.push((along + seg * v[2]) / tile, v[3] / tile);
          }
          out.owners.push(owner, owner);
        }
      }
    }
    along += seg;
  }
}

/** How far a skirt reaches below a strip, metres: more than the ground's sag under a coarse piece beside it. */
const SKIRT_M = 0.5;

/**
 * A vertical face along the way at offset `off`, from `y0` to `y1` above the way's surface. `inward` faces the
 * centreline (a curb riser), otherwise away from it (a skirt, so the ground's open edge shows no gap).
 * `only` limits it to stretches of segments, as for `strip`.
 */
function wall(
  out: Strip,
  owner: number,
  way: Way,
  off: number,
  y0: number,
  y1: number,
  inward: boolean,
  only?: readonly { segment: number; t0: number; t1: number }[],
) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = vertexNormals(line as [number, number][]);
  // Wound so the face looks to the right of the travel direction when `forward`.
  const forward = off > 0 === inward;
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < MIN_SEGMENT_M) continue;
    const [np, nq] = [normals[i]!, normals[i + 1]!];
    const at = (t: number): [number, number] => {
      const ax = p[0] + np[0] * off;
      const ay = p[1] + np[1] * off;
      return [ax + (q[0] + nq[0] * off - ax) * t, ay + (q[1] + nq[1] * off - ay) * t];
    };
    for (const range of only ? only.filter((r) => r.segment === i) : [{ segment: i, t0: 0, t1: 1 }]) {
      const steps =
        way.level || way.straight ? 1 : Math.max(1, Math.ceil((seg * (range.t1 - range.t0)) / WAY_NODE_M));
      for (let k = 0; k < steps; k++) {
        const t0 = range.t0 + ((range.t1 - range.t0) * k) / steps;
        const t1 = range.t0 + ((range.t1 - range.t0) * (k + 1)) / steps;
        const [a, b] = [at(t0), at(t1)];
        const [sa, sb] = [way.surface(way.along(i, t0), off), way.surface(way.along(i, t1), off)];
        const lo: [number, number, number, number][] = [
          [a[0], sa + y0, -a[1], 0],
          [b[0], sb + y0, -b[1], 0],
        ];
        const hi: [number, number, number, number][] = [
          [b[0], sb + y1, -b[1], 0],
          [a[0], sa + y1, -a[1], 0],
        ];
        const quad = forward ? [...lo, ...hi] : [lo[1]!, lo[0]!, hi[1]!, hi[0]!];
        for (const j of [0, 1, 2, 0, 2, 3]) out.pos.push(quad[j]![0], quad[j]![1], quad[j]![2]);
        for (let j = 0; j < 6; j++) out.uv.push(0, 0);
        out.owners.push(owner, owner);
      }
    }
  }
}

/** The face across the way's width at one end of its line, from the strip's top down: no gap shows under its edge. */
function cap(out: Strip, owner: number, way: Way, atEnd: boolean, top: (off: number) => number) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = vertexNormals(line as [number, number][]);
  const i = atEnd ? line.length - 1 : 0;
  const v = line[i]!;
  const nv = normals[i]!;
  const s = atEnd ? way.total : 0;
  const { half } = way;
  const cuts = [
    -way.right,
    -half,
    ...Array.from({ length: CROWN_COLUMNS - 1 }, (_, k) => -half + ((k + 1) * 2 * half) / CROWN_COLUMNS),
    half,
    way.left,
  ];
  const offs = [...new Set(cuts)].sort((a, b) => a - b);
  // The end at the start of the line faces back along it, the end at its finish faces on.
  for (let k = 0; k + 1 < offs.length; k++) {
    const [o0, o1] = [offs[k]!, offs[k + 1]!];
    const mid = (o0 + o1) / 2;
    const pa: [number, number, number] = [
      v[0] + nv[0] * o0,
      way.surface(s, o0) + top(mid),
      -(v[1] + nv[1] * o0),
    ];
    const pb: [number, number, number] = [
      v[0] + nv[0] * o1,
      way.surface(s, o1) + top(mid),
      -(v[1] + nv[1] * o1),
    ];
    const la: [number, number, number] = [pa[0], pa[1] - top(mid) - SKIRT_M, pa[2]];
    const lb: [number, number, number] = [pb[0], pb[1] - top(mid) - SKIRT_M, pb[2]];
    // Going from o0 to o1 is travelling left across the line; wound that way the face looks backwards along it.
    const tri = atEnd ? [la, lb, pb, la, pb, pa] : [lb, la, pa, lb, pa, pb];
    for (const p of tri) out.pos.push(p[0], p[1], p[2]);
    for (let j = 0; j < 6; j++) out.uv.push(0, 0);
    out.owners.push(owner, owner);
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
    // Risers between the road and its curbs, and skirts under the strip's open edge in the ground: one mesh with the curbs.
    const riser = curb;
    const walkways: Walkway[] = [];
    // Street, curb and walk follow their own smooth height (`Way`), set from the base ground: a driveway cut's floor is not the street.
    const base = ctx.baseHeight ?? ctx.groundHeight;
    const curbHeight = Number(spec.curb_height_m ?? 0.12);
    features.forEach((f, i) => {
      // Overlapping strips at junctions: a per-road lift keeps them from fighting for the same pixels.
      const lift = 0.01 + (i % 4) * 0.003;
      linesOf(f, ctx.frame).forEach((line, k) => {
        const given = ctx.ways?.get(`${f.properties._id}#${k}`);
        const way = given ?? wayOf(f, spec, line, base, 0);
        // The ground is open under a way it was given: the strip's edges are closed with faces, so no sky shows through.
        const open = !!given;
        const { half } = way;
        const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
        const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
        strip(road, i, way, -half, half, lift, 6);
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
              way,
              side * half,
              side * (half + CURB_W_M),
              (dropped ? DROPPED_CURB_M : curbHeight) + lift,
              1,
              pieces.filter((pc) => pc.dropped === dropped),
            );
          strip(walk, i, way, side * (half + CURB_W_M), side * (half + CURB_W_M + w), curbHeight + lift, 1.5);
          if (open) {
            for (const dropped of [false, true])
              wall(
                riser,
                i,
                way,
                side * half,
                lift,
                (dropped ? DROPPED_CURB_M : curbHeight) + lift,
                true,
                pieces.filter((pc) => pc.dropped === dropped),
              );
            // Where the curb drops, the walk's inner edge stands above it: close that step so no slit shows.
            wall(
              riser,
              i,
              way,
              side * (half + CURB_W_M),
              DROPPED_CURB_M + lift,
              curbHeight + lift,
              true,
              pieces.filter((pc) => pc.dropped),
            );
            wall(
              riser,
              i,
              way,
              side * (half + CURB_W_M + w),
              curbHeight + lift - SKIRT_M,
              curbHeight + lift,
              false,
            );
          }
        }
        if (open) {
          for (const [side, w] of [
            [1, left],
            [-1, right],
          ] as const)
            if (!w) wall(riser, i, way, side * half, lift - SKIRT_M, lift, false);
          const top = (off: number) => {
            const w = off > 0 ? left : right;
            return w && Math.abs(off) > half ? curbHeight + lift : lift;
          };
          cap(riser, i, way, false, top);
          cap(riser, i, way, true, top);
        }
        if (spec.walkable)
          walkways.push({ id: f.properties._id, name: String(f.properties["road.name"] ?? ""), line });
      });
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
