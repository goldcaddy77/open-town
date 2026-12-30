// The one way into Pascal's part code (engine/pascal/): Pascal nodes in, triangles with their part and
// finish out. Pure functions: no browser, no editor, no network. Metres, y up, the site at the origin.
//
//   const { pos, out, part, parts } = buildPascal([
//     { type: "level", id: "level_1" },
//     { type: "wall", id: "wall_1", parentId: "level_1", start: [0, 0], end: [6, 0],
//       slots: { a: "scene:wall", b: "scene:wall" } },
//     { type: "window", id: "window_1", parentId: "wall_1", wallId: "wall_1", position: [3, 1.5, 0] },
//   ]);
//
// A finish is whatever name the node's `slots` give it: "scene:wall" comes back as "wall". A slot nobody
// painted comes back as null, so a caller can refuse it. A node's slots are listed in docs/pascal-parts.md.
import type { z } from "zod";
import { worldPoses } from "../../pascal/core/procedural-items/world-pose";
import { AnyNode } from "../../pascal/core/schema/types";
import { createBuiltinGeometryBuilder } from "../../pascal/nodes/geometry";
import {
  buildPlainHedgeGeometry,
  resolveHedgeGeometryDependenciesForNodes,
} from "../../pascal/nodes/hedge/plain-geometry";
import {
  buildPlainTreeGeometry,
  resolveTreeGeometryDependenciesForNodes,
} from "../../pascal/nodes/tree/plain-geometry";

/** Kinds that become triangles. */
export const DRAWN_KINDS = [
  "wall",
  "window",
  "door",
  "roof",
  "roof-segment",
  "roof-vent",
  "dormer",
  "chimney",
  "cupola",
  "skylight",
  "solar-panel",
  "gutter",
  "downspout",
  "slab",
  "ceiling",
  "stair",
  "stair-segment",
  "column",
  "beam",
  "block",
  "fence",
  "fence-gate",
  "fence-opening",
  "hedge",
  "tree",
  "rock",
] as const;
/** Kinds that only hold or place others. */
export const HOLDER_KINDS = ["site", "building", "level", "zone"] as const;
export type PascalKind = (typeof DRAWN_KINDS)[number] | (typeof HOLDER_KINDS)[number];

/**
 * A Pascal node as a caller writes it. Pascal's own schema checks it and fills in what is missing.
 * `id` starts with its kind (`wall_1`); `parentId` says what it stands on: a window's wall, a wall's level.
 */
export type PascalNode = {
  type: PascalKind;
  id: string;
  parentId?: string | null;
  /** Finish by slot, e.g. `{ frame: "scene:trim" }`. */
  slots?: Record<string, string>;
} & Record<string, unknown>;

/** One surface of one node. */
export interface PascalPart {
  /** The id of the node it came from. */
  node: string;
  kind: PascalKind;
  /** Which of the node's surfaces, e.g. `frame`, `glass`, `hardware`. */
  slot: string;
  /** The name the node's `slots` gave this surface, or null when nobody painted it. */
  finish: string | null;
}

export interface PascalTriangles {
  /** 9 numbers a triangle, wound so it faces the way `out` points. */
  pos: Float32Array;
  /** 3 numbers a triangle: the unit direction it faces. */
  out: Float32Array;
  /** One per triangle: an index into `parts`. */
  part: Uint32Array;
  parts: PascalPart[];
}

type M4 = ArrayLike<number>;
const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** a then b on the right, both column-major. */
function times(a: M4, b: M4): number[] {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = sum;
    }
  return o;
}

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "node"}: ${i.message}`).join("; ");

/** Check every node, fill Pascal's defaults, and list each child on its parent. */
function readNodes(input: readonly PascalNode[]) {
  const nodes: Record<string, AnyNode> = {};
  const known = new Set<string>([...DRAWN_KINDS, ...HOLDER_KINDS]);
  for (const raw of input) {
    if (!known.has(raw.type)) throw new Error(`${raw.id}: no part code for kind "${raw.type}"`);
    if (Object.hasOwn(nodes, raw.id)) throw new Error(`${raw.id}: two nodes share this id`);
    const read = AnyNode.safeParse(raw);
    if (!read.success) throw new Error(`${raw.id}: ${problems(read.error)}`);
    nodes[raw.id] = read.data;
  }
  for (const node of Object.values(nodes)) {
    if (!node.parentId) continue;
    const parent = nodes[node.parentId] as { children?: unknown[] } | undefined;
    if (!parent) throw new Error(`${node.id}: no node ${node.parentId} to stand on`);
    if (!Array.isArray(parent.children)) parent.children = [];
    if (!parent.children.includes(node.id)) parent.children.push(node.id);
  }
  return nodes;
}

function hidden(node: AnyNode, nodes: Record<string, AnyNode>): boolean {
  for (let n: AnyNode | undefined = node, hops = 0; n && hops < 64; hops++) {
    if (n.visible === false) return true;
    n = n.parentId ? nodes[n.parentId] : undefined;
  }
  return false;
}

const finishName = (ref: string | undefined): string | null =>
  ref?.startsWith("scene:") ? ref.slice(6) : ref?.startsWith("#") ? ref : null;

/** Build every node. Throws on a kind with no part code, a node Pascal's schema refuses, or a missing parent. */
export function buildPascal(
  input: readonly PascalNode[],
  /** How full trees and hedges are drawn; everything else has one version. */
  { plants = "near" }: { plants?: "near" | "far" } = {},
): PascalTriangles {
  const nodes = readNodes(input);
  const painted = new Map(input.map((n) => [n.id, n.slots]));
  const build = createBuiltinGeometryBuilder(nodes);
  const poses = worldPoses(nodes);
  const detail = plants === "near" ? "high" : "low";
  const pos: number[] = [];
  const out: number[] = [];
  const part: number[] = [];
  const parts: PascalPart[] = [];
  const drawn = new Set<string>(DRAWN_KINDS);

  for (const node of Object.values(nodes)) {
    if (!drawn.has(node.type) || hidden(node, nodes)) continue;
    // Pascal's exporter always takes the far version of a plant, so the near one is asked for here.
    const result =
      node.type === "tree"
        ? buildPlainTreeGeometry({
            node,
            deps: resolveTreeGeometryDependenciesForNodes(node, nodes),
            detail,
            depsVersion: "",
          })
        : node.type === "hedge"
          ? buildPlainHedgeGeometry({
              node,
              deps: resolveHedgeGeometryDependenciesForNodes(node, nodes),
              detail,
              depsVersion: "",
            })
          : build(node);
    if (!result) throw new Error(`${node.id}: Pascal could not build this ${node.type} (is what it stands on there?)`);
    const pose = poses.pose(node.id);
    const world: M4 = pose
      ? [...pose.axes[0], 0, ...pose.axes[1], 0, ...pose.axes[2], 0, ...pose.position, 1]
      : IDENTITY;
    const slots = new Map(result.materialSlots.map((s) => [s.slotId, s]));
    const ids = new Map<string, number>();
    for (const p of result.parts) {
      if (p.visible === false) continue;
      let id = ids.get(p.materialSlot);
      if (id === undefined) {
        const s = slots.get(p.materialSlot);
        const finish =
          finishName(s?.materialRef) ??
          finishName(painted.get(node.id)?.[p.materialSlot]) ??
          finishName(s?.fallbackRef);
        id = parts.push({ node: node.id, kind: node.type as PascalKind, slot: p.materialSlot, finish }) - 1;
        ids.set(p.materialSlot, id);
      }
      const base = p.localMatrix ? times(world, p.localMatrix) : world;
      const copies = p.instanceMatrices ? p.instanceMatrices.length / 16 : 1;
      const count = p.indices ? p.indices.length : p.positions.length / 3;
      for (let c = 0; c < copies; c++) {
        const m = p.instanceMatrices ? times(base, p.instanceMatrices.subarray(c * 16, c * 16 + 16)) : base;
        // A mirroring matrix turns a triangle inside out; reading its corners backwards turns it back.
        const mirrored =
          m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
            m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) +
            m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) <
          0;
        const corner = (i: number): [number, number, number] => {
          const v = (p.indices ? p.indices[i]! : i) * 3;
          const x = p.positions[v]!;
          const y = p.positions[v + 1]!;
          const z = p.positions[v + 2]!;
          return [
            m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
            m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
            m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
          ];
        };
        for (let i = 0; i + 2 < count; i += 3) {
          const a = corner(i);
          const b = corner(mirrored ? i + 2 : i + 1);
          const d = corner(mirrored ? i + 1 : i + 2);
          const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
          const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
          const length = Math.hypot(...n);
          if (!(length > 1e-10)) continue; // no area
          pos.push(...a, ...b, ...d);
          out.push(n[0] / length, n[1] / length, n[2] / length);
          part.push(id);
        }
      }
    }
  }
  return { pos: Float32Array.from(pos), out: Float32Array.from(out), part: Uint32Array.from(part), parts };
}
