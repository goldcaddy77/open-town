// The `barrier` recipe: a fence, wall or hedge along each line. Kinds are a closed set. Posts (and
// pickets) are drawn with InstancedMesh; rails, panels and solid runs are merged into one mesh whose
// triangles each belong to one feature. `planBarrier` is pure: same line and kind, same plan.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { withSeqFilter } from "../render/shared";
import { mergeNonIndexed } from "./prop";
import { type Built, defineRecipe, linesOf, type RecipeContext } from "./types";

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

export const barrier = defineRecipe({
  name: "barrier",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const group = new THREE.Group();
    group.name = "barrier";
    const pickables: Built["pickables"] = [];
    // One solid mesh per finish colour so each keeps its own material.
    const solid = new Map<string, { parts: THREE.BufferGeometry[]; owners: number[] }>();
    const postMats = new Map<string, { at: [number, number][]; h: number; size: number }[]>();
    const picketMats = new Map<string, { at: [number, number]; yaw: number; h: number }[]>();

    features.forEach((f, i) => {
      const rawKind = readString(f, spec, "kind", "barrier.kind") ?? spec.default_kind;
      const kind: BarrierKind = isBarrierKind(rawKind) ? rawKind : "picket";
      const info = KINDS[kind];
      const hv = readString(f, spec, "height", "barrier.height_m");
      const color = finishColor(readString(f, spec, "finish", "barrier.finish"), kind);
      for (const line of linesOf(f, ctx.frame)) {
        const plan = planBarrier(line, kind, typeof hv === "number" && Number.isFinite(hv) ? hv : undefined);
        const bucket = solid.get(color) ?? { parts: [], owners: [] };
        solid.set(color, bucket);
        const addBox = (g: THREE.BufferGeometry) => {
          const ng = g.toNonIndexed();
          bucket.parts.push(ng);
          for (let t = 0; t < ng.attributes.position!.count / 3; t++) bucket.owners.push(i);
        };
        for (const { a, b } of plan.runs.flatMap((r) => bays(r.a, r.b, ctx.groundHeight))) {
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
            for (let k = 0; k < v.count; k++) v.setY(k, v.getY(k) + v.getX(k) * rise);
            return g.rotateY(yaw).translate(mid[0], gy + y, -mid[1]);
          };
          if (info.solid) {
            addBox(place(new THREE.BoxGeometry(len, plan.height, info.thick), plan.height / 2));
          } else if (kind === "chain_link") {
            addBox(place(new THREE.BoxGeometry(len, plan.height * 0.9, info.thick), plan.height * 0.5));
          } else if (kind === "board") {
            addBox(place(new THREE.BoxGeometry(len, plan.height, info.thick), plan.height / 2));
          } else {
            // picket and post_rail: a top and a bottom rail
            for (const y of [plan.height * 0.8, plan.height * 0.3]) {
              addBox(place(new THREE.BoxGeometry(len, 0.06, info.thick), y));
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
            );
          }
        }
        if (plan.posts.length) {
          const list = postMats.get(color) ?? [];
          list.push({ at: plan.posts, h: plan.height + 0.05, size: info.postSize });
          postMats.set(color, list);
        }
        if (plan.pickets.length) {
          const list = picketMats.get(color) ?? [];
          for (const p of plan.pickets) list.push({ ...p, h: plan.height });
          picketMats.set(color, list);
        }
      }
    });

    for (const [color, { parts, owners }] of solid) {
      if (!parts.length) continue;
      const mesh = new THREE.Mesh(
        mergeNonIndexed(parts),
        withSeqFilter(new THREE.MeshLambertMaterial({ color })),
      );
      mesh.castShadow = !ctx.lowPower;
      group.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }

    const unit = new THREE.BoxGeometry(1, 1, 1);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [color, lists] of postMats) {
      const all = lists.flatMap((l) => l.at.map((at) => ({ at, h: l.h, size: l.size })));
      const im = new THREE.InstancedMesh(
        unit,
        withSeqFilter(new THREE.MeshLambertMaterial({ color })),
        all.length,
      );
      all.forEach((p, n) => {
        m4.compose(
          new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]) + p.h / 2, -p.at[1]),
          q.identity(),
          new THREE.Vector3(p.size, p.h, p.size),
        );
        im.setMatrixAt(n, m4);
      });
      im.castShadow = !ctx.lowPower;
      group.add(im);
    }
    for (const [color, list] of picketMats) {
      const im = new THREE.InstancedMesh(
        unit,
        withSeqFilter(new THREE.MeshLambertMaterial({ color })),
        list.length,
      );
      list.forEach((p, n) => {
        q.setFromAxisAngle(up, p.yaw);
        m4.compose(
          new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]) + p.h * 0.45, -p.at[1]),
          q,
          new THREE.Vector3(PICKET_WIDTH, p.h * 0.9, 0.02),
        );
        im.setMatrixAt(n, m4);
      });
      im.castShadow = !ctx.lowPower;
      group.add(im);
    }
    return { object: group, pickables, features };
  },
});
