// The `barrier` recipe: a fence, wall or hedge along each line. Kinds are a closed set. Rails, panels and
// solid runs are cut into pieces of at most about 100 m and merged, finish colours in vertex colours, into
// one mesh per grid cell (at least 100 m wide, at most `CELLS_ACROSS` cells across, so the cells out of
// view are culled), each triangle belonging to one feature. Posts and pickets are drawn with
// InstancedMesh only within `NEAR_M` of the camera, re-chosen when the camera has moved `MOVE_M`, as the
// `tree` recipe does for its levels. `planBarrier` is pure: same line and kind, same plan.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { withSeqFilter } from "../render/shared";
import { geometrySteps, INSTANCE_SLICE, inSlices, TRIANGLE_SLICE } from "./slices";
import { type Built, defineSteppedRecipe, linesOf, type RecipeContext, type RecipeStep } from "./types";

export const BARRIER_KINDS = [
  "picket",
  "board",
  "chain_link",
  "post_rail",
  "stone_wall",
  "retaining_wall",
  "hedge",
] as const;
export type BarrierKind = (typeof BARRIER_KINDS)[number];

interface KindInfo {
  height: number;
  /** Thickness of the run (wall, hedge, board, rail). */
  thick: number;
  postSpacing: number;
  postSize: number;
  solid: boolean;
  color: string;
}

/** A chain link fence's top rail and bottom wire: how thick, and how high the wire hangs above the ground. */
const CHAIN_RAIL_M = 0.05;
const CHAIN_WIRE_M = 0.02;
const CHAIN_GAP_M = 0.08;

const KINDS: Record<BarrierKind, KindInfo> = {
  picket: { height: 1.0, thick: 0.03, postSpacing: 2.4, postSize: 0.1, solid: false, color: "#f2f0ea" },
  board: { height: 1.8, thick: 0.04, postSpacing: 2.4, postSize: 0.12, solid: false, color: "#a98a63" },
  chain_link: { height: 1.2, thick: 0.01, postSpacing: 3, postSize: 0.06, solid: false, color: "#8a8f94" },
  post_rail: { height: 1.2, thick: 0.05, postSpacing: 2.5, postSize: 0.12, solid: false, color: "#7a5a3e" },
  stone_wall: { height: 0.9, thick: 0.45, postSpacing: 0, postSize: 0, solid: true, color: "#8d8a82" },
  retaining_wall: { height: 1.2, thick: 0.35, postSpacing: 0, postSize: 0, solid: true, color: "#a3a099" },
  hedge: { height: 1.5, thick: 0.8, postSpacing: 0, postSize: 0, solid: true, color: "#476b34" },
};

const FINISHES: Record<string, string> = {
  white: "#f2f0ea",
  natural: "#a98a63",
  stained: "#6b4a2f",
  black: "#25272a",
  green: "#2f5d3a",
  grey: "#8a8f94",
  stone: "#8d8a82",
  concrete: "#a3a099",
};

export function isBarrierKind(v: unknown): v is BarrierKind {
  return typeof v === "string" && (BARRIER_KINDS as readonly string[]).includes(v);
}

/** Whether the finish is one the run can be drawn in: a word from the table or a #rrggbb colour. */
export function isFinish(v: unknown): boolean {
  return typeof v === "string" && (Object.hasOwn(FINISHES, v) || /^#[0-9a-fA-F]{6}$/.test(v));
}

/** A finish word from the table, or a #rrggbb colour; anything else keeps the kind's own colour. */
export function finishColor(finish: unknown, kind: BarrierKind): string {
  if (typeof finish === "string") {
    if (Object.hasOwn(FINISHES, finish)) return FINISHES[finish]!;
    if (/^#[0-9a-fA-F]{6}$/.test(finish)) return finish;
  }
  return KINDS[kind].color;
}

export interface BarrierPlan {
  kind: BarrierKind;
  height: number;
  /** Post centres in local metres (east, north). A post stands at every vertex of the line. */
  posts: [number, number][];
  /** Picket centres with the heading of their run, radians about the vertical. */
  pickets: { at: [number, number]; yaw: number }[];
  /** Straight runs between consecutive vertices. */
  runs: { a: [number, number]; b: [number, number] }[];
  /** The line ends where it starts: the closing vertex is one post and one corner. */
  closed: boolean;
}

const PICKET_PITCH = 0.14;
const PICKET_WIDTH = 0.07;

/** Where the parts of one barrier go. Pure: no randomness, no scene. */
export function planBarrier(line: [number, number][], kind: BarrierKind, height?: number): BarrierPlan {
  const info = KINDS[kind];
  const h = height && height > 0 ? height : info.height;
  const plan: BarrierPlan = { kind, height: h, posts: [], pickets: [], runs: [], closed: false };
  const pts = line.filter((p, i) => i === 0 || p[0] !== line[i - 1]![0] || p[1] !== line[i - 1]![1]);
  if (pts.length < 2) return plan;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  plan.closed = pts.length > 2 && first[0] === last[0] && first[1] === last[1];
  const usesPosts = info.postSpacing > 0;
  const picketed = kind === "picket";
  if (usesPosts) plan.posts.push(pts[0]!);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    plan.runs.push({ a, b });
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    const yaw = Math.atan2(uy, ux);
    if (usesPosts) {
      const bays = Math.max(1, Math.ceil(len / info.postSpacing));
      for (let k = 1; k < bays; k++) {
        const t = (len * k) / bays;
        plan.posts.push([a[0] + ux * t, a[1] + uy * t]);
      }
      if (!(plan.closed && i === pts.length - 1)) plan.posts.push(b);
    }
    if (picketed) {
      // pickets sit in each post-to-post bay, clear of every post
      const bays = Math.max(1, Math.ceil(len / info.postSpacing));
      const bayLen = len / bays;
      const gap = info.postSize / 2 + PICKET_WIDTH / 2 + 0.02;
      const n = bayLen >= 2 * gap ? Math.floor((bayLen - 2 * gap) / PICKET_PITCH) + 1 : 0;
      for (let bay = 0; bay < bays; bay++) {
        for (let k = 0; k < n; k++) {
          const t = bay * bayLen + gap + k * PICKET_PITCH;
          plan.pickets.push({ at: [a[0] + ux * t, a[1] + uy * t], yaw });
        }
      }
    }
  }
  return plan;
}

/** Posts and pickets are drawn within this far of the camera. */
export const NEAR_M = 60;
/** A near part is dropped only past this, so none flicker at the edge. */
export const NEAR_DROP_M = 70;
/** How far the camera moves before parts are chosen again. */
export const MOVE_M = 10;
/** At most this many of the nearest posts and pickets, so a dense street stays inside the triangle budget. */
export const POSTS_MAX = 100;
/** A picket is one flat two-triangle slat, so many more of them fit the same triangle budget. */
export const PICKETS_MAX = 800;
/** Panels are merged in cells of at least this size, from pieces of fence no longer than this. */
export const PIECE_M = 100;
/** A wide area is cut into at most this many cells across, so the panels in any view stay few draw calls. */
export const CELLS_ACROSS = 3;

/** A white `board` fence reads as vinyl: a cap rail along the top and a slightly wider post. */
export function isVinyl(kind: BarrierKind, color: string): boolean {
  return kind === "board" && color === FINISHES.white;
}
const VINYL_POST = 0.16;
const CAP_HEIGHT = 0.05;

type Part = { owner: number; at: [number, number]; matrix: THREE.Matrix4; color: THREE.Color };
type Near = {
  mesh: THREE.InstancedMesh;
  parts: Part[];
  cap: number;
  chosen: number[];
  was: Uint8Array;
};

/** The nearest parts of one set to `cam`, those already near holding out to the wider distance. */
export function chooseNear(dist: ArrayLike<number>, was: ArrayLike<number> | null, cap: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < dist.length; i++) if (dist[i]! <= (was?.[i] ? NEAR_DROP_M : NEAR_M)) out.push(i);
  const rank = (i: number) => dist[i]! - (was?.[i] ? 5 : 0);
  out.sort((a, b) => rank(a) - rank(b) || a - b);
  return out.slice(0, cap);
}

/** The merged panels, always drawn (and culled by view), and the near posts and pickets, chosen by distance. */
export class BarrierLevels extends THREE.LOD {
  private sets: Near[] = [];
  private last: THREE.Vector3 | null = null;
  addNear(mesh: THREE.InstancedMesh, parts: Part[], cap: number): Near {
    const n: Near = { mesh, parts, cap, chosen: [], was: new Uint8Array(parts.length) };
    this.sets.push(n);
    this.add(mesh);
    return n;
  }
  /** Chooses the posts and pickets near `cam` (null chooses none). */
  partition(cam: THREE.Vector3 | null) {
    for (const s of this.sets) {
      const dist = cam ? s.parts.map((p) => Math.hypot(p.at[0] - cam.x, p.at[1] - cam.z)) : [];
      s.chosen = cam ? chooseNear(dist, s.was, s.cap) : [];
      s.was.fill(0);
      s.chosen.forEach((i, n) => {
        s.was[i] = 1;
        s.mesh.setMatrixAt(n, s.parts[i]!.matrix);
        s.mesh.setColorAt(n, s.parts[i]!.color);
      });
      s.mesh.count = s.chosen.length;
      s.mesh.visible = s.chosen.length > 0;
      s.mesh.instanceMatrix.needsUpdate = true;
      if (s.mesh.instanceColor) s.mesh.instanceColor.needsUpdate = true;
      s.mesh.boundingSphere = null;
    }
  }
  override update(camera: THREE.Camera) {
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (this.last && this.last.distanceTo(at) < MOVE_M) return;
    this.last = at;
    this.partition(at);
  }
}

function readString(f: ChunkFeature, spec: RenderSpec, specKey: string, fallback: string): unknown {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : fallback;
  return f.properties[key];
}

/** Longest bay on ground that is not a straight slope, metres. */
const BAY_M = 2;
/** A run stays one box while the ground along it strays no more than this from its chord, metres. */
const CHORD_M = 0.01;

/** A run, cut into shorter bays where the ground bends away from the straight line between its ends. */
function bays(
  a: [number, number],
  b: [number, number],
  ground: (e: number, n: number) => number,
): { a: [number, number]; b: [number, number] }[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.ceil(len / 0.5);
  const [ga, gb] = [ground(a[0], a[1]), ground(b[0], b[1])];
  let bent = false;
  for (let k = 1; k < steps && !bent; k++) {
    const t = k / steps;
    bent =
      Math.abs(ground(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) - (ga + (gb - ga) * t)) > CHORD_M;
  }
  const parts = bent ? Math.max(2, Math.ceil(len / BAY_M)) : 1;
  const at = (k: number): [number, number] => [
    a[0] + ((b[0] - a[0]) * k) / parts,
    a[1] + ((b[1] - a[1]) * k) / parts,
  ];
  return Array.from({ length: parts }, (_, k) => ({
    a: k === 0 ? a : at(k),
    b: k + 1 === parts ? b : at(k + 1),
  }));
}

/** A rail of height `h` and depth `d`, `len` long, as a front, a back and a top: six triangles, no ends and no underside. */
function ribbon(len: number, h: number, d: number): THREE.BufferGeometry {
  const [x, y, z] = [len / 2, h / 2, d / 2];
  // Each face as two triangles, wound to look outward.
  const quad = (a: number[], b: number[], c: number[], e: number[]) => [...a, ...b, ...c, ...a, ...c, ...e];
  const pos = [
    ...quad([-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]),
    ...quad([x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]),
    ...quad([-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]),
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

export const barrier = defineSteppedRecipe({
  name: "barrier",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const group = new BarrierLevels();
    group.name = "barrier";
    const pickables: Built["pickables"] = [];
    // One mesh per cell of at least 100 m, finish colours in vertex colours, so far cells are culled and few are drawn.
    const boxes: { at: [number, number]; geom: THREE.BufferGeometry; owner: number }[] = [];
    const postList: { owner: number; at: [number, number]; h: number; size: number; color: string }[] = [];
    const picketList: { owner: number; at: [number, number]; yaw: number; h: number; color: string }[] = [];

    for (const [i, f] of features.entries()) {
      const rawKind = readString(f, spec, "kind", "barrier.kind") ?? spec.default_kind;
      const kind: BarrierKind = isBarrierKind(rawKind) ? rawKind : "picket";
      const info = KINDS[kind];
      const hv = readString(f, spec, "height", "barrier.height_m");
      const color = finishColor(readString(f, spec, "finish", "barrier.finish"), kind);
      const vinyl = isVinyl(kind, color);
      for (const line of linesOf(f, ctx.frame)) {
        const plan = planBarrier(line, kind, typeof hv === "number" && Number.isFinite(hv) ? hv : undefined);
        const addBox = (g: THREE.BufferGeometry, at: [number, number]) => {
          const ng = g.index ? g.toNonIndexed() : g;
          const c = new THREE.Color(color);
          const n = ng.attributes.position!.count;
          ng.setAttribute(
            "color",
            new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3),
          );
          boxes.push({ at, geom: ng, owner: i });
        };
        for (const run of plan.runs) {
          const total = Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
          // a long run is cut into pieces of at most PIECE_M, each in the cell of its own middle
          const pieces = Math.max(1, Math.ceil(total / PIECE_M));
          const lerp = (t: number): [number, number] => [
            run.a[0] + (run.b[0] - run.a[0]) * t,
            run.a[1] + (run.b[1] - run.a[1]) * t,
          ];
          for (let k = 0; k < pieces; k++) {
            const cell = lerp((k + 0.5) / pieces);
            const [pa, pb] = [lerp(k / pieces), lerp((k + 1) / pieces)];
            for (const { a, b } of bays(pa, pb, ctx.groundHeight)) {
              const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
              const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
              const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
              // A run follows the slope: level on flat land, tilted to meet the ground at both of its ends.
              const [ga, gb] = [ctx.groundHeight(a[0], a[1]), ctx.groundHeight(b[0], b[1])];
              const gy = (ga + gb) / 2;
              // Sheared, not tilted: the ends stay upright and as long as the run, flush with their posts.
              const rise = (gb - ga) / (len || 1);
              const place = (g: THREE.BufferGeometry, y: number) => {
                const v = g.attributes.position as THREE.BufferAttribute;
                for (let q = 0; q < v.count; q++) v.setY(q, v.getY(q) + v.getX(q) * rise);
                return g.rotateY(yaw).translate(mid[0], gy + y, -mid[1]);
              };
              const box = (w: number, h: number, d: number, y: number) =>
                addBox(place(new THREE.BoxGeometry(w, h, d), y), cell);
              if (info.solid) {
                box(len, plan.height, info.thick, plan.height / 2);
              } else if (kind === "chain_link") {
                // See-through: a thin top rail and a thin bottom wire, no panel between the posts.
                addBox(place(ribbon(len, CHAIN_RAIL_M, info.thick), plan.height - CHAIN_RAIL_M / 2), cell);
                addBox(place(ribbon(len, CHAIN_WIRE_M, info.thick), CHAIN_GAP_M + CHAIN_WIRE_M / 2), cell);
              } else if (kind === "board") {
                box(len, plan.height, info.thick, plan.height / 2);
                if (vinyl) box(len, CAP_HEIGHT, info.thick + 0.06, plan.height + CAP_HEIGHT / 2);
              } else {
                // picket and post_rail: a top and a bottom rail
                for (const y of [plan.height * 0.8, plan.height * 0.3]) box(len, 0.06, info.thick, y);
              }
            }
          }
        }
        if (info.solid) {
          // a square block at each bend closes the corner where two runs meet at an angle
          for (const p of (plan.closed ? plan.runs : plan.runs.slice(1)).map((r) => r.a)) {
            addBox(
              new THREE.BoxGeometry(info.thick, plan.height, info.thick).translate(
                p[0],
                ctx.groundHeight(p[0], p[1]) + plan.height / 2,
                -p[1],
              ),
              p,
            );
          }
        }
        const size = vinyl ? VINYL_POST : info.postSize;
        for (const at of plan.posts)
          postList.push({ owner: i, at, h: plan.height + (vinyl ? CAP_HEIGHT + 0.04 : 0.05), size, color });
        for (const p of plan.pickets) picketList.push({ ...p, owner: i, h: plan.height, color });
      }
      yield 1;
    }

    // Cells of the grid: 100 m, or wider so a large area is at most CELLS_ACROSS cells across.
    let lo = [Infinity, Infinity];
    let hi = [-Infinity, -Infinity];
    for (const { at } of boxes) {
      lo = [Math.min(lo[0]!, at[0]), Math.min(lo[1]!, at[1])];
      hi = [Math.max(hi[0]!, at[0]), Math.max(hi[1]!, at[1])];
    }
    const cell = boxes.length
      ? Math.max(PIECE_M, Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!) / CELLS_ACROSS)
      : PIECE_M;
    const cells = new Map<string, typeof boxes>();
    for (const b of boxes) {
      const idx = (v: number, from: number) => Math.min(CELLS_ACROSS - 1, Math.floor((v - from) / cell));
      const key = `${idx(b.at[0], lo[0]!)}|${idx(b.at[1], lo[1]!)}`;
      const list = cells.get(key) ?? [];
      cells.set(key, list);
      list.push(b);
    }
    const panelMat = withSeqFilter(new THREE.MeshLambertMaterial({ vertexColors: true }));
    for (const list of cells.values()) {
      const pos: number[] = [];
      const col: number[] = [];
      const owners: number[] = [];
      yield* inSlices(
        "layer triangles",
        list,
        TRIANGLE_SLICE,
        ({ geom, owner }) => {
          // A loop, not `push(...array)`: a spread of a long list overflows the call stack.
          for (const v of geom.attributes.position!.array as Float32Array) pos.push(v);
          for (const v of geom.attributes.color!.array as Float32Array) col.push(v);
          for (let t = 0; t < geom.attributes.position!.count / 3; t++) owners.push(owner);
        },
        ({ geom }) => geom.attributes.position!.count / 3,
      );
      const merged = yield* geometrySteps(
        { position: { values: pos, size: 3 }, color: { values: col, size: 3 } },
        pos.length / 9,
      );
      const mesh = new THREE.Mesh(merged, panelMat);
      mesh.castShadow = !ctx.lowPower;
      group.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }

    const unit = new THREE.BoxGeometry(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const slat = new THREE.PlaneGeometry(1, 1);
    function* addNear(
      parts: Part[],
      cap: number,
      geometry: THREE.BufferGeometry,
      side: THREE.Side,
    ): Generator<RecipeStep, void> {
      if (!parts.length) return;
      const im = new THREE.InstancedMesh(
        geometry,
        withSeqFilter(new THREE.MeshLambertMaterial({ color: "#ffffff", side })),
        Math.min(parts.length, cap),
      );
      im.setColorAt(0, parts[0]!.color);
      im.castShadow = !ctx.lowPower;
      im.count = 0;
      im.visible = false;
      const level = group.addNear(im, parts, cap);
      pickables.push({
        mesh: im,
        owner: (n) => (level.chosen[n] === undefined ? -1 : parts[level.chosen[n]!]!.owner),
      });
      // The instanced mesh is allocated in one go: its size is the step's.
      yield { name: "layer merge", units: im.instanceMatrix.count };
    }
    const cap = (n: number) => (ctx.lowPower ? Math.ceil(n / 2) : n);
    const noTurn = new THREE.Quaternion();
    const posts: Part[] = [];
    yield* inSlices("layer instances", postList, INSTANCE_SLICE, (p) =>
      posts.push({
        owner: p.owner,
        at: [p.at[0], -p.at[1]] as [number, number],
        color: new THREE.Color(p.color),
        matrix: new THREE.Matrix4().compose(
          new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]) + p.h / 2, -p.at[1]),
          noTurn,
          new THREE.Vector3(p.size, p.h, p.size),
        ),
      }),
    );
    yield* addNear(posts, cap(POSTS_MAX), unit, THREE.FrontSide);
    const pickets: Part[] = [];
    yield* inSlices("layer instances", picketList, INSTANCE_SLICE, (p) =>
      pickets.push({
        owner: p.owner,
        at: [p.at[0], -p.at[1]] as [number, number],
        color: new THREE.Color(p.color),
        matrix: new THREE.Matrix4().compose(
          new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]) + p.h * 0.45, -p.at[1]),
          new THREE.Quaternion().setFromAxisAngle(up, p.yaw),
          new THREE.Vector3(PICKET_WIDTH, p.h * 0.9, 1),
        ),
      }),
    );
    yield* addNear(pickets, cap(PICKETS_MAX), slat, THREE.DoubleSide);
    return { object: group, pickables, features };
  },
});
