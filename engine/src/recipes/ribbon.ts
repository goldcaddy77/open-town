// The `ribbon` recipe: a road surface along a centreline, with sidewalks and curbs either side,
// from recorded widths. A layer marked `walkable` also gives the walk its street graph.
import type { ChunkFeature, Projector, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { MIN_SEGMENT_M, splitCurb, vertexNormals } from "../driveway";
import { BEND_M, CURB_HEIGHT_M, WAY_NODE_M, Way } from "../way";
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
/** The crown's curve is followed to within this, metres: the road is cut across only as often as that needs. */
const CROWN_TOL_M = 0.02;
/**
 * Pieces across a crowned road surface: an even number (so the crest has a vertex), as few as keep the parabola
 * within `CROWN_TOL_M` (a parabola of height `c` cut in `n` pieces is off by `c / n²`). One where there is no crown.
 */
export function crownColumns(crown: number): number {
  if (!crown) return 1;
  return Math.max(2, 2 * Math.ceil(Math.sqrt(Math.abs(crown) / CROWN_TOL_M) / 2));
}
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
      curb_m: Number(spec.curb_height_m ?? CURB_HEIGHT_M),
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
  const columns = from < 0 !== to < 0 ? crownColumns(way.crown_m) : 1;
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
      const cuts = [range.t0, ...way.bends(i, range.t0, range.t1), range.t1];
      for (let k = 0; k + 1 < cuts.length; k++) {
        const t0 = cuts[k]!;
        const t1 = cuts[k + 1]!;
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

/** The least a skirt reaches below a strip, metres: more than the ground's sag under a coarse piece beside it. */
const SKIRT_M = 0.5;
/** A skirt ends this far under the lowest ground it hides, metres. */
const SKIRT_BELOW_M = 0.1;
/**
 * Where around a skirt's corner the ground is looked at, as [metres out, angle in eighths of a turn]: a few samples
 * across the blend, where the land can fall away (the lookups are kept, so a corner's neighbours reuse them).
 */
const SKIRT_LOOK: readonly (readonly [number, number])[] = [
  [1.5, 0],
  [1.5, 2],
  [1.5, 4],
  [1.5, 6],
  [0.75, 1],
  [0.75, 3],
  [0.75, 5],
  [0.75, 7],
];

/**
 * How far below `y` a skirt must reach to meet the ground, however steep the land falls: the lowest ground within the
 * blend all round the corner `(e, n)`, less a margin; never less than `SKIRT_M`. Every face that meets at a corner
 * (a skirt along an edge, the face across an end) reaches the same depth there, so no slit is left between them.
 */
/** How far a skirt hanging from height `y` reaches when the lowest ground beside it is `low`. */
function depthFrom(low: number, y: number): number {
  return Math.max(SKIRT_M, y - low + SKIRT_BELOW_M);
}

/** The lowest ground around `(e, n)` that a skirt there must reach: nine height questions, so ask once per place. */
function skirtLow(ground: (e: number, n: number) => number, e: number, n: number): number {
  let low = ground(e, n);
  for (const [d, k] of SKIRT_LOOK) {
    const a = (k * Math.PI) / 4;
    low = Math.min(low, ground(e + Math.cos(a) * d, n + Math.sin(a) * d));
  }
  return low;
}

/**
 * The fractions strictly between `t0` and `t1` (a span `len` metres long) where `depth` leaves the straight run
 * between the cuts by more than `BEND_M`, looked at every `WAY_NODE_M`: none on shallow ground, so no triangle is added there.
 */
function depthCuts(t0: number, t1: number, len: number, depth: (t: number) => number): number[] {
  const steps = Math.ceil(((t1 - t0) * len) / WAY_NODE_M);
  if (steps < 2) return [];
  const ts = Array.from({ length: steps + 1 }, (_, k) => (k === steps ? t1 : t0 + ((t1 - t0) * k) / steps));
  const ds = ts.map(depth);
  const out: number[] = [];
  const split = (a: number, b: number) => {
    let worst = -1;
    let off = BEND_M;
    for (let k = a + 1; k < b; k++) {
      const line = ds[a]! + ((ds[b]! - ds[a]!) * (k - a)) / (b - a);
      if (Math.abs(ds[k]! - line) > off) {
        off = Math.abs(ds[k]! - line);
        worst = k;
      }
    }
    if (worst < 0) return;
    split(a, worst);
    out.push(ts[worst]!);
    split(worst, b);
  };
  split(0, steps);
  return out;
}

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
  /** For a skirt: the ground it hides, so it reaches down to it. */
  ground?: (e: number, n: number) => number,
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
      const bends = [range.t0, ...way.bends(i, range.t0, range.t1), range.t1];
      // Each cut is looked at by the span before it, the span after it and both quads beside it: ask the ground once.
      const lows = new Map<number, number>();
      const lowAt = (t: number) => {
        let low = lows.get(t);
        if (low === undefined) {
          const v = at(t);
          low = skirtLow(ground!, v[0], v[1]);
          lows.set(t, low);
        }
        return low;
      };
      // A skirt over falling ground is also cut where its depth leaves a straight run between two cuts.
      const cuts = ground
        ? bends.flatMap((t, k) =>
            k + 1 < bends.length
              ? [
                  t,
                  ...depthCuts(t, bends[k + 1]!, seg, (u) =>
                    depthFrom(lowAt(u), way.surface(way.along(i, u), off) + y1),
                  ),
                ]
              : [t],
          )
        : bends;
      for (let k = 0; k + 1 < cuts.length; k++) {
        const t0 = cuts[k]!;
        const t1 = cuts[k + 1]!;
        const [a, b] = [at(t0), at(t1)];
        const [sa, sb] = [way.surface(way.along(i, t0), off), way.surface(way.along(i, t1), off)];
        // A skirt hangs to the lowest ground beside it, however far down that is.
        const down = (t: number, sv: number) =>
          ground ? Math.min(y0, y1 - depthFrom(lowAt(t), sv + y1)) : y0;
        const lo: [number, number, number, number][] = [
          [a[0], sa + down(t0, sa), -a[1], 0],
          [b[0], sb + down(t1, sb), -b[1], 0],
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

/**
 * A flat face across a strip's width (offsets `o0` to `o1`) at fraction `t` of segment `i`, from `y0` to `y1` above
 * the way's surface, looking along the line when `forward`, back along it otherwise. Closes the step where a curb drops.
 */
function across(
  out: Strip,
  owner: number,
  way: Way,
  i: number,
  t: number,
  o0: number,
  o1: number,
  y0: number,
  y1: number,
  forward: boolean,
) {
  const line = way.line;
  const normals = vertexNormals(line as [number, number][]);
  const [p, q] = [line[i]!, line[i + 1]!];
  const [np, nq] = [normals[i]!, normals[i + 1]!];
  const at = (off: number): [number, number] => {
    const ax = p[0] + np[0] * off;
    const ay = p[1] + np[1] * off;
    return [ax + (q[0] + nq[0] * off - ax) * t, ay + (q[1] + nq[1] * off - ay) * t];
  };
  const s = way.along(i, t);
  const [a, b] = [at(o0), at(o1)];
  const pts: [number, number, number][] = [
    [a[0], way.surface(s, o0) + y0, -a[1]],
    [b[0], way.surface(s, o1) + y0, -b[1]],
    [b[0], way.surface(s, o1) + y1, -b[1]],
    [a[0], way.surface(s, o0) + y1, -a[1]],
  ];
  // Wound by the face's own normal, so it looks the way it is asked to whichever side the offsets are on.
  const [ux, uy] = [q[0] - p[0], q[1] - p[1]];
  const n = [
    (pts[1]![1] - pts[0]![1]) * (pts[2]![2] - pts[0]![2]) -
      (pts[1]![2] - pts[0]![2]) * (pts[2]![1] - pts[0]![1]),
    (pts[1]![2] - pts[0]![2]) * (pts[2]![0] - pts[0]![0]) -
      (pts[1]![0] - pts[0]![0]) * (pts[2]![2] - pts[0]![2]),
    (pts[1]![0] - pts[0]![0]) * (pts[2]![1] - pts[0]![1]) -
      (pts[1]![1] - pts[0]![1]) * (pts[2]![0] - pts[0]![0]),
  ] as const;
  const looks = n[0] * ux - n[2] * uy > 0 === forward;
  const quad = looks ? pts : [pts[1]!, pts[0]!, pts[3]!, pts[2]!];
  for (const j of [0, 1, 2, 0, 2, 3]) out.pos.push(quad[j]![0], quad[j]![1], quad[j]![2]);
  for (let j = 0; j < 6; j++) out.uv.push(0, 0);
  out.owners.push(owner, owner);
}

/**
 * The face across the way's width at one end of its line, from the strip's top down to the ground beside it:
 * no gap shows under its edge. `top(mid)` is the height of the strip at an offset above the way's surface.
 */
function cap(
  out: Strip,
  owner: number,
  way: Way,
  atEnd: boolean,
  top: (off: number) => number,
  ground: (e: number, n: number) => number,
) {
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
    ...Array.from(
      { length: crownColumns(way.crown_m) - 1 },
      (_, k) => -half + ((k + 1) * 2 * half) / crownColumns(way.crown_m),
    ),
    half,
    way.left,
    // The curb and the sidewalk are two bands, for the curb may drop at the end.
    ...(way.left > half + CURB_W_M ? [half + CURB_W_M] : []),
    ...(way.right > half + CURB_W_M ? [-(half + CURB_W_M)] : []),
  ];
  const offs = [...new Set(cuts)].sort((a, b) => a - b);
  // Two bands share each offset between them: its ground is asked once.
  const lows = new Map<number, number>();
  const lowAt = (o: number, e: number, n: number) => {
    let low = lows.get(o);
    if (low === undefined) {
      low = skirtLow(ground, e, n);
      lows.set(o, low);
    }
    return low;
  };
  // The end at the start of the line faces back along it, the end at its finish faces on.
  for (let k = 0; k + 1 < offs.length; k++) {
    const [o0, o1] = [offs[k]!, offs[k + 1]!];
    const mid = (o0 + o1) / 2;
    const [e0, n0] = [v[0] + nv[0] * o0, v[1] + nv[1] * o0];
    const [e1, n1] = [v[0] + nv[0] * o1, v[1] + nv[1] * o1];
    const pa: [number, number, number] = [e0, way.surface(s, o0) + top(mid), -n0];
    const pb: [number, number, number] = [e1, way.surface(s, o1) + top(mid), -n1];
    const down = (low: number, y: number) => y - depthFrom(low, y);
    const la: [number, number, number] = [pa[0], down(lowAt(o0, e0, n0), pa[1]), pa[2]];
    const lb: [number, number, number] = [pb[0], down(lowAt(o1, e1, n1), pb[1]), pb[2]];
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
    const curbHeight = Number(spec.curb_height_m ?? CURB_HEIGHT_M);
    const ground = ctx.groundHeight;
    features.forEach((f, i) => {
      // Overlapping strips at junctions: a per-road lift keeps them from fighting for the same pixels.
      const lift = 0.01 + (i % 4) * 0.003;
      linesOf(f, ctx.frame).forEach((line, k) => {
        const given = ctx.ways?.get(`${f.properties._id}#${k}`);
        const way = given ?? wayOf(f, spec, line, base, 0);
        // The ground is open under a way it was given: the strip's edges are closed with faces, so no sky shows through.
        // A bridge leaves the land under it alone, so it has no hole to close and no skirt down to the ground.
        const open = !!given && !way.straight;
        const { half } = way;
        const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
        const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
        const droppedEnds = { left: [false, false], right: [false, false] };
        strip(road, i, way, -half, half, lift, 6);
        for (const [side, w] of [
          [1, left],
          [-1, right],
        ] as const) {
          if (!w) continue;
          // The curb drops (to a 2 cm lip) only where a driveway outline crosses it.
          const pieces = splitCurb(line, side * (half + 0.075), ctx.driveways ?? []);
          droppedEnds[side > 0 ? "left" : "right"] = [!!pieces[0]?.dropped, !!pieces.at(-1)?.dropped];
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
          // The curb's face: it stands above the road, with or without ground heights.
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
          // Where the curb drops, the walk's inner edge stands above it.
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
          // And both ends of the drop: the curb steps up across its width, so no hole shows as tall as the curb.
          pieces.forEach((pc, j) => {
            if (!pc.dropped) return;
            const [before, after] = [pieces[j - 1], pieces[j + 1]];
            const [o0, o1] = [side * half, side * (half + CURB_W_M)];
            if (before && !before.dropped)
              across(
                riser,
                i,
                way,
                pc.segment,
                pc.t0,
                o0,
                o1,
                DROPPED_CURB_M + lift,
                curbHeight + lift,
                true,
              );
            if (after && !after.dropped)
              across(
                riser,
                i,
                way,
                pc.segment,
                pc.t1,
                o0,
                o1,
                DROPPED_CURB_M + lift,
                curbHeight + lift,
                false,
              );
          });
          if (open)
            wall(
              riser,
              i,
              way,
              side * (half + CURB_W_M + w),
              curbHeight + lift - SKIRT_M,
              curbHeight + lift,
              false,
              undefined,
              ground,
            );
        }
        if (open) {
          for (const [side, w] of [
            [1, left],
            [-1, right],
          ] as const)
            if (!w) wall(riser, i, way, side * half, lift - SKIRT_M, lift, false, undefined, ground);
          for (const atEnd of [false, true]) {
            const top = (off: number) => {
              const w = off > 0 ? left : right;
              if (!w || Math.abs(off) <= half) return lift;
              const dropped = (off > 0 ? droppedEnds.left : droppedEnds.right)[atEnd ? 1 : 0];
              return dropped && Math.abs(off) < half + CURB_W_M ? DROPPED_CURB_M + lift : curbHeight + lift;
            };
            cap(riser, i, way, atEnd, top, ground);
          }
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
